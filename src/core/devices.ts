/**
 * Phase 52 / DEV-02 — Device management KV helpers.
 *
 * Each token in `MCP_AUTH_TOKEN`'s comma-list is a "device". Labels +
 * createdAt persist to `tenant:<id>:devices:<tokenId(8hex)>` in the
 * tenant-scoped KV store. The raw token string is NEVER stored in KV.
 *
 * Managed keys created by the dashboard, an invite or a preset (2026-11 fix)
 * are NOT in MCP_AUTH_TOKEN: each lives in its own KV entry, which holds the
 * key's full SHA-256 (`tokenHash`). See createManagedDevice.
 *
 * Exports:
 *   - listDevices()              — enumerate current devices
 *   - setDeviceLabel(id, label)  — rename (validated)
 *   - deleteDevice(id, token)    — revoke (env + KV + rate-limit buckets)
 *   - rotateDeviceToken(id)      — mint fresh token, splice into env list
 *   - getLastSeenAt(token)       — scan rate-limit buckets for activity
 *   - clearDeviceRateLimit(tok)  — best-effort bucket cleanup
 *
 * KV schema:
 *   devices:<tokenId>           → { label: string, createdAt: ISO, connectors?: string[] }
 *   devices:invite:<nonce>      → { consumedAt: ISO, label: string }  (24h TTL)
 *
 * `connectors` (v0.20) is an OPTIONAL per-token connector allowlist. Absent
 * (or corrupt) = no scope = full access (opt-in, fail-open). See
 * src/core/token-scope.ts for how it is resolved + enforced at request time.
 *
 * Personal brain spec §7.4 (lot A) adds, all optional: `access: "assist"`,
 * `deviceId`, `managed`, `tools`, `vaultWrite`, `vaultRead`, `profiles`,
 * `suspendedAt`, `expiresAt`, `approvalTtlSeconds`, `budgets` (see
 * DeviceAgentFields). A field that is present but malformed makes the entry
 * corrupt. A MANAGED token (createManagedDevice: dashboard, invite, preset)
 * must have a readable entry, written before the token is activated; legacy
 * tokens keep "no entry = full access".
 *
 * Reads go through `getContextKVStore()` so tenant isolation is
 * automatic. Writes to `MCP_AUTH_TOKEN` route through the Phase 48
 * env-store facade via `getEnvStore().write()`.
 *
 * See `.planning/phases/52-devices-tab/EVIDENCE.md` for the full schema
 * + read/write-path rationale.
 */

import { createHash, randomBytes } from "node:crypto";
import { getContextKVStore } from "./request-context";
import { getConfig } from "./config-facade";
import { getEnvStore } from "./env-store";
import { parseTokens, safeCompare, tokenId } from "./auth";
import { getTenantKVStore, kvScanAll } from "./kv-store";
import { getKnownConnectorIds } from "./registry";
import {
  isAccessLevel,
  isSelectableAccessLevel,
  type AccessLevel,
  type DeviceRefusal,
} from "./access-levels";
import { isManagedToken, mintManagedToken } from "./managed-token";

/**
 * Audit 2026-11 — what a device may do with tools that change things: see
 * src/core/access-levels.ts (`read` < `memory` < `assist` < `full`).
 * Back-compat: legacy OAuth `writeAllowed: true` → "full", false/absent →
 * "read". Static tokens without a level are "full".
 */
export {
  ASSIST_LEVEL_SELECTABLE,
  deviceRefusalMessage,
  isAccessLevel,
  isSelectableAccessLevel,
  mostRestrictiveAccess,
  type AccessLevel,
  type DeviceRefusal,
} from "./access-levels";

/**
 * AGT-04 (spec §7.4) — daily ceilings of a device (UTC day). Stored and
 * validated here; enforced by src/core/budgets.ts (AGT-06b).
 */
export interface DeviceBudgets {
  outbound?: number;
  proposals?: number;
  external?: number;
  egress?: number;
  vaultWrites?: number;
}

const BUDGET_KEYS: readonly (keyof DeviceBudgets)[] = [
  "outbound",
  "proposals",
  "external",
  "egress",
  "vaultWrites",
];

/** Bounds of `approvalTtlSeconds` (15 minutes to 24 hours). */
export const APPROVAL_TTL_MIN_SECONDS = 900;
export const APPROVAL_TTL_MAX_SECONDS = 86_400;

/** A device may be bound to at most this many profiles (lot B). */
export const DEVICE_PROFILES_MAX = 5;

export interface DeviceRow {
  tokenId: string;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  /**
   * Per-token connector allowlist (v0.20). `null` = no scope = full access.
   * A non-null array is the exact set of connector ids this token may reach
   * (core connectors are always additionally allowed at resolution time).
   */
  connectors: string[] | null;
  /** Skills v2 — per-token skill tag scope. `null` = every skill. */
  skillTags: string[] | null;
  /** Kebab House phase 0 — profile ("hat") served by my_context. `null` = default. */
  profile: string | null;
  /** Kebab House phase 1 — `oauth` for clients authorized via OAuth, else `token`. */
  kind?: "token" | "oauth";
  /** OAuth clients: whether destructive (write) tools are allowed (= access "full"). */
  writeAllowed?: boolean;
  /** Audit 2026-11 — access level (see AccessLevel). */
  access?: AccessLevel;
  /** AGT-04 — stable id (audit, budgets); survives rotation. `null` = the token id. */
  deviceId?: string | null;
  /** AGT-04 — managed token: a readable entry is mandatory. */
  managed?: boolean;
  /** AGT-04 — per-token tool list. `null` = no list. */
  tools?: string[] | null;
  /** AGT-04 — vault write / read folders (enforced by lot A2). `null` = no restriction. */
  vaultWrite?: string[] | null;
  vaultRead?: string[] | null;
  /** AGT-04 — profiles served in order (lot B). `null` = `profile` applies. */
  profiles?: string[] | null;
  /** AGT-06a — set while the device is suspended. */
  suspendedAt?: string | null;
  /** AGT-06a — end of validity. `null` = never. */
  expiresAt?: string | null;
  /** AGT-04 — lifetime of this device's approval previews (lot A3). */
  approvalTtlSeconds?: number | null;
  /** AGT-04 — daily ceilings (lot A3). */
  budgets?: DeviceBudgets | null;
  /** PRF-02 — the profile the client uses (src/core/brain-profiles.ts). `null` = custom settings. */
  profileId?: string | null;
}

/**
 * Fields of spec §7.4 added by lot A. All optional; every writer that
 * copies an entry field by field goes through `copyAgentFields`, so adding a
 * field here is enough for it to survive rename, rotation and re-consent.
 */
interface DeviceAgentFields {
  /** Stable id for audit and budgets; survives rotation. Absent = the token id. */
  deviceId?: string;
  /** Managed token: a readable entry is mandatory (no entry ⇒ 401). */
  managed?: boolean;
  /**
   * Only these tools are listed and callable, plus the scope-exempt core
   * connectors. Intersects with `connectors`. Absent = no list.
   */
  tools?: string[];
  /** Vault write folders, with a trailing slash (enforced by lot A2). */
  vaultWrite?: string[];
  /** Vault read folders, with a trailing slash (enforced by lot A2). */
  vaultRead?: string[];
  /** Profiles served in order, max 5 (lot B). Absent = `profile` applies. */
  profiles?: string[];
  /** ISO date: the device is suspended (refused) until resumed. */
  suspendedAt?: string;
  /** ISO date: the device is refused from this moment on. */
  expiresAt?: string;
  /** Lifetime of this device's approval previews, 900 to 86 400 (lot A3). */
  approvalTtlSeconds?: number;
  /** Daily ceilings (lot A3). */
  budgets?: DeviceBudgets;
  /**
   * PRF-02 — the profile the client uses. When set, the resolution reads the
   * settings on the profile instead of this entry (src/core/token-scope.ts);
   * the legacy fields above then only mirror it (spec §4.5).
   */
  profileId?: string;
}

interface DeviceKVEntry extends DeviceAgentFields {
  label: string;
  createdAt: string;
  /** Optional per-token connector allowlist. Absent = full access. */
  connectors?: string[];
  /** Skills v2 — optional per-token skill tag scope. Absent = every skill. */
  skillTags?: string[];
  /** Kebab House phase 0 — optional profile name. Absent = default profile. */
  profile?: string;
  /** Kebab House phase 1 — set for devices created by the OAuth flow. */
  oauth?: { clientId: string; clientName: string };
  /**
   * Kebab House phase 1 (TRU-05) — OAuth devices are read-only unless this
   * is true. Absent on static-token devices (no change for them).
   */
  writeAllowed?: boolean;
  /**
   * Audit 2026-11 — access level. When absent it is derived: OAuth devices
   * from `writeAllowed` (true → full, else read), every other device full.
   * An invalid stored value fails closed to "read".
   */
  access?: AccessLevel;
  /**
   * SEC-06 (2026-11 audit): set when the token was rotated or revoked.
   * On Vercel the `MCP_AUTH_TOKEN` env edit only lands on the next
   * deploy, so the old token keeps authenticating until then — this
   * tombstone makes the transport refuse it immediately instead of
   * falling back to full access.
   */
  revokedAt?: string;
  /**
   * Managed keys (2026-11 fix): the full SHA-256 (hex) of a managed key that
   * lives in KV only. The transport checks a presented `kbm_` key against it
   * (src/core/pipeline/auth-step.ts). Never in MCP_AUTH_TOKEN, never the raw
   * key. Dropped by the revocation tombstone, so a revoked key stops at once.
   */
  tokenHash?: string;
}

/**
 * Parsed device entry.
 * - `absent`: no KV entry → no scope (full access; the documented
 *   default, and the case of the KV-only bootstrap token).
 * - `corrupt`: unparseable JSON, or a `connectors` / `skillTags` field or any
 *   field of spec §7.4 that is present but malformed → fail CLOSED (SEC-04).
 */
export type DeviceEntryState =
  | { kind: "absent" }
  | { kind: "corrupt" }
  | { kind: "ok"; entry: Partial<DeviceKVEntry> };

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((c) => typeof c === "string");
}

const DEVICE_ID_RE = /^[a-z0-9][a-z0-9_-]{5,63}$/;
/** PRF-01: "default", a slug of 40 at most, or "m-<8 hex>" (migration). */
const BRAIN_PROFILE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** PRF-01 — whether `v` has the shape of a profile id (existence not checked). */
export function isBrainProfileId(v: unknown): v is string {
  return typeof v === "string" && BRAIN_PROFILE_ID_RE.test(v);
}
const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TOOLS_MAX = 500;
const VAULT_FOLDERS_MAX = 50;

function isDeviceId(v: unknown): v is string {
  return typeof v === "string" && DEVICE_ID_RE.test(v);
}

/** A tool list: non-empty names, no duplicates needed, bounded. */
export function isToolList(v: unknown): v is string[] {
  return (
    isStringArray(v) &&
    v.length <= TOOLS_MAX &&
    v.every((t) => t.length > 0 && t.length <= 100 && !/\s/.test(t))
  );
}

/**
 * A vault folder of a zone: relative, with a trailing slash, no empty, `.`
 * or `..` segment and no backslash ("Agents/cos/"). Lot A2 normalizes paths
 * the same way before comparing them.
 */
export function isVaultFolder(v: unknown): v is string {
  if (typeof v !== "string" || v.length < 2 || v.length > 300) return false;
  if (!v.endsWith("/") || v.startsWith("/") || v.includes("\\")) return false;
  return v
    .slice(0, -1)
    .split("/")
    .every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

export function isVaultFolderList(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= VAULT_FOLDERS_MAX && v.every(isVaultFolder);
}

export function isProfileList(v: unknown): v is string[] {
  return (
    isStringArray(v) && v.length <= DEVICE_PROFILES_MAX && v.every((p) => PROFILE_NAME_RE.test(p))
  );
}

function isIsoDate(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && Number.isFinite(Date.parse(v));
}

export function isApprovalTtl(v: unknown): v is number {
  return (
    typeof v === "number" &&
    Number.isInteger(v) &&
    v >= APPROVAL_TTL_MIN_SECONDS &&
    v <= APPROVAL_TTL_MAX_SECONDS
  );
}

export function isBudgets(v: unknown): v is DeviceBudgets {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  for (const [k, n] of Object.entries(v)) {
    if (!(BUDGET_KEYS as readonly string[]).includes(k)) return false;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) return false;
  }
  return true;
}

/** Validators of the spec §7.4 fields, by field name. */
const AGENT_FIELD_VALIDATORS: {
  [K in keyof Required<DeviceAgentFields>]: (v: unknown) => boolean;
} = {
  deviceId: isDeviceId,
  managed: (v) => typeof v === "boolean",
  tools: isToolList,
  vaultWrite: isVaultFolderList,
  vaultRead: isVaultFolderList,
  profiles: isProfileList,
  suspendedAt: isIsoDate,
  expiresAt: isIsoDate,
  approvalTtlSeconds: isApprovalTtl,
  budgets: isBudgets,
  profileId: isBrainProfileId,
};

const AGENT_FIELDS = Object.keys(AGENT_FIELD_VALIDATORS) as (keyof DeviceAgentFields)[];

/**
 * Copy every spec §7.4 field from one entry to another. The single place the
 * four field-by-field writers (update, rotation, OAuth consent, invite claim)
 * share, so a field can never be dropped by one of them.
 */
function copyAgentFields(from: Partial<DeviceKVEntry>, to: DeviceKVEntry): void {
  for (const k of AGENT_FIELDS) {
    const v = from[k];
    if (v !== undefined) (to as unknown as Record<string, unknown>)[k] = v;
  }
}

export function parseDeviceEntry(raw: string | null): DeviceEntryState {
  if (!raw) return { kind: "absent" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "corrupt" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { kind: "corrupt" };
  const entry = parsed as Record<string, unknown>;
  if (entry.connectors !== undefined && !isStringArray(entry.connectors))
    return { kind: "corrupt" };
  if (entry.skillTags !== undefined && !isStringArray(entry.skillTags)) return { kind: "corrupt" };
  if (entry.tokenHash !== undefined && !isTokenHash(entry.tokenHash)) return { kind: "corrupt" };
  // AGT-04: a spec §7.4 field that is present but malformed makes the whole
  // entry corrupt (fail closed), never silently ignored.
  for (const k of AGENT_FIELDS) {
    if (entry[k] !== undefined && !AGENT_FIELD_VALIDATORS[k](entry[k])) return { kind: "corrupt" };
  }
  // A malformed profile is ignored (falls back to the default profile) —
  // it carries no access right, so it never makes the entry corrupt.
  if (entry.profile !== undefined && typeof entry.profile !== "string") delete entry.profile;
  return { kind: "ok", entry: entry as Partial<DeviceKVEntry> };
}

const TOKEN_HASH_RE = /^[0-9a-f]{64}$/;

function isTokenHash(v: unknown): v is string {
  return typeof v === "string" && TOKEN_HASH_RE.test(v);
}

/** Full SHA-256 (hex) of a raw token: what a KV-held managed key is checked against. */
function tokenHashOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isRevoked(entry: Partial<DeviceKVEntry>): boolean {
  return typeof entry.revokedAt === "string" && entry.revokedAt.length > 0;
}

export interface DeviceStateOptions {
  /** The token is a managed one (see managed-token.ts): an entry is mandatory. */
  managed?: boolean | undefined;
  /** Clock, for tests. */
  now?: number | undefined;
}

/**
 * The refusal carried by one device entry, or `null` when the device may be
 * served. Every resolver below goes through it, so a route that resolves a
 * token in any way refuses a revoked, suspended or expired device.
 */
export function deviceRefusalOf(
  state: DeviceEntryState,
  opts: DeviceStateOptions = {}
): DeviceRefusal | null {
  if (state.kind !== "ok") return opts.managed ? "missing_entry" : null;
  const e = state.entry;
  if (isRevoked(e)) return "revoked";
  if (e.suspendedAt !== undefined) return "suspended";
  if (e.expiresAt !== undefined && Date.parse(e.expiresAt) <= (opts.now ?? Date.now())) {
    return "expired";
  }
  return null;
}

/** True when the device entry must not be served (revoked, suspended, expired). */
function isRefused(entry: Partial<DeviceKVEntry>): boolean {
  return deviceRefusalOf({ kind: "ok", entry }) !== null;
}

/** Access level carried by a (non-revoked) device entry — see AccessLevel. */
export function accessLevelOf(entry: Partial<DeviceKVEntry>): AccessLevel {
  const raw = (entry as { access?: unknown }).access;
  if (raw !== undefined) return isAccessLevel(raw) ? raw : "read";
  if (entry.oauth) return entry.writeAllowed === true ? "full" : "read";
  return "full";
}

/**
 * Access level carried by one device entry, as seen from one KV namespace.
 * `null` = no restriction; an array = allowlist; "revoked" = refuse (the
 * device is revoked, suspended, expired, or managed without an entry).
 */
export type DeviceAccess = "revoked" | string[] | null;

export function deviceAccessFromState(
  state: DeviceEntryState,
  opts: DeviceStateOptions = {}
): DeviceAccess {
  if (deviceRefusalOf(state, opts) !== null) return "revoked";
  if (state.kind === "absent") return null;
  if (state.kind === "corrupt") return [];
  return state.entry.connectors ?? null;
}

/** Read and parse one device entry from a specific KV namespace. */
export async function readDeviceState(
  id: string,
  kv: { get(key: string): Promise<string | null> }
): Promise<DeviceEntryState> {
  return parseDeviceEntry(await kv.get(`${DEVICE_KEY_PREFIX}${id}`));
}

/**
 * AGT-04 — whether a token id belongs to a managed token of the current
 * `MCP_AUTH_TOKEN` list. The prefix lives in the raw token, which only the
 * env list holds; a writer that only knows the id asks here before it
 * rebuilds an entry from nothing.
 */
export function isManagedTokenId(id: string): boolean {
  return parseTokens(getConfig("MCP_AUTH_TOKEN")).some(
    (t) => isManagedToken(t) && tokenId(t) === id
  );
}

/**
 * Read-modify-write a device entry PRESERVING every field the mutator does
 * not touch (connectors, skillTags, revocation tombstone, the spec §7.4
 * fields). All writers go through this so adding a field can never be
 * silently dropped by an unrelated update — the pre-v0.23 setDeviceLabel
 * rewrote {label, createdAt} only and so wiped the token's connector scope
 * on rename (privilege escalation).
 *
 * A corrupt entry is only overwritten when the caller is explicitly
 * (re)setting a scope (`allowCorruptReset`); a plain rename refuses, since
 * rewriting it from defaults would silently grant full access.
 */
async function updateDeviceEntry(
  id: string,
  mutate: (entry: DeviceKVEntry) => void,
  opts: { allowCorruptReset?: boolean } = {}
): Promise<void> {
  const kv = getContextKVStore();
  const key = `${DEVICE_KEY_PREFIX}${id}`;
  // D-05 (2026-11 audit): the write only lands while the entry is still the
  // one that was read (compare-and-set), so a revocation, rotation or other
  // update written meanwhile is never undone. A lost race re-reads and
  // re-applies the mutation.
  for (let attempt = 0; attempt < 5; attempt++) {
    const raw = await kv.get(key);
    const state = parseDeviceEntry(raw);
    if (state.kind === "corrupt" && !opts.allowCorruptReset) {
      throw new Error("Device entry is corrupt; re-set its connector scope before editing it");
    }
    const entry: DeviceKVEntry = { label: "unnamed", createdAt: new Date().toISOString() };
    if (state.kind === "ok") {
      const prev = state.entry;
      if (typeof prev.label === "string" && prev.label.length > 0) entry.label = prev.label;
      if (typeof prev.createdAt === "string" && prev.createdAt.length > 0) {
        entry.createdAt = prev.createdAt;
      }
      if (prev.connectors !== undefined) entry.connectors = prev.connectors;
      if (prev.skillTags !== undefined) entry.skillTags = prev.skillTags;
      if (typeof prev.profile === "string") entry.profile = prev.profile;
      if (prev.oauth && typeof prev.oauth === "object") entry.oauth = prev.oauth;
      if (typeof prev.writeAllowed === "boolean") entry.writeAllowed = prev.writeAllowed;
      if (prev.access !== undefined) entry.access = accessLevelOf(prev);
      if (typeof prev.revokedAt === "string") entry.revokedAt = prev.revokedAt;
      if (typeof prev.tokenHash === "string") entry.tokenHash = prev.tokenHash;
      copyAgentFields(prev, entry);
    } else if (isManagedTokenId(id)) {
      // A managed token never falls back to an implicit "full": an entry
      // rebuilt from nothing (it was lost, or it is corrupt and being reset)
      // stays managed, at the lowest level, until the owner sets it again.
      entry.managed = true;
      entry.access = "read";
    }
    mutate(entry);
    if (await writeIfUnchanged(kv, key, raw, JSON.stringify(entry))) return;
  }
  throw new Error("Device entry changed while it was being updated; try again");
}

/**
 * Write `next` under `key` only while it still holds `raw` (null = absent).
 * Compare-and-set / set-if-absent when the store offers them; otherwise a
 * re-read right before the write (the window left is one round-trip).
 */
async function writeIfUnchanged(
  kv: ReturnType<typeof getContextKVStore>,
  key: string,
  raw: string | null,
  next: string
): Promise<boolean> {
  if (raw === null) return createEntryIfAbsent(kv, key, next);
  if (typeof kv.compareAndSet === "function") return kv.compareAndSet(key, raw, next);
  if ((await kv.get(key)) !== raw) return false;
  await kv.set(key, next);
  return true;
}

/**
 * A-01 (2026-11 audit) — managed (`kbm_`) keys still listed in
 * MCP_AUTH_TOKEN (minted before keys moved to KV) get their key hash
 * written into their own entry, the way keys created since are stored
 * (`devices:<id>` with `tokenHash`). They then keep working on /api/mcp if
 * they leave the env list, and rotate/revoke in KV like the others. They
 * never open the dashboard either way (only the main key does).
 *
 * Idempotent: an entry that already has a hash, is revoked, is corrupt or
 * is missing is left alone (a managed key without an entry stays refused —
 * nothing is created from nothing). Runs once per env value per process
 * (devices list, first MCP request of such a key). Returns how many entries
 * were migrated.
 */
let envManagedMigrated: string | null = null;

export async function migrateEnvManagedKeys(
  kv: ReturnType<typeof getContextKVStore> = getTenantKVStore(null)
): Promise<number> {
  const raw = getConfig("MCP_AUTH_TOKEN") ?? "";
  if (envManagedMigrated === raw) return 0;
  let migrated = 0;
  for (const token of parseTokens(raw)) {
    if (!isManagedToken(token)) continue;
    const key = `${DEVICE_KEY_PREFIX}${tokenId(token)}`;
    const current = await kv.get(key);
    const state = parseDeviceEntry(current);
    if (current === null || state.kind !== "ok") continue;
    if (isRevoked(state.entry) || state.entry.tokenHash !== undefined) continue;
    const next = JSON.stringify({ ...state.entry, managed: true, tokenHash: tokenHashOf(token) });
    if (await writeIfUnchanged(kv, key, current, next)) migrated++;
  }
  envManagedMigrated = raw;
  if (migrated > 0) {
    console.info(`[Doggybrain] moved ${migrated} managed key(s) listed in MCP_AUTH_TOKEN to KV`);
  }
  return migrated;
}

/** Test-only: forget which env value was migrated. */
export function __resetEnvManagedMigrationForTests(): void {
  envManagedMigrated = null;
}

/**
 * Skill tag scope carried by one device entry in one namespace. `null` =
 * every skill. Corrupt or revoked entries fail closed (`[]`).
 */
export async function getDeviceSkillTagsFrom(
  id: string,
  kv: { get(key: string): Promise<string | null> }
): Promise<string[] | null> {
  const state = parseDeviceEntry(await kv.get(`${DEVICE_KEY_PREFIX}${id}`));
  if (state.kind === "absent") return null;
  if (state.kind === "corrupt" || isRefused(state.entry)) return [];
  return state.entry.skillTags ?? null;
}

/** Read a token's skill tag scope in the current namespace. `null` = every skill. */
export async function getDeviceSkillTags(id: string): Promise<string[] | null> {
  return getDeviceSkillTagsFrom(id, getContextKVStore());
}

/**
 * Set (or clear with `null`) a token's skill tag scope. Tags are
 * normalized to lower-case slugs, deduped, max 20. An empty array means
 * "no skills at all" for that token.
 */
export async function setDeviceSkillTags(id: string, tags: string[] | null): Promise<void> {
  let normalized: string[] | null = null;
  if (tags !== null) {
    if (!Array.isArray(tags)) throw new Error("Invalid skillTags: must be an array or null");
    normalized = [];
    for (const t of tags) {
      if (typeof t !== "string") throw new Error("Invalid skillTags: tags must be strings");
      const n = t
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 32);
      if (n && !normalized.includes(n)) normalized.push(n);
    }
    normalized = normalized.slice(0, 20);
  }
  await updateDeviceEntry(
    id,
    (e) => {
      if (normalized === null) delete e.skillTags;
      else e.skillTags = normalized;
    },
    { allowCorruptReset: true }
  );
}

/**
 * Label + profile carried by one device entry in one namespace. Revoked or
 * corrupt entries carry nothing. Never throws on a missing entry.
 */
export async function getDeviceMetaFrom(
  id: string,
  kv: { get(key: string): Promise<string | null> }
): Promise<{ label: string | null; profile: string | null }> {
  const state = parseDeviceEntry(await kv.get(`${DEVICE_KEY_PREFIX}${id}`));
  if (state.kind !== "ok" || isRefused(state.entry)) return { label: null, profile: null };
  const label = typeof state.entry.label === "string" ? state.entry.label : null;
  const profile = typeof state.entry.profile === "string" ? state.entry.profile : null;
  return { label, profile };
}

/**
 * Bind a token to a profile (or clear with `null` → default profile). The
 * name is normalized; existence is checked by the caller (an unknown name
 * simply falls back to the default profile at read time).
 */
export async function setDeviceProfile(id: string, profile: string | null): Promise<void> {
  let normalized: string | null = null;
  if (profile !== null) {
    if (typeof profile !== "string") throw new Error("Invalid profile: must be a string or null");
    normalized = profile.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(normalized)) {
      throw new Error("Invalid profile name");
    }
    if (normalized === "default") normalized = null;
  }
  await updateDeviceEntry(id, (e) => {
    if (normalized === null) delete e.profile;
    else e.profile = normalized;
  });
}

/**
 * PRP-06 — set (or clear with `null` / an empty list) the profiles a device
 * is served, in order (max DEVICE_PROFILES_MAX). Names are normalized and
 * deduplicated; existence is not checked (a missing profile is skipped when
 * my_context reads them). `profile` is left as it is: it applies again
 * when the list is cleared.
 */
export async function setDeviceProfiles(id: string, profiles: string[] | null): Promise<void> {
  let normalized: string[] | null = null;
  if (profiles !== null) {
    if (!Array.isArray(profiles)) throw new Error("Invalid profiles: must be a list of names");
    normalized = [];
    for (const p of profiles) {
      if (typeof p !== "string") throw new Error("Invalid profiles: names must be strings");
      const n = p.trim().toLowerCase();
      if (!PROFILE_NAME_RE.test(n)) throw new Error(`Invalid profile name: ${p}`);
      if (!normalized.includes(n)) normalized.push(n);
    }
    if (normalized.length > DEVICE_PROFILES_MAX) {
      throw new Error(`Invalid profiles: at most ${DEVICE_PROFILES_MAX}`);
    }
    if (normalized.length === 0) normalized = null;
  }
  await updateDeviceEntry(id, (e) => {
    if (normalized === null) delete e.profiles;
    else e.profiles = normalized;
  });
}

const DEVICE_KEY_PREFIX = "devices:";
const LABEL_MAX_LEN = 40;

/**
 * Overwrite a device entry with a revocation tombstone (keeps the label
 * for audit). Tombstones are tiny and keyed by an 8-hex tokenId; they are
 * kept indefinitely so a token that lingers in a stale env snapshot can
 * never regain access.
 */
async function writeRevocationTombstone(
  kv: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void> },
  key: string
): Promise<void> {
  const state = parseDeviceEntry(await kv.get(key));
  const label =
    state.kind === "ok" && typeof state.entry.label === "string" ? state.entry.label : "unnamed";
  const tombstone: DeviceKVEntry = {
    label,
    createdAt:
      state.kind === "ok" && typeof state.entry.createdAt === "string"
        ? state.entry.createdAt
        : new Date().toISOString(),
    revokedAt: new Date().toISOString(),
  };
  await kv.set(key, JSON.stringify(tombstone));
}

/** 16-hex SHA-256 prefix — matches rate-limit.ts hashToken(). */
function idHash16(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

/** Scan all rate-limit bucket keys for a given idHash across scopes. */
async function scanRateLimitKeysForToken(hash16: string): Promise<string[]> {
  const kv = getContextKVStore();
  // Key shape (tenant-wrapped by TenantKVStore): ratelimit:<scope>:<idHash>:<bucket>
  // scan() supports prefix patterns; we need to match the middle component,
  // so scan all ratelimit:* keys and filter by idHash locally.
  const all = await kvScanAll(kv, "ratelimit:*");
  return all.filter((k) => {
    const parts = k.split(":");
    // parts: ["ratelimit", "<scope>", "<idHash>", "<bucket>"]
    return parts.length === 4 && parts[2] === hash16;
  });
}

/**
 * Enumerate current devices: one row per token in `MCP_AUTH_TOKEN`, then the
 * clients that signed in with OAuth. KV-missing entries surface as
 * `{ label: "unnamed", createdAt: "unknown" }`.
 *
 * Audit 2026-11: an instance set up through /welcome has no token in
 * MCP_AUTH_TOKEN; its OAuth clients (Claude…) must still be listed.
 */
export async function listDevices(): Promise<DeviceRow[]> {
  const envValue = getConfig("MCP_AUTH_TOKEN");
  const tokens = parseTokens(envValue);

  const kv = getContextKVStore();
  const rows: DeviceRow[] = [];
  for (const t of tokens) {
    const id = tokenId(t);
    const raw = await kv.get(`${DEVICE_KEY_PREFIX}${id}`);
    let label = "unnamed";
    let createdAt = "unknown";
    let connectors: string[] | null = null;
    let skillTags: string[] | null = null;
    let profile: string | null = null;
    let access: AccessLevel = "full";
    let agent = agentRowFields({});
    // Display what resolution enforces: a corrupt entry is fail-closed and a
    // tombstoned token (rotated/revoked, still in a not-yet-redeployed env)
    // is refused — never show either as "All connectors".
    const state = parseDeviceEntry(raw);
    if (state.kind === "corrupt") {
      label = "corrupt entry";
      connectors = [];
      skillTags = [];
    } else if (state.kind === "ok") {
      const e = state.entry;
      if (typeof e.label === "string" && e.label.length > 0) label = e.label;
      if (typeof e.createdAt === "string" && e.createdAt.length > 0) createdAt = e.createdAt;
      connectors = e.connectors ?? null;
      skillTags = e.skillTags ?? null;
      profile = typeof e.profile === "string" ? e.profile : null;
      access = accessLevelOf(e);
      agent = agentRowFields(e);
      if (isRevoked(e)) {
        label = `${label} (revoked — pending redeploy)`;
        connectors = [];
        skillTags = [];
        access = "read";
      }
    }
    if (state.kind === "corrupt") access = "read";
    // AGT-04: a managed token is shown as such even when its entry is gone
    // (it is refused until the owner revokes or re-creates it).
    if (isManagedToken(t)) {
      agent.managed = true;
      if (state.kind === "absent") {
        label = "missing entry (refused)";
        connectors = [];
        skillTags = [];
        access = "read";
      }
    }
    const lastSeenAt = await getLastSeenAt(t);
    rows.push({
      tokenId: id,
      label,
      createdAt,
      lastSeenAt,
      connectors,
      skillTags,
      profile,
      access,
      writeAllowed: access === "full",
      ...agent,
    });
  }
  const listed = new Set(rows.map((r) => r.tokenId));
  rows.push(...(await listKvManagedDevices()).filter((r) => !listed.has(r.tokenId)));
  rows.push(...(await listOAuthDevices()));
  return rows;
}

/** Managed keys held in KV (not revoked), oldest first. */
async function listKvManagedDevices(): Promise<DeviceRow[]> {
  const kv = getContextKVStore();
  const keys = await kvScanAll(kv, `${DEVICE_KEY_PREFIX}*`);
  const rows: DeviceRow[] = [];
  for (const key of keys) {
    const id = key.slice(key.lastIndexOf(DEVICE_KEY_PREFIX) + DEVICE_KEY_PREFIX.length);
    const e = await kvManagedEntry(id, kv);
    if (!e || typeof e.tokenHash !== "string") continue;
    const access = accessLevelOf(e);
    rows.push({
      tokenId: id,
      label: typeof e.label === "string" && e.label ? e.label : "unnamed",
      createdAt: typeof e.createdAt === "string" && e.createdAt ? e.createdAt : "unknown",
      lastSeenAt: await lastSeenAtByHash(e.tokenHash.slice(0, 16)),
      connectors: e.connectors ?? null,
      skillTags: e.skillTags ?? null,
      profile: typeof e.profile === "string" ? e.profile : null,
      access,
      writeAllowed: access === "full",
      ...agentRowFields(e),
    });
  }
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The spec §7.4 fields of an entry, as a DeviceRow exposes them. */
function agentRowFields(
  e: Partial<DeviceKVEntry>
): Required<
  Pick<
    DeviceRow,
    | "deviceId"
    | "managed"
    | "tools"
    | "vaultWrite"
    | "vaultRead"
    | "profiles"
    | "suspendedAt"
    | "expiresAt"
    | "approvalTtlSeconds"
    | "budgets"
    | "profileId"
  >
> {
  return {
    deviceId: e.deviceId ?? null,
    managed: e.managed === true,
    tools: e.tools ?? null,
    vaultWrite: e.vaultWrite ?? null,
    vaultRead: e.vaultRead ?? null,
    profiles: e.profiles ?? null,
    suspendedAt: e.suspendedAt ?? null,
    expiresAt: e.expiresAt ?? null,
    approvalTtlSeconds: e.approvalTtlSeconds ?? null,
    budgets: e.budgets ?? null,
    profileId: e.profileId ?? null,
  };
}

/** Kebab House phase 1 — devices created by the OAuth flow (not revoked). */
export async function listOAuthDevices(): Promise<DeviceRow[]> {
  const kv = getContextKVStore();
  const keys = await kvScanAll(kv, `${DEVICE_KEY_PREFIX}*`);
  const rows: DeviceRow[] = [];
  for (const key of keys) {
    const id = key.slice(key.lastIndexOf(DEVICE_KEY_PREFIX) + DEVICE_KEY_PREFIX.length);
    if (!/^[0-9a-f]{8}$/.test(id)) continue;
    const state = parseDeviceEntry(await kv.get(`${DEVICE_KEY_PREFIX}${id}`));
    if (state.kind !== "ok" || !state.entry.oauth || isRevoked(state.entry)) continue;
    const e = state.entry;
    rows.push({
      tokenId: id,
      label: typeof e.label === "string" && e.label ? e.label : "OAuth client",
      createdAt: typeof e.createdAt === "string" ? e.createdAt : "unknown",
      lastSeenAt: null,
      connectors: e.connectors ?? null,
      skillTags: e.skillTags ?? null,
      profile: typeof e.profile === "string" ? e.profile : null,
      kind: "oauth",
      access: accessLevelOf(e),
      writeAllowed: accessLevelOf(e) === "full",
      ...agentRowFields(e),
    });
  }
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** True when `id` is an active (not revoked) OAuth device. */
export async function isOAuthDevice(id: string): Promise<boolean> {
  const state = parseDeviceEntry(await getContextKVStore().get(`${DEVICE_KEY_PREFIX}${id}`));
  return state.kind === "ok" && Boolean(state.entry.oauth) && !isRevoked(state.entry);
}

/**
 * The level an OAuth consent may grant. `assist` cannot be chosen on the
 * consent page while ASSIST_LEVEL_SELECTABLE is off: a request for it keeps
 * a device that already is `assist` as it is, and fails closed to "read"
 * otherwise.
 */
function consentAccess(requested: unknown, current?: AccessLevel): AccessLevel {
  if (isSelectableAccessLevel(requested)) return requested;
  if (requested === "assist" && current === "assist") return "assist";
  return "read";
}

/** Create the device entry of a newly authorized OAuth client. */
export async function createOAuthDevice(input: {
  id: string;
  label: string;
  clientId: string;
  clientName: string;
  connectors: string[] | null;
  skillTags: string[] | null;
  profile: string | null;
  access: AccessLevel;
  /** PRF-11: the profile chosen on the consent page, with its mirrored settings. */
  binding?: { profileId: string; mirror: DeviceMirrorFields } | undefined;
}): Promise<void> {
  const kv = getContextKVStore();
  const key = `${DEVICE_KEY_PREFIX}${input.id}`;
  // AGT-04: when an entry already sits under this id, its spec §7.4 fields
  // (tool list, zones, suspension, expiry…) are carried over, never dropped.
  const prev = parseDeviceEntry(await kv.get(key));
  const prevEntry = prev.kind === "ok" ? prev.entry : null;
  const access = consentAccess(input.access, prevEntry ? accessLevelOf(prevEntry) : undefined);
  const entry: DeviceKVEntry = {
    label: input.label.trim().slice(0, LABEL_MAX_LEN) || "OAuth client",
    createdAt: new Date().toISOString(),
    oauth: { clientId: input.clientId, clientName: input.clientName },
    writeAllowed: access === "full",
    access,
  };
  if (input.connectors !== null) entry.connectors = input.connectors;
  if (input.skillTags !== null) entry.skillTags = input.skillTags;
  if (input.profile) entry.profile = input.profile;
  if (prevEntry) copyAgentFields(prevEntry, entry);
  if (input.binding) {
    entry.profileId = input.binding.profileId;
    applyMirror(entry, input.binding.mirror);
  }
  await kv.set(key, JSON.stringify(entry));
}

/** What an existing OAuth device of a client looks like (re-authorization). */
export interface OAuthDeviceSettings {
  id: string;
  label: string;
  profile: string | null;
  skillTags: string[] | null;
  connectors: string[] | null;
  access: AccessLevel;
}

/**
 * Audit 2026-11 (A3): the active (not revoked) OAuth device of a client, so
 * a re-authorization reuses it instead of piling up duplicates. The most
 * recently created one wins when several exist (legacy duplicates).
 */
export async function findOAuthDeviceByClientId(
  clientId: string
): Promise<OAuthDeviceSettings | null> {
  const kv = getContextKVStore();
  const keys = await kvScanAll(kv, `${DEVICE_KEY_PREFIX}*`);
  let best: OAuthDeviceSettings | null = null;
  let bestCreatedAt = "";
  for (const key of keys) {
    const id = key.slice(key.lastIndexOf(DEVICE_KEY_PREFIX) + DEVICE_KEY_PREFIX.length);
    if (!/^[0-9a-f]{8}$/.test(id)) continue;
    const state = parseDeviceEntry(await kv.get(`${DEVICE_KEY_PREFIX}${id}`));
    if (state.kind !== "ok" || isRevoked(state.entry)) continue;
    const e = state.entry;
    if (!e.oauth || e.oauth.clientId !== clientId) continue;
    const createdAt = typeof e.createdAt === "string" ? e.createdAt : "";
    if (best && bestCreatedAt >= createdAt) continue;
    bestCreatedAt = createdAt;
    best = {
      id,
      label: typeof e.label === "string" && e.label ? e.label : "OAuth client",
      profile: typeof e.profile === "string" ? e.profile : null,
      skillTags: e.skillTags ?? null,
      connectors: e.connectors ?? null,
      access: accessLevelOf(e),
    };
  }
  return best;
}

/**
 * Audit 2026-11 (A3): apply the owner's consent to an OAuth client's device
 * once its authorization code is exchanged. The client's existing device is
 * reused and updated in place (label, profile, skill tags, access; the
 * connector scope set in the dashboard is kept); otherwise a device is
 * created under `fallbackId` (or a fresh id if that one is taken or was
 * revoked). Returns the device id the tokens must be bound to.
 */
export async function applyOAuthConsent(input: {
  fallbackId: string;
  label: string;
  clientId: string;
  clientName: string;
  skillTags: string[] | null;
  profile: string | null;
  access: AccessLevel;
  /**
   * PRF-11: the profile chosen on the consent page. The client is bound to
   * it (its settings mirrored, spec §4.5) in the same write; label, tags,
   * profile and access of the request are then ignored. A profile deleted
   * since the consent fails the exchange.
   */
  profileId?: string | undefined;
}): Promise<string> {
  const binding = input.profileId === undefined ? undefined : await consentBinding(input.profileId);
  const existing = await findOAuthDeviceByClientId(input.clientId);
  const access = binding ? binding.mirror.access : consentAccess(input.access, existing?.access);
  if (existing) {
    await updateDeviceEntry(existing.id, (e) => {
      e.oauth = { clientId: input.clientId, clientName: input.clientName };
      if (binding) {
        e.profileId = binding.profileId;
        applyMirror(e, binding.mirror);
        return;
      }
      e.label = input.label.trim().slice(0, LABEL_MAX_LEN) || e.label;
      if (input.skillTags === null) delete e.skillTags;
      else e.skillTags = input.skillTags;
      if (input.profile) e.profile = input.profile;
      else delete e.profile;
      e.access = access;
      e.writeAllowed = access === "full";
      e.oauth = { clientId: input.clientId, clientName: input.clientName };
    });
    return existing.id;
  }
  const kv = getContextKVStore();
  let id = input.fallbackId;
  // Never overwrite another device or a revocation tombstone.
  if (!/^[0-9a-f]{8}$/.test(id) || (await kv.get(`${DEVICE_KEY_PREFIX}${id}`)) !== null) {
    id = randomBytes(4).toString("hex");
  }
  await createOAuthDevice({
    id,
    label: input.label,
    clientId: input.clientId,
    clientName: input.clientName,
    connectors: null,
    skillTags: input.skillTags,
    profile: input.profile,
    access,
    binding,
  });
  return id;
}

/** PRF-11: the binding a consent writes; throws when the profile is gone. */
async function consentBinding(
  profileId: string
): Promise<{ profileId: string; mirror: DeviceMirrorFields }> {
  const { getBrainProfile, mirrorFieldsOf } = await import("./brain-profiles");
  const profile = isBrainProfileId(profileId) ? await getBrainProfile(profileId) : null;
  if (!profile) throw new Error(`profile_not_found: no profile "${profileId}"`);
  return { profileId: profile.id, mirror: await mirrorFieldsOf(profile) };
}

/**
 * AGT-05 — raised when a token that also opens the dashboard would become
 * an Asks first client: it could then approve its own actions.
 */
export class AdminTokenAssistError extends Error {
  constructor() {
    super(
      "This key also opens the dashboard, so a client that holds it could approve its own actions: it cannot use an Asks first profile. Set a separate ADMIN_AUTH_TOKEN for the dashboard, or create a new device key for the assistant."
    );
    this.name = "AdminTokenAssistError";
  }
}

/** AGT-05: refuse `assist` for a token id that opens the dashboard. */
async function assertNotAdminToken(id: string): Promise<void> {
  // Loaded lazily: only the `assist` path needs it.
  const { isAdminTokenId } = await import("./admin-token-use");
  if (await isAdminTokenId(id)) throw new AdminTokenAssistError();
}

/**
 * Set a device's access level (audit 2026-11). Works for static-token and
 * OAuth devices; `writeAllowed` is kept in sync on OAuth entries so older
 * readers see the same answer. AGT-05: a token that also opens the dashboard
 * can never be set to `assist`.
 */
export async function setDeviceAccessLevel(id: string, access: AccessLevel): Promise<void> {
  if (!isAccessLevel(access)) throw new Error("Invalid access level");
  if (access === "assist") {
    await assertNotAdminToken(id);
    // AGT-08: a write zone that holds Memory/ or the profile note never
    // becomes an Asks first client's.
    const current = parseDeviceEntry(await getContextKVStore().get(`${DEVICE_KEY_PREFIX}${id}`));
    if (current.kind === "ok") await assertAssistWriteZone(current.entry.vaultWrite);
  }
  await updateDeviceEntry(id, (e) => {
    e.access = access;
    if (e.oauth) e.writeAllowed = access === "full";
  });
}

/** Normalize a tool list: trimmed names, deduped, order kept. */
function normalizeToolList(tools: unknown): string[] {
  if (!Array.isArray(tools)) throw new Error("Invalid tools: must be an array of tool names");
  const out: string[] = [];
  for (const t of tools) {
    const name = typeof t === "string" ? t.trim() : "";
    if (!name) throw new Error("Invalid tools: tool names must be non-empty strings");
    if (!out.includes(name)) out.push(name);
  }
  if (!isToolList(out)) throw new Error("Invalid tools: too many names, or a malformed name");
  return out;
}

/**
 * AGT-04 — set (or clear with `null`) a device's tool list. With a list,
 * only these tools are listed and callable, plus the tools of the
 * scope-exempt core connectors; it intersects with the connector scope. An
 * empty list is a valid "core tools only" lock.
 */
export async function setDeviceTools(id: string, tools: string[] | null): Promise<void> {
  const normalized = tools === null ? null : normalizeToolList(tools);
  await updateDeviceEntry(id, (e) => {
    if (normalized === null) delete e.tools;
    else e.tools = normalized;
  });
}

/**
 * AGT-08 (spec §7.5 rule 7) — raised when an `assist` device would get a
 * write zone holding `Memory/` or the profile note.
 */
export class ReservedVaultZoneError extends Error {
  constructor(folder: string) {
    super(
      `Invalid vault write folder "${folder}": a client whose profile is Asks first can never write Memory/ or the profile note. Use a folder under Agents/ (for example Agents/<name>/).`
    );
    this.name = "ReservedVaultZoneError";
  }
}

/** AGT-08: refuse an `assist` write zone that holds a reserved path. */
export async function assertAssistWriteZone(
  zone: readonly string[] | null | undefined
): Promise<void> {
  if (!zone || zone.length === 0) return;
  // Loaded lazily: only the `assist` path needs the instance settings.
  const [{ getInstanceConfigAsync }, { reservedZoneFolder, DEFAULT_CONTEXT_PATH }] =
    await Promise.all([import("./config"), import("./vault-zones")]);
  const contextPath = (await getInstanceConfigAsync()).contextPath || DEFAULT_CONTEXT_PATH;
  const bad = reservedZoneFolder(zone, contextPath);
  if (bad !== null) throw new ReservedVaultZoneError(bad);
}

/** Normalize a zone: folders with a trailing slash, NFC, deduped, validated. */
async function normalizeVaultZone(folders: unknown, what: string): Promise<string[]> {
  if (!Array.isArray(folders)) throw new Error(`Invalid ${what}: must be an array of folders`);
  const { normalizeZoneFolder } = await import("./vault-zones");
  const out: string[] = [];
  for (const f of folders) {
    let n: string;
    try {
      n = normalizeZoneFolder(typeof f === "string" ? f.trim() : "");
    } catch (err) {
      throw new Error(`Invalid ${what}: ${JSON.stringify(f)} — ${(err as Error).message}`, {
        cause: err,
      });
    }
    if (!out.includes(n)) out.push(n);
  }
  if (!isVaultFolderList(out)) throw new Error(`Invalid ${what}: too many or malformed folders`);
  return out;
}

/**
 * AGT-08 — set (or clear with `null`) a device's vault write and read
 * folders. Each argument left `undefined` is unchanged. For an `assist`
 * device, a write folder holding `Memory/` or the profile note is refused
 * (the scoped vault backend refuses those paths again at write time).
 */
export async function setDeviceVaultZones(
  id: string,
  zones: { vaultWrite?: string[] | null; vaultRead?: string[] | null }
): Promise<void> {
  const write =
    zones.vaultWrite === undefined || zones.vaultWrite === null
      ? zones.vaultWrite
      : await normalizeVaultZone(zones.vaultWrite, "vault write folders");
  const read =
    zones.vaultRead === undefined || zones.vaultRead === null
      ? zones.vaultRead
      : await normalizeVaultZone(zones.vaultRead, "vault read folders");
  if (write) {
    const current = parseDeviceEntry(await getContextKVStore().get(`${DEVICE_KEY_PREFIX}${id}`));
    if (current.kind === "ok" && accessLevelOf(current.entry) === "assist") {
      await assertAssistWriteZone(write);
    }
  }
  await updateDeviceEntry(id, (e) => {
    if (write === null) delete e.vaultWrite;
    else if (write !== undefined) e.vaultWrite = write;
    if (read === null) delete e.vaultRead;
    else if (read !== undefined) e.vaultRead = read;
  });
}

/**
 * AGT-06a — suspend a device: every route refuses its token at once. No
 * other setting is touched, so resuming restores access as it was.
 */
export async function suspendDevice(id: string): Promise<void> {
  await updateDeviceEntry(id, (e) => {
    if (e.suspendedAt === undefined) e.suspendedAt = new Date().toISOString();
  });
}

/** AGT-06a — resume a suspended device (identical settings). */
export async function resumeDevice(id: string): Promise<void> {
  await updateDeviceEntry(id, (e) => {
    delete e.suspendedAt;
  });
}

/**
 * AGT-06a — set (or clear with `null`) the moment a device stops being
 * accepted. Stored as an ISO date.
 */
export async function setDeviceExpiry(id: string, expiresAt: string | null): Promise<void> {
  let iso: string | null = null;
  if (expiresAt !== null) {
    if (!isIsoDate(expiresAt)) throw new Error("Invalid expiry: must be a date");
    iso = new Date(expiresAt).toISOString();
  }
  await updateDeviceEntry(id, (e) => {
    if (iso === null) delete e.expiresAt;
    else e.expiresAt = iso;
  });
}

/** Settings of a managed device created by the dashboard, an invite or a preset. */
export interface ManagedDeviceInput {
  label: string;
  /** Explicit level: a managed device never falls back to an implicit "full". */
  access: AccessLevel;
  connectors?: string[] | null | undefined;
  skillTags?: string[] | null | undefined;
  profile?: string | null | undefined;
  tools?: string[] | null | undefined;
  vaultWrite?: string[] | null | undefined;
  vaultRead?: string[] | null | undefined;
  profiles?: string[] | null | undefined;
  expiresAt?: string | null | undefined;
  approvalTtlSeconds?: number | null | undefined;
  budgets?: DeviceBudgets | null | undefined;
}

/**
 * AGT-04 — create a managed device: mint a prefixed token and write its
 * entry, which holds the token's full hash. The key lives in KV ONLY.
 *
 * Fix (2026-11): it used to be appended to `MCP_AUTH_TOKEN` (`.env` locally,
 * the Vercel API on Vercel). That changed which token is the admin token —
 * on a /welcome install it created MCP_AUTH_TOKEN, so in production the
 * dashboard answered 503 and every device key also opened the dashboard —
 * and two creations at once each rewrote the list from the same snapshot,
 * losing one key. Now each key is its own KV entry (created only when
 * absent): nothing else is read, modified or rewritten, so concurrent
 * creations cannot lose one another, and MCP_AUTH_TOKEN, `.env` and the
 * admin token are never touched. The transport accepts the key by checking
 * its hash (resolveManagedKvToken); revoking it is a tombstone.
 *
 * The entry is read back before the token is returned: a token is never
 * handed out without a readable entry.
 */
export async function createManagedDevice(
  input: ManagedDeviceInput
): Promise<{ token: string; tokenId: string; deviceId: string }> {
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (label.length === 0 || label.length > LABEL_MAX_LEN || /[\r\n]/.test(label)) {
    throw new Error(`Invalid label: must be 1-${LABEL_MAX_LEN} chars on one line`);
  }
  if (!isAccessLevel(input.access)) throw new Error("Invalid access level");
  // AGT-08: an `assist` device never gets a write zone holding Memory/ or
  // the profile note. (AGT-05 needs no check here: a key minted now lives in
  // KV only and never opens the dashboard.)
  if (input.access === "assist") await assertAssistWriteZone(input.vaultWrite);

  const deviceId = `dev_${randomBytes(8).toString("hex")}`;
  const entry: DeviceKVEntry = {
    label,
    createdAt: new Date().toISOString(),
    access: input.access,
    managed: true,
    deviceId,
  };
  if (input.connectors) {
    const known = new Set(getKnownConnectorIds());
    for (const c of input.connectors) {
      if (typeof c !== "string" || !known.has(c)) {
        throw new Error(`Unknown connector id: ${JSON.stringify(c)}`);
      }
    }
    entry.connectors = [...new Set(input.connectors)];
  }
  if (input.skillTags) entry.skillTags = input.skillTags;
  if (input.profile) entry.profile = input.profile;
  if (input.tools) entry.tools = normalizeToolList(input.tools);
  if (input.vaultWrite) entry.vaultWrite = input.vaultWrite;
  if (input.vaultRead) entry.vaultRead = input.vaultRead;
  if (input.profiles) entry.profiles = input.profiles;
  if (input.expiresAt) {
    if (!isIsoDate(input.expiresAt)) throw new Error("Invalid expiry: must be a date");
    entry.expiresAt = new Date(input.expiresAt).toISOString();
  }
  if (input.approvalTtlSeconds != null) entry.approvalTtlSeconds = input.approvalTtlSeconds;
  if (input.budgets) entry.budgets = input.budgets;

  // Validate exactly as the reader will: a malformed field would make the
  // entry corrupt, and a managed token with a corrupt entry is refused.
  const serialized = JSON.stringify(entry);
  if (parseDeviceEntry(serialized).kind !== "ok") throw new Error("Invalid device settings");

  const kv = getContextKVStore();
  for (let attempt = 0; attempt < 3; attempt++) {
    const token = mintManagedToken();
    const id = tokenId(token);
    const key = `${DEVICE_KEY_PREFIX}${id}`;
    const serializedEntry = JSON.stringify({ ...entry, tokenHash: tokenHashOf(token) });
    // Never overwrite another device (or a tombstone) under the same 8-hex id.
    if (!(await createEntryIfAbsent(kv, key, serializedEntry))) continue;
    const stored = parseDeviceEntry(await kv.get(key));
    if (stored.kind !== "ok" || stored.entry.managed !== true || !stored.entry.tokenHash) {
      await kv.delete(key).catch(() => undefined);
      throw new Error("Device entry could not be stored; no token was created");
    }
    return { token, tokenId: id, deviceId };
  }
  throw new Error("Device entry could not be stored; no token was created");
}

/** Write `value` under `key` only when the key is absent (atomic when the store offers it). */
async function createEntryIfAbsent(
  kv: ReturnType<typeof getContextKVStore>,
  key: string,
  value: string
): Promise<boolean> {
  if (typeof kv.setIfNotExists === "function") return (await kv.setIfNotExists(key, value)).ok;
  if ((await kv.get(key)) !== null) return false;
  await kv.set(key, value);
  return true;
}

/**
 * The entry of a managed key that lives in KV (has a `tokenHash`), or null.
 * Revoked entries are tombstones without a hash: they are not one.
 */
async function kvManagedEntry(
  id: string,
  kv: { get(key: string): Promise<string | null> } = getContextKVStore()
): Promise<Partial<DeviceKVEntry> | null> {
  if (!/^[0-9a-f]{8}$/.test(id)) return null;
  const state = parseDeviceEntry(await kv.get(`${DEVICE_KEY_PREFIX}${id}`));
  if (state.kind !== "ok") return null;
  const e = state.entry;
  if (e.managed !== true || !isTokenHash(e.tokenHash) || isRevoked(e)) return null;
  return e;
}

/** True when `id` is a managed key held in KV (created by the dashboard, an invite, a preset). */
export async function isKvManagedDevice(id: string): Promise<boolean> {
  return (await kvManagedEntry(id)) !== null;
}

/**
 * The transport's check of a managed key that is not in MCP_AUTH_TOKEN: its
 * token id when the root-namespace entry holds this key's hash, else null.
 * Suspension, expiry and the rest are then refused by the token's standing.
 */
export async function resolveManagedKvToken(
  rawToken: string,
  kv: { get(key: string): Promise<string | null> } = getTenantKVStore(null)
): Promise<string | null> {
  if (!isManagedToken(rawToken)) return null;
  const id = tokenId(rawToken);
  const e = await kvManagedEntry(id, kv);
  if (!e || typeof e.tokenHash !== "string") return null;
  return safeCompare(e.tokenHash, tokenHashOf(rawToken)) ? id : null;
}

/** The key the instance was set up with, and where it lives. */
export interface MainKey {
  token: string;
  tokenId: string;
  source: "env" | "bootstrap";
}

/**
 * AI clients (2026-11) — the main key: the first legacy (not managed)
 * token of MCP_AUTH_TOKEN, else the bootstrap token minted by /welcome.
 * Its raw value never leaves the server.
 */
export async function getMainKey(): Promise<MainKey | null> {
  const env = parseTokens(getConfig("MCP_AUTH_TOKEN"));
  const first = env.find((t) => !isManagedToken(t));
  if (first) return { token: first, tokenId: tokenId(first), source: "env" };
  if (env.length > 0) return null;
  const { getBootstrapAuthToken } = await import("./first-run");
  const boot = getBootstrapAuthToken();
  return boot ? { token: boot, tokenId: tokenId(boot), source: "bootstrap" } : null;
}

/**
 * The main key as a device row. For the env case it is the row listDevices
 * already has; the bootstrap token has no row there, so it is built here
 * (its entry, if the owner renamed it, gives the label).
 */
export async function mainKeyRow(
  main: MainKey,
  rows: readonly DeviceRow[]
): Promise<DeviceRow & { source: "env" | "bootstrap" }> {
  const listed = rows.find((r) => r.tokenId === main.tokenId);
  if (listed) return { ...listed, source: main.source };
  const state = parseDeviceEntry(
    await getContextKVStore().get(`${DEVICE_KEY_PREFIX}${main.tokenId}`)
  );
  const e = state.kind === "ok" ? state.entry : {};
  const access =
    state.kind === "ok" ? accessLevelOf(e) : state.kind === "corrupt" ? "read" : "full";
  return {
    tokenId: main.tokenId,
    label: typeof e.label === "string" && e.label ? e.label : "unnamed",
    createdAt: typeof e.createdAt === "string" ? e.createdAt : "unknown",
    lastSeenAt: await getLastSeenAt(main.token),
    connectors: e.connectors ?? null,
    skillTags: e.skillTags ?? null,
    profile: typeof e.profile === "string" ? e.profile : null,
    kind: "token",
    access,
    writeAllowed: access === "full",
    ...agentRowFields(e),
    source: main.source,
  };
}

/**
 * AI clients (2026-11) — rotate the bootstrap main key (no MCP_AUTH_TOKEN).
 * The new token gets the old entry (label, scope) and keeps the old stable
 * id, so the activity and the detected clients carry on; the old token id
 * is tombstoned, which refuses it on every lambda at once.
 */
export async function rotateBootstrapMainKey(): Promise<{ newToken: string; newTokenId: string }> {
  const { rotateBootstrapToken } = await import("./first-run");
  const rotated = await rotateBootstrapToken();
  if (!rotated) throw new Error("not_found: no bootstrap key to rotate");
  const oldId = tokenId(rotated.oldToken);
  const newTokenId = tokenId(rotated.newToken);
  const kv = getContextKVStore();
  const oldKey = `${DEVICE_KEY_PREFIX}${oldId}`;
  const state = parseDeviceEntry(await kv.get(oldKey));
  const entry: DeviceKVEntry = { label: "unnamed", createdAt: new Date().toISOString() };
  if (state.kind === "ok") {
    const prev = state.entry;
    if (typeof prev.label === "string" && prev.label) entry.label = prev.label;
    if (typeof prev.createdAt === "string" && prev.createdAt) entry.createdAt = prev.createdAt;
    if (prev.connectors !== undefined) entry.connectors = prev.connectors;
    if (prev.skillTags !== undefined) entry.skillTags = prev.skillTags;
    if (typeof prev.profile === "string") entry.profile = prev.profile;
    if (prev.access !== undefined) entry.access = accessLevelOf(prev);
    copyAgentFields(prev, entry);
    entry.deviceId = prev.deviceId ?? oldId;
  } else {
    entry.deviceId = oldId;
  }
  await kv.set(`${DEVICE_KEY_PREFIX}${newTokenId}`, JSON.stringify(entry));
  await writeRevocationTombstone(kv, oldKey);
  await clearDeviceRateLimit(rotated.oldToken);
  return { newToken: rotated.newToken, newTokenId };
}

/** Toggle write access of an OAuth device (TRU-05). Back-compat: true = "full", false = "read". */
export async function setDeviceWriteAllowed(id: string, allowed: boolean): Promise<void> {
  await setDeviceAccessLevel(id, allowed ? "full" : "read");
}

/** Revoke an OAuth device: tombstone (its tokens stop resolving at once). */
export async function revokeOAuthDevice(id: string): Promise<void> {
  const kv = getContextKVStore();
  await writeRevocationTombstone(kv, `${DEVICE_KEY_PREFIX}${id}`);
}

/**
 * Access level of the caller device in one KV namespace (audit 2026-11).
 * No entry → "full" (static token never labelled, KV-only bootstrap
 * token); corrupt or revoked → "read" (fail closed).
 */
export async function getDeviceAccessLevelFrom(
  id: string,
  kv: { get(key: string): Promise<string | null> }
): Promise<AccessLevel> {
  const state = parseDeviceEntry(await kv.get(`${DEVICE_KEY_PREFIX}${id}`));
  if (state.kind === "absent") return "full";
  if (state.kind === "corrupt" || isRefused(state.entry)) return "read";
  return accessLevelOf(state.entry);
}

/**
 * Whether the caller device may use every destructive tool (TRU-05).
 * Derived from the access level: true only for "full".
 */
export async function getDeviceWriteAllowedFrom(
  id: string,
  kv: { get(key: string): Promise<string | null> }
): Promise<boolean> {
  return (await getDeviceAccessLevelFrom(id, kv)) === "full";
}

/**
 * Read a token's connector allowlist in the current (tenant) namespace.
 * Returns the stored array, or `null` when the token has no scope (missing
 * entry or absent `connectors` field — full access). SEC-04: a corrupt
 * entry or a revoked token yields `[]` (fail closed). Never throws on
 * parse errors.
 *
 * `id` is the 8-hex `tokenId` (see auth.ts). Reads through
 * `getContextKVStore()` so tenant isolation is automatic.
 */
export async function getDeviceConnectors(id: string): Promise<string[] | null> {
  const access = await getDeviceAccess(id, getContextKVStore());
  if (access === "revoked") return [];
  return access;
}

/**
 * Read one token's access level from a specific KV namespace. Used by
 * token-scope.ts, which consults both the root and the tenant namespace
 * (SEC-04) and keeps the most restrictive answer.
 */
export async function getDeviceAccess(
  id: string,
  kv: { get(key: string): Promise<string | null> }
): Promise<DeviceAccess> {
  const raw = await kv.get(`${DEVICE_KEY_PREFIX}${id}`);
  return deviceAccessFromState(parseDeviceEntry(raw));
}

/**
 * Set (or clear) a token's connector allowlist. Read-modify-write that
 * preserves the existing `label` + `createdAt` (mirrors setDeviceLabel).
 *
 * - `connectors` = array → validated against the known connector ids;
 *   unknown ids throw. Deduped + order-stable. An empty array is a valid
 *   "nothing but core" lock.
 * - `connectors` = `null` → the field is removed (token returns to full
 *   access).
 *
 * Creates the entry with `label: "unnamed"` + fresh `createdAt` when none
 * exists yet, so a scope can be pinned to a token that was never labelled.
 */
export async function setDeviceConnectors(id: string, connectors: string[] | null): Promise<void> {
  let validated: string[] | null = null;
  if (connectors !== null) {
    if (!Array.isArray(connectors)) {
      throw new Error("Invalid connectors: must be an array of connector ids or null");
    }
    const known = new Set(getKnownConnectorIds());
    const seen = new Set<string>();
    validated = [];
    for (const c of connectors) {
      if (typeof c !== "string" || !known.has(c)) {
        throw new Error(`Unknown connector id: ${JSON.stringify(c)}`);
      }
      if (!seen.has(c)) {
        seen.add(c);
        validated.push(c);
      }
    }
  }

  // An explicit scope (re)set may repair a corrupt entry.
  await updateDeviceEntry(
    id,
    (e) => {
      if (validated === null) delete e.connectors;
      else e.connectors = validated;
    },
    { allowCorruptReset: true }
  );
}

/**
 * Validate + persist a device label. 1-40 printable chars, no newlines.
 * Preserves existing `createdAt` when rewriting an existing entry; sets
 * `createdAt = now` when creating.
 */
export async function setDeviceLabel(id: string, label: string): Promise<void> {
  const trimmed = typeof label === "string" ? label.trim() : "";
  if (trimmed.length === 0 || trimmed.length > LABEL_MAX_LEN) {
    throw new Error(`Invalid label: must be 1-${LABEL_MAX_LEN} chars (got ${trimmed.length})`);
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error("Invalid label: newlines are not allowed");
  }

  // SEC-03b: preserves connectors, skillTags and any revocation tombstone;
  // refuses to rewrite a corrupt entry (would silently grant full access).
  await updateDeviceEntry(id, (e) => {
    e.label = trimmed;
  });
}

/**
 * Revoke a device: remove its token from `MCP_AUTH_TOKEN`, delete its KV
 * entry, and clear any rate-limit buckets keyed on its idHash. Best-effort
 * on all three; returns flags indicating what was done.
 *
 * Caller supplies the raw token (looked up via the admin route from the
 * current env list) so we can derive the 16-hex idHash without keeping
 * raw tokens in KV. If called with an unknown tokenId the env splice
 * silently no-ops (nothing to remove); returns `{ kvDeleted, ... }`
 * reflecting the actual state.
 */
export async function deleteDevice(
  id: string,
  rawToken: string
): Promise<{
  envDeleted: boolean;
  kvDeleted: boolean;
  rateLimitBucketsDeleted: number;
}> {
  // 1) Splice env list.
  const currentEnv = getConfig("MCP_AUTH_TOKEN");
  const tokens = parseTokens(currentEnv);
  let envDeleted = false;
  const filtered: string[] = [];
  for (const t of tokens) {
    if (t === rawToken) {
      envDeleted = true;
      continue;
    }
    filtered.push(t);
  }
  if (envDeleted) {
    await getEnvStore().write({ MCP_AUTH_TOKEN: filtered.join(",") });
  }

  // 2) Replace the KV entry with a revocation tombstone (SEC-06). The env
  // edit above only takes effect on the next deploy on Vercel; until then
  // the token still authenticates, and a *deleted* entry would mean "no
  // scope" = full access. The tombstone makes the transport refuse it now.
  const kv = getContextKVStore();
  const labelKey = `${DEVICE_KEY_PREFIX}${id}`;
  const labelExisted = (await kv.get(labelKey)) !== null;
  await writeRevocationTombstone(kv, labelKey);

  // 3) Clear rate-limit buckets.
  const rateLimitBucketsDeleted = await clearDeviceRateLimit(rawToken);

  return { envDeleted, kvDeleted: labelExisted, rateLimitBucketsDeleted };
}

/**
 * Revoke a managed key held in KV: its entry becomes a tombstone (no hash
 * left, so the key stops authenticating at once) and its rate-limit buckets
 * are cleared. Returns false when `id` is not such a key.
 */
export async function revokeKvManagedDevice(
  id: string
): Promise<{ kvDeleted: boolean; rateLimitBucketsDeleted: number } | null> {
  const kv = getContextKVStore();
  const e = await kvManagedEntry(id, kv);
  if (!e || typeof e.tokenHash !== "string") return null;
  await writeRevocationTombstone(kv, `${DEVICE_KEY_PREFIX}${id}`);
  const rateLimitBucketsDeleted = await clearRateLimitByHash(e.tokenHash.slice(0, 16));
  return { kvDeleted: true, rateLimitBucketsDeleted };
}

/**
 * Rotate a managed key held in KV: a new managed key gets the old entry
 * (label, scope, binding, stable id) under its own id and hash, written
 * before the old id is tombstoned. MCP_AUTH_TOKEN is never touched.
 */
async function rotateKvManagedDevice(
  id: string,
  prev: Partial<DeviceKVEntry>
): Promise<{ newToken: string; newTokenId: string }> {
  const kv = getContextKVStore();
  const base: DeviceKVEntry = {
    label: typeof prev.label === "string" && prev.label ? prev.label : "unnamed",
    createdAt:
      typeof prev.createdAt === "string" && prev.createdAt
        ? prev.createdAt
        : new Date().toISOString(),
  };
  if (prev.connectors !== undefined) base.connectors = prev.connectors;
  if (prev.skillTags !== undefined) base.skillTags = prev.skillTags;
  if (typeof prev.profile === "string") base.profile = prev.profile;
  base.access = accessLevelOf(prev);
  copyAgentFields(prev, base);
  base.deviceId = prev.deviceId ?? id;
  base.managed = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const newToken = mintManagedToken();
    const newTokenId = tokenId(newToken);
    const value = JSON.stringify({ ...base, tokenHash: tokenHashOf(newToken) });
    if (!(await createEntryIfAbsent(kv, `${DEVICE_KEY_PREFIX}${newTokenId}`, value))) continue;
    await writeRevocationTombstone(kv, `${DEVICE_KEY_PREFIX}${id}`);
    if (typeof prev.tokenHash === "string") await clearRateLimitByHash(prev.tokenHash.slice(0, 16));
    return { newToken, newTokenId };
  }
  throw new Error("rotate_failed: the new key's entry could not be stored");
}

/**
 * Rotate a device key. MCP_AUTH_TOKEN is never written (A-01, 2026-11
 * audit): the new key is always a managed key held in KV (its entry keeps
 * the old label, scope, profile, stable id and agent fields), and the old
 * token id gets a revocation tombstone, which refuses the old key at once
 * even while it is still listed in the env.
 *
 * The main key (first legacy token of MCP_AUTH_TOKEN) is not rotated here:
 * it lives in the host's environment, and replacing it there is the owner's
 * call (`main_key_env`). The bootstrap main key rotates through
 * rotateBootstrapMainKey.
 *
 * Throws `not_found` when the id is neither a KV key nor a listed token.
 */
export async function rotateDeviceToken(
  id: string
): Promise<{ newToken: string; newTokenId: string }> {
  // A managed key held in KV rotates in KV.
  const kvEntry = await kvManagedEntry(id);
  if (kvEntry) return rotateKvManagedDevice(id, kvEntry);

  const tokens = parseTokens(getConfig("MCP_AUTH_TOKEN"));
  const oldToken = tokens.find((t) => tokenId(t) === id);
  if (!oldToken) throw new Error(`not_found: tokenId ${id} is not a known device key`);
  const main = tokens.find((t) => !isManagedToken(t));
  if (main !== undefined && tokenId(main) === id) {
    throw new Error(
      "main_key_env: the main key is set in MCP_AUTH_TOKEN on your host. Replace it there and redeploy to rotate it."
    );
  }

  const kv = getContextKVStore();
  const state = parseDeviceEntry(await kv.get(`${DEVICE_KEY_PREFIX}${id}`));
  let prev: Partial<DeviceKVEntry>;
  if (state.kind === "ok") {
    if (isRevoked(state.entry)) throw new Error(`not_found: tokenId ${id} was revoked`);
    prev = state.entry;
  } else if (state.kind === "corrupt" || isManagedToken(oldToken)) {
    // Fail closed, mirrors token-scope resolution (a managed token without
    // a readable entry is refused: it restarts from nothing).
    prev = { connectors: [], skillTags: [], access: "read" };
  } else {
    // A legacy token without an entry had full access: so has its successor.
    prev = {};
  }
  const rotated = await rotateKvManagedDevice(id, prev);
  // Clear old rate-limit buckets — the new key starts with a clean slate.
  await clearDeviceRateLimit(oldToken);
  return rotated;
}

/**
 * Scan rate-limit buckets for a token's idHash; return the end timestamp
 * of the most-recent bucket as an ISO string, or null when no activity
 * has been recorded. Matches the rate-limit bucket shape
 * `ratelimit:<scope>:<idHash>:<minuteBucket>` (4 parts under the tenant
 * wrapper).
 */
export async function getLastSeenAt(rawToken: string): Promise<string | null> {
  return lastSeenAtByHash(idHash16(rawToken));
}

async function lastSeenAtByHash(hash: string): Promise<string | null> {
  const keys = await scanRateLimitKeysForToken(hash);
  if (keys.length === 0) return null;
  let maxBucket = -1;
  for (const k of keys) {
    const parts = k.split(":");
    const bucketStr = parts[3];
    if (!bucketStr) continue;
    const bucket = parseInt(bucketStr, 10);
    if (Number.isFinite(bucket) && bucket > maxBucket) maxBucket = bucket;
  }
  if (maxBucket < 0) return null;
  // Bucket window is 1 minute; the bucket ENDS at (bucket + 1) * 60_000.
  return new Date((maxBucket + 1) * 60_000).toISOString();
}

/**
 * Clear every rate-limit bucket keyed on this token's idHash across all
 * scopes. Returns the count deleted. Best-effort; failures swallowed by
 * the underlying KV backend.
 */
export async function clearDeviceRateLimit(rawToken: string): Promise<number> {
  return clearRateLimitByHash(idHash16(rawToken));
}

async function clearRateLimitByHash(hash: string): Promise<number> {
  const keys = await scanRateLimitKeysForToken(hash);
  const kv = getContextKVStore();
  for (const k of keys) {
    await kv.delete(k);
  }
  return keys.length;
}

// ── Profiles v3 (PRF-02) ─────────────────────────────────────────────

/**
 * The legacy settings of a device entry, as a profile mirrors them (spec
 * §4.5). `null` removes the field.
 */
export interface DeviceMirrorFields {
  access: AccessLevel;
  connectors: string[] | null;
  skillTags: string[] | null;
  profile: string | null;
  profiles: string[] | null;
  tools: string[] | null;
  vaultWrite: string[] | null;
  vaultRead: string[] | null;
  budgets: DeviceBudgets | null;
  approvalTtlSeconds: number | null;
}

function applyMirror(e: DeviceKVEntry, m: DeviceMirrorFields): void {
  e.access = m.access;
  if (e.oauth) e.writeAllowed = m.access === "full";
  const set = <K extends keyof DeviceKVEntry>(k: K, v: DeviceKVEntry[K] | null) => {
    if (v === null || v === undefined) delete e[k];
    else e[k] = v;
  };
  set("connectors", m.connectors);
  set("skillTags", m.skillTags);
  set("profile", m.profile);
  set("profiles", m.profiles);
  set("tools", m.tools);
  set("vaultWrite", m.vaultWrite);
  set("vaultRead", m.vaultRead);
  set("budgets", m.budgets);
  set("approvalTtlSeconds", m.approvalTtlSeconds);
}

/**
 * PRF-02 / spec §4.5 — write a device's binding: `profileId` (or remove it
 * with `null`) and, when given, the legacy fields mirrored from the profile.
 * Every other field (identity, suspension, expiry, revocation) is kept.
 * Called by the profile store (src/core/brain-profiles.ts), which validates.
 */
export async function writeDeviceBinding(
  id: string,
  profileId: string | null,
  mirror: DeviceMirrorFields | null
): Promise<void> {
  if (profileId !== null && !isBrainProfileId(profileId)) throw new Error("Invalid profile id");
  await updateDeviceEntry(id, (e) => {
    if (profileId === null) delete e.profileId;
    else e.profileId = profileId;
    if (mirror) applyMirror(e, mirror);
  });
}

/**
 * PRF-02 — bind a client to a profile (the profile must exist), mirroring
 * its settings on the entry. `null` unbinds: the entry keeps the mirrored
 * settings ("Custom settings"), which never give more than the profile did.
 */
export async function setDeviceProfileId(id: string, profileId: string | null): Promise<void> {
  // Loaded lazily: the profile store imports this module.
  const { bindDeviceToProfile } = await import("./brain-profiles");
  await bindDeviceToProfile(id, profileId);
}

/** PRF-02 — the profile id of a device entry in the current namespace, or null. */
export async function getDeviceProfileId(id: string): Promise<string | null> {
  const state = parseDeviceEntry(await getContextKVStore().get(`${DEVICE_KEY_PREFIX}${id}`));
  return state.kind === "ok" && typeof state.entry.profileId === "string"
    ? state.entry.profileId
    : null;
}
