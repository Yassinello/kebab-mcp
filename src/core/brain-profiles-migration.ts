/**
 * Profiles v3 (docs/specs/profiles-cdc.md §5) — PRF-08, the migration of
 * client settings to profiles.
 *
 * Lazy, re-runnable and awaited: the profiles API and the AI clients list
 * run a pass before answering. One pass at a time (a `setIfNotExists`
 * lock); a caller that finds the lock taken waits for it to go away.
 *
 * A pass handles every ROOT client entry without `profileId`:
 *   1. The main key (bootstrap token or first MCP_AUTH_TOKEN key) without
 *      any setting is bound to `default` — its entry is created when it has
 *      none. With settings, it follows rule 2. AGT-05: never while `default`
 *      asks first (Asks first) and the key also opens the dashboard.
 *   2. Every other readable, non-revoked entry without a tenant twin gets
 *      a fingerprint of its settings. Equal to `default`'s ⇒ `default`;
 *      otherwise the profile `m-<8 hex of sha256(fingerprint)>`, created
 *      with exactly these values and no rule.
 *   3. The write only adds `profileId` onto the entry as it is right before
 *      the write: a compare-and-set when the store offers one (Upstash,
 *      filesystem), else a re-read immediately before the write. If the
 *      entry changed meanwhile (a revoke, a suspension, any field), the
 *      write is dropped and the entry is handled again.
 *   4. Unreadable entries, tenant twins, entries whose documents cannot be
 *      represented, entries beyond the profile cap, and a key that opens
 *      the dashboard whose profile would ask first (AGT-05) are left
 *      untouched ("Custom settings" in AI clients).
 *
 * Each pass also stores the new name of `default` when it still has its
 * pre-v0.1.36 built-in name, "Assistant" → "Chief of Staff"
 * (renameLegacyDefaultProfile; the store already reads it that way).
 *
 * No right is widened: a bound client resolves to the profile's values,
 * which are its own values (equality test in
 * tests/core/brain-profiles-migration.test.ts).
 */
import { getKVStore, kvScanAll, type KVStore } from "./kv-store";
import { accessLevelOf, getMainKey, isProfileList, parseDeviceEntry } from "./devices";
import {
  BRAIN_PROFILE_KEY_PREFIX,
  DEFAULT_BRAIN_PROFILE_ID,
  MODE_LABELS,
  adminTokenAssistBlocked,
  getBrainProfile,
  migratedProfileId,
  storeMigratedProfile,
  type BrainProfile,
} from "./brain-profiles";
import { getLogger } from "./logging";
import { DEFAULT_PROFILE_NAME, LEGACY_DEFAULT_PROFILE_NAME } from "./default-profile-name";
import { toMsg } from "./error-utils";

const LOCK_KEY = "brainprofile:migration:lock";
const LOCK_TTL_SECONDS = 30;
const WAIT_MS = 5000;
const DEVICE_KEY_RE = /^devices:([0-9a-f]{8})$/;
const TWIN_KEY_RE = /^tenant:[^:]+:devices:([0-9a-f]{8})$/;

const log = getLogger("brain-profiles-migration");

type Entry = Record<string, unknown>;

export interface MigrationReport {
  /** Entries that got a profileId in this pass. */
  bound: string[];
  /** Entries left as they are, with why. */
  skipped: {
    id: string;
    reason: "unreadable" | "tenant_twin" | "over_cap" | "not_representable";
  }[];
  /** Profiles created in this pass. */
  created: string[];
}

/** The settings of an entry that make its fingerprint (§5 rule 2), in a fixed order. */
interface Fingerprint {
  access: string;
  tools: string[] | null;
  connectors: string[] | null;
  skillTags: string[] | null;
  profile: string | null;
  profiles: string[] | null;
  vaultRead: string[] | null;
  vaultWrite: string[] | null;
  budgets: Record<string, number> | null;
  approvalTtlSeconds: number | null;
}

function sortedBudgets(b: unknown): Record<string, number> | null {
  if (!b || typeof b !== "object") return null;
  const out: Record<string, number> = {};
  for (const k of Object.keys(b).sort()) out[k] = (b as Record<string, number>)[k]!;
  return out;
}

function fingerprintOf(e: Entry): Fingerprint {
  const arr = (v: unknown) => (Array.isArray(v) ? (v as string[]) : null);
  return {
    access: accessLevelOf(e),
    tools: arr(e.tools),
    connectors: arr(e.connectors),
    skillTags: arr(e.skillTags),
    profile: typeof e.profile === "string" ? e.profile : null,
    profiles: arr(e.profiles),
    vaultRead: arr(e.vaultRead),
    vaultWrite: arr(e.vaultWrite),
    budgets: sortedBudgets(e.budgets),
    approvalTtlSeconds: typeof e.approvalTtlSeconds === "number" ? e.approvalTtlSeconds : null,
  };
}

/** The fingerprint `default` has while it carries no rule, account limit or document. */
function fingerprintOfProfile(p: BrainProfile): Fingerprint | null {
  if (Object.keys(p.rules).length > 0 || Object.keys(p.accounts).length > 0) return null;
  if (Object.keys(p.groupRules ?? {}).length > 0) return null;
  if (p.contextDocs.length > 0) return null;
  return {
    access: p.mode,
    tools: p.tools,
    connectors: p.connectors,
    skillTags: p.skillTags,
    profile: null,
    profiles: null,
    vaultRead: p.vaultRead,
    vaultWrite: p.vaultWrite,
    budgets: sortedBudgets(p.budgets),
    approvalTtlSeconds: p.approvalTtlSeconds,
  };
}

/** Whether only the mode is set (the profile is then named after it). */
function onlyMode(f: Fingerprint): boolean {
  return Object.entries(f).every(([k, v]) => k === "access" || v === null);
}

/**
 * The documents my_context serves today for these fields (§1.2
 * contextDocs), or null when they cannot be represented (a `profile` name
 * a profile id could never hold).
 */
function contextDocsOf(f: Fingerprint): string[] | null {
  if (f.profiles && f.profiles.length > 0) return [...f.profiles];
  if (f.profile === null) return [];
  return isProfileList([f.profile]) ? [f.profile] : null;
}

function profileFrom(id: string, f: Fingerprint, docs: string[], label: string): BrainProfile {
  const now = new Date().toISOString();
  return {
    id,
    name: (onlyMode(f) ? MODE_LABELS[f.access as BrainProfile["mode"]] : label).slice(0, 60),
    mode: f.access as BrainProfile["mode"],
    rules: {},
    tools: f.tools,
    connectors: f.connectors,
    accounts: {},
    skillTags: f.skillTags,
    contextDocs: docs,
    vaultRead: f.vaultRead,
    vaultWrite: f.vaultWrite,
    budgets: f.budgets,
    approvalTtlSeconds: f.approvalTtlSeconds,
    origin: "migration",
    createdAt: now,
    updatedAt: now,
  };
}

/** The settings of a profile, to compare two of them. */
function settingsOf(p: BrainProfile): string {
  return JSON.stringify([
    p.mode,
    p.rules,
    p.groupRules ?? {},
    p.tools,
    p.connectors,
    p.accounts,
    p.skillTags,
    p.contextDocs,
    p.vaultRead,
    p.vaultWrite,
    sortedBudgets(p.budgets),
    p.approvalTtlSeconds,
  ]);
}

const SETTING_FIELDS = [
  "access",
  "writeAllowed",
  "tools",
  "connectors",
  "skillTags",
  "profile",
  "profiles",
  "vaultRead",
  "vaultWrite",
  "budgets",
  "approvalTtlSeconds",
] as const;

function hasSettings(e: Entry): boolean {
  return SETTING_FIELDS.some((k) => e[k] !== undefined);
}

/**
 * Whether the main key is still to be bound to `default` by rule 1: no
 * entry, or an unbound, non-revoked entry without any setting. Read by the
 * profile store (AGT-05: `default` cannot become Asks first while the key
 * that would be bound to it opens the dashboard). An unreadable entry counts
 * as "would be bound" (the safe answer for that check).
 */
export async function mainKeyPendingForDefault(kv: KVStore = getKVStore()): Promise<string | null> {
  const main = await getMainKey().catch(() => null);
  if (!main) return null;
  const raw = await kv.get(`devices:${main.tokenId}`);
  if (raw === null) return main.tokenId;
  const state = parseDeviceEntry(raw);
  if (state.kind !== "ok") return main.tokenId;
  const e = JSON.parse(raw) as Entry;
  if (typeof e.revokedAt === "string" && e.revokedAt) return null;
  if (e.profileId !== undefined) return null;
  return hasSettings(e) ? null : main.tokenId;
}

/** Rule 1: create the main key's entry only while it has none (a setter may race). */
async function createIfAbsent(kv: KVStore, key: string, value: string): Promise<boolean> {
  if (typeof kv.setIfNotExists === "function") return (await kv.setIfNotExists(key, value)).ok;
  if ((await kv.get(key)) !== null) return false;
  await kv.set(key, value);
  return true;
}

/**
 * Rule 3: write `next` only while the entry is still exactly `raw`.
 * Compare-and-set when the store offers it; otherwise a re-read right
 * before the write (the window left is one round-trip).
 */
async function writeIfUnchanged(
  kv: KVStore,
  key: string,
  raw: string,
  next: string
): Promise<boolean> {
  if (typeof kv.compareAndSet === "function") return kv.compareAndSet(key, raw, next);
  if ((await kv.get(key)) !== raw) return false;
  await kv.set(key, next);
  return true;
}

async function acquireLock(kv: KVStore): Promise<boolean> {
  if (typeof kv.setIfNotExists === "function") {
    return (await kv.setIfNotExists(LOCK_KEY, String(Date.now()), { ttlSeconds: LOCK_TTL_SECONDS }))
      .ok;
  }
  // Single-process stores: a plain check is enough.
  if ((await kv.get(LOCK_KEY)) !== null) return false;
  await kv.set(LOCK_KEY, String(Date.now()), LOCK_TTL_SECONDS);
  return true;
}

/**
 * Run one pass (or wait for the pass already running). Never throws: a
 * failed pass leaves entries as they are, which keeps today's behaviour.
 */
export async function runBrainProfilesMigration(): Promise<MigrationReport> {
  const report: MigrationReport = { bound: [], skipped: [], created: [] };
  const kv = getKVStore();
  try {
    if (!(await acquireLock(kv))) {
      const until = Date.now() + WAIT_MS;
      while (Date.now() < until && (await kv.get(LOCK_KEY)) !== null) {
        await new Promise((r) => setTimeout(r, 100));
      }
      return report;
    }
  } catch (err) {
    log.warn("migration lock unavailable", { error: toMsg(err) });
    return report;
  }
  try {
    await migratePass(kv, report);
  } catch (err) {
    log.warn("migration pass failed", { error: toMsg(err) });
  } finally {
    await kv.delete(LOCK_KEY).catch(() => undefined);
  }
  return report;
}

/**
 * Store "Chief of Staff" as the name of `default` while it still has its
 * pre-v0.1.36 built-in name ("Assistant"). Idempotent; a name the owner
 * chose is kept; only the name changes, and only on the record as read
 * (compare-and-set). True when it renamed.
 */
export async function renameLegacyDefaultProfile(kv: KVStore = getKVStore()): Promise<boolean> {
  const key = `${BRAIN_PROFILE_KEY_PREFIX}${DEFAULT_BRAIN_PROFILE_ID}`;
  const raw = await kv.get(key);
  if (raw === null) return false;
  let p: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    p = v as Record<string, unknown>;
  } catch {
    return false;
  }
  if (p.name !== LEGACY_DEFAULT_PROFILE_NAME) return false;
  return writeIfUnchanged(kv, key, raw, JSON.stringify({ ...p, name: DEFAULT_PROFILE_NAME }));
}

async function migratePass(kv: KVStore, report: MigrationReport): Promise<void> {
  await renameLegacyDefaultProfile(kv).catch((err: unknown) =>
    log.warn("default profile rename failed", { error: toMsg(err) })
  );
  const keys = await kvScanAll(kv, "*");
  const twins = new Set<string>();
  const ids: string[] = [];
  for (const k of keys) {
    const twin = TWIN_KEY_RE.exec(k);
    if (twin) twins.add(twin[1]!);
    const m = DEVICE_KEY_RE.exec(k);
    if (m) ids.push(m[1]!);
  }
  const main = await getMainKey().catch(() => null);
  const defaultProfile = await getBrainProfile(DEFAULT_BRAIN_PROFILE_ID);
  const defaultFp = defaultProfile ? fingerprintOfProfile(defaultProfile) : null;
  if (main && !ids.includes(main.tokenId) && !twins.has(main.tokenId)) {
    // Rule 1: a main key without an entry is bound to `default` through one.
    // AGT-05: not while `default` asks first and the key opens the dashboard
    // (the client holding it could approve its own actions).
    if (await adminTokenAssistBlocked(defaultProfile?.mode ?? "full", main.tokenId)) {
      report.skipped.push({ id: main.tokenId, reason: "not_representable" });
    } else {
      const key = `devices:${main.tokenId}`;
      const entry = { label: "unnamed", createdAt: new Date().toISOString(), profileId: "default" };
      if (await createIfAbsent(kv, key, JSON.stringify(entry))) report.bound.push(main.tokenId);
    }
  }
  for (const id of ids) {
    if (twins.has(id)) {
      const raw = await kv.get(`devices:${id}`);
      const state = parseDeviceEntry(raw);
      if (state.kind === "ok" && state.entry.profileId === undefined) {
        report.skipped.push({ id, reason: "tenant_twin" });
      }
      continue;
    }
    await migrateEntry(
      kv,
      id,
      main?.tokenId === id,
      defaultFp,
      defaultProfile?.mode ?? "full",
      report
    );
  }
}

async function migrateEntry(
  kv: KVStore,
  id: string,
  isMain: boolean,
  defaultFp: Fingerprint | null,
  defaultMode: BrainProfile["mode"],
  report: MigrationReport
): Promise<void> {
  const key = `devices:${id}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = await kv.get(key);
    const state = parseDeviceEntry(raw);
    if (state.kind === "absent") return;
    if (state.kind === "corrupt") {
      report.skipped.push({ id, reason: "unreadable" });
      return;
    }
    const e = JSON.parse(raw!) as Entry;
    if (typeof e.revokedAt === "string" && e.revokedAt) return;
    if (e.profileId !== undefined) return;
    const fp = fingerprintOf(e);
    const fpText = JSON.stringify(fp);
    let profileId: string;
    if (
      (isMain && !hasSettings(e)) ||
      (defaultFp !== null && fpText === JSON.stringify(defaultFp))
    ) {
      profileId = DEFAULT_BRAIN_PROFILE_ID;
      // AGT-05: the main key without settings is bound to `default` whatever
      // its mode; never to an Asks first `default` while it opens the
      // dashboard (the check bindDeviceToProfile runs).
      if (await adminTokenAssistBlocked(defaultMode, id)) {
        report.skipped.push({ id, reason: "not_representable" });
        return;
      }
    } else {
      const docs = contextDocsOf(fp);
      if (docs === null) {
        report.skipped.push({ id, reason: "not_representable" });
        return;
      }
      profileId = migratedProfileId(fpText);
      const label = typeof e.label === "string" && e.label ? e.label : "AI client";
      const wanted = profileFrom(profileId, fp, docs, label);
      const existing = await getBrainProfile(profileId);
      // The owner may have edited it since: bind only while it still has
      // exactly these values (never more than the entry had).
      if (existing && settingsOf(existing) !== settingsOf(wanted)) {
        report.skipped.push({ id, reason: "not_representable" });
        return;
      }
      // AGT-05: a key that opens the dashboard is never bound to Asks first.
      if (await adminTokenAssistBlocked(wanted.mode, id)) {
        report.skipped.push({ id, reason: "not_representable" });
        return;
      }
      const existed = existing !== null;
      if (!existed && !(await storeMigratedProfile(wanted))) {
        report.skipped.push({ id, reason: "over_cap" });
        return;
      }
      if (!existed) report.created.push(profileId);
    }
    // Rule 3: only add profileId, and only to the entry as it is now: the
    // entry read above (`e` is `raw`, parsed) must still be the stored one,
    // else a revoke, suspension or edit landed meanwhile and the entry is
    // handled again from its fresh value. Nothing else is rewritten.
    if (!(await writeIfUnchanged(kv, key, raw!, JSON.stringify({ ...e, profileId })))) continue;
    report.bound.push(id);
    return;
  }
}
