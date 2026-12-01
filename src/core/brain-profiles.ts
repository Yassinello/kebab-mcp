/**
 * Profiles v3 (docs/specs/profiles-cdc.md §1.2) — PRF-01, the profile store.
 *
 * A profile carries everything an AI client receives and may do: name and
 * role, instructions (context documents), mode, one rule per tool, apps and
 * accounts, skills, readable and writable notes, limits. A client entry
 * (src/core/devices.ts) only carries `profileId`; the resolution reads the
 * settings here instead of on the entry (src/core/token-scope.ts).
 *
 * Storage (ROOT namespace — `getKVStore()`, never the tenant store, so a
 * tenant header can neither swap nor hide a profile):
 *
 *   brainprofile:<id>          one profile (JSON, shape below)
 *   brainprofile:tombstones    ids deleted once, never created again
 *
 * `default` is synthesized while it is not stored (mode `full`, every
 * setting null, name "Chief of Staff"): a client of `default` is never
 * refused for lack of it. It can be edited, never deleted. A stored
 * `default` still named "Assistant" (its built-in name before v0.1.36) is
 * read as "Chief of Staff" (src/core/default-profile-name.ts).
 *
 * The setting fields have exactly the shape and meaning of the device
 * fields they replace, so the resolution reuses the tested code (§1.2).
 */
import { createHash } from "node:crypto";
import { toMsg } from "./error-utils";
import { getKVStore, kvScanAll, type KVStore } from "./kv-store";
import { isAccessLevel, type AccessLevel } from "./access-levels";
import {
  AdminTokenAssistError,
  assertAssistWriteZone,
  isApprovalTtl,
  isBrainProfileId,
  isBudgets,
  isProfileList,
  isToolList,
  isVaultFolderList,
  parseDeviceEntry,
  writeDeviceBinding,
  type DeviceBudgets,
  type DeviceMirrorFields,
} from "./devices";
import { getKnownConnectorIds, loadConnectorManifest } from "./registry";
import { decideToolAccess, toolGroupKey, type AccessGatedTool } from "./tool-access";
import { TOOL_RULES, isToolRule, ruleViolation, type ToolRule } from "./tool-rules";
import { DEFAULT_PROFILE_NAME, defaultProfileName } from "./default-profile-name";

export interface BrainProfile {
  id: string;
  name: string;
  role?: string;
  mode: AccessLevel;
  rules: Record<string, ToolRule>;
  /**
   * Rules per group of a connector's tools ("<connectorId>:read" — tools
   * that change nothing — or "<connectorId>:write"), so a tool the connector
   * gains later gets the group's rule. Applied when the tool has no rule of
   * its own: tool rule > group rule > mode default (src/core/tool-access.ts).
   * Absent = none.
   */
  groupRules?: Record<string, ToolRule>;
  tools: string[] | null;
  connectors: string[] | null;
  accounts: Record<string, string[]>;
  skillTags: string[] | null;
  contextDocs: string[];
  vaultRead: string[] | null;
  vaultWrite: string[] | null;
  budgets: DeviceBudgets | null;
  approvalTtlSeconds: number | null;
  /**
   * In-client approval (spec §2.4): where the owner approves this profile's
   * held calls — "client" (in the AI client, through MCP elicitation, when
   * it supports it; the Inbox otherwise) or "inbox" (the Inbox only).
   * Absent = "client". An Asks first profile is always "inbox": the field
   * is never stored as "client" for it.
   */
  approvalChannel?: "client" | "inbox";
  origin: "builtin" | "owner" | "migration";
  createdAt: string;
  updatedAt: string;
}

/** Where the owner approves a profile's held calls (Asks first: always the Inbox). */
export function effectiveApprovalChannel(
  p: Pick<BrainProfile, "mode" | "approvalChannel">
): "client" | "inbox" {
  if (p.mode === "assist") return "inbox";
  return p.approvalChannel === "inbox" ? "inbox" : "client";
}

export const DEFAULT_BRAIN_PROFILE_ID = "default";
export const BRAIN_PROFILES_MAX = 20;
export const BRAIN_PROFILE_NAME_MAX = 60;
export const BRAIN_PROFILE_ROLE_MAX = 80;
export const CONTEXT_DOCS_MAX = 5;

export const BRAIN_PROFILE_KEY_PREFIX = "brainprofile:";
const TOMBSTONES_KEY = `${BRAIN_PROFILE_KEY_PREFIX}tombstones`;
/** Ids that would collide with a store key. */
const RESERVED_IDS = new Set(["tombstones", "migration"]);

/** The four starting points (§1.3), as the owner reads them. */
export const MODE_LABELS: Record<AccessLevel, string> = {
  full: "Acts directly",
  assist: "Asks first",
  memory: "Notes only",
  read: "Read only",
};

const EPOCH = "1970-01-01T00:00:00.000Z";

/** Why a profile write is refused. `status` is the HTTP answer of the admin API. */
export class BrainProfileError extends Error {
  constructor(
    message: string,
    readonly code:
      | "invalid_profile"
      | "not_found"
      | "default_profile"
      | "profile_in_use"
      | "too_many_profiles"
      | "admin_token_assist",
    readonly status: 400 | 404 | 409,
    readonly field?: string
  ) {
    super(message);
    this.name = "BrainProfileError";
  }
}

function invalid(message: string, field?: string): BrainProfileError {
  return new BrainProfileError(message, "invalid_profile", 400, field);
}

function store(): KVStore {
  return getKVStore();
}

function keyOf(id: string): string {
  return `${BRAIN_PROFILE_KEY_PREFIX}${id}`;
}

/** `default` as it is while the owner has not edited it. */
export function synthesizedDefaultProfile(): BrainProfile {
  return {
    id: DEFAULT_BRAIN_PROFILE_ID,
    name: DEFAULT_PROFILE_NAME,
    mode: "full",
    rules: {},
    tools: null,
    connectors: null,
    accounts: {},
    skillTags: null,
    contextDocs: [],
    vaultRead: null,
    vaultWrite: null,
    budgets: null,
    approvalTtlSeconds: null,
    origin: "builtin",
    createdAt: EPOCH,
    updatedAt: EPOCH,
  };
}

// ── parsing (fail closed: a malformed profile is unreadable) ──────────

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function isOneLine(v: unknown, max: number): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= max && !/[\r\n]/.test(v);
}

function isRules(v: unknown): v is Record<string, ToolRule> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  return Object.entries(v).every(([k, r]) => k.length > 0 && k.length <= 100 && isToolRule(r));
}

/** "<connectorId>:read" or "<connectorId>:write" (spec §6.2 groups). */
const GROUP_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}:(read|write)$/;
export const GROUP_RULES_MAX = 400;

export function isGroupRuleKey(k: string): boolean {
  return GROUP_KEY_RE.test(k);
}

function isGroupRules(v: unknown): v is Record<string, ToolRule> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const entries = Object.entries(v);
  return (
    entries.length <= GROUP_RULES_MAX &&
    entries.every(([k, r]) => isGroupRuleKey(k) && isToolRule(r))
  );
}

function isAccounts(v: unknown): v is Record<string, string[]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  return Object.values(v).every((a) => isStringArray(a) && a.length <= 50);
}

const nullOr =
  <T>(check: (v: unknown) => v is T) =>
  (v: unknown): v is T | null =>
    v === null || check(v);

/** Parse a stored profile. `null` = malformed (the client is refused, never served `default`). */
export function parseBrainProfile(raw: string | null, id: string): BrainProfile | null {
  if (!raw) return null;
  let p: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    p = v as Record<string, unknown>;
  } catch {
    return null;
  }
  const ok =
    p.id === id &&
    isOneLine(p.name, BRAIN_PROFILE_NAME_MAX) &&
    (p.role === undefined || isOneLine(p.role, BRAIN_PROFILE_ROLE_MAX)) &&
    isAccessLevel(p.mode) &&
    isRules(p.rules) &&
    (p.groupRules === undefined || isGroupRules(p.groupRules)) &&
    nullOr(isToolList)(p.tools) &&
    nullOr(isStringArray)(p.connectors) &&
    isAccounts(p.accounts) &&
    nullOr(isStringArray)(p.skillTags) &&
    isProfileList(p.contextDocs) &&
    nullOr(isVaultFolderList)(p.vaultRead) &&
    nullOr(isVaultFolderList)(p.vaultWrite) &&
    nullOr(isBudgets)(p.budgets) &&
    nullOr(isApprovalTtl)(p.approvalTtlSeconds) &&
    (p.approvalChannel === undefined ||
      p.approvalChannel === "client" ||
      p.approvalChannel === "inbox") &&
    (p.origin === "builtin" || p.origin === "owner" || p.origin === "migration") &&
    typeof p.createdAt === "string" &&
    typeof p.updatedAt === "string";
  if (!ok) return null;
  const out: BrainProfile = {
    id,
    // `default` still carrying its pre-v0.1.36 built-in name reads as the new one.
    name:
      id === DEFAULT_BRAIN_PROFILE_ID ? defaultProfileName(p.name as string) : (p.name as string),
    mode: p.mode as AccessLevel,
    rules: { ...(p.rules as Record<string, ToolRule>) },
    tools: p.tools as string[] | null,
    connectors: p.connectors as string[] | null,
    accounts: p.accounts as Record<string, string[]>,
    skillTags: p.skillTags as string[] | null,
    contextDocs: p.contextDocs as string[],
    vaultRead: p.vaultRead as string[] | null,
    vaultWrite: p.vaultWrite as string[] | null,
    budgets: p.budgets as DeviceBudgets | null,
    approvalTtlSeconds: p.approvalTtlSeconds as number | null,
    origin: p.origin as BrainProfile["origin"],
    createdAt: p.createdAt as string,
    updatedAt: p.updatedAt as string,
  };
  if (typeof p.role === "string") out.role = p.role;
  // An Asks first profile is approved in the Inbox whatever is stored.
  if (p.approvalChannel === "inbox" || (p.approvalChannel === "client" && out.mode !== "assist")) {
    out.approvalChannel = p.approvalChannel;
  }
  if (p.groupRules !== undefined && Object.keys(p.groupRules as object).length > 0) {
    out.groupRules = { ...(p.groupRules as Record<string, ToolRule>) };
  }
  return out;
}

export type BrainProfileState =
  | { kind: "ok"; profile: BrainProfile }
  | { kind: "missing" }
  | { kind: "corrupt" };

/** Read one profile (root namespace). `default` is synthesized when not stored. Throws on a KV error. */
export async function readBrainProfileState(
  id: string,
  kv: KVStore = store()
): Promise<BrainProfileState> {
  if (!isBrainProfileId(id) || RESERVED_IDS.has(id)) return { kind: "missing" };
  const raw = await kv.get(keyOf(id));
  if (raw === null) {
    return id === DEFAULT_BRAIN_PROFILE_ID
      ? { kind: "ok", profile: synthesizedDefaultProfile() }
      : { kind: "missing" };
  }
  const profile = parseBrainProfile(raw, id);
  return profile ? { kind: "ok", profile } : { kind: "corrupt" };
}

export async function getBrainProfile(id: string): Promise<BrainProfile | null> {
  const s = await readBrainProfileState(id);
  return s.kind === "ok" ? s.profile : null;
}

/** Every readable profile, `default` first, then by creation date. */
export async function listBrainProfiles(): Promise<BrainProfile[]> {
  const kv = store();
  const keys = await kvScanAll(kv, `${BRAIN_PROFILE_KEY_PREFIX}*`);
  const out: BrainProfile[] = [];
  let hasDefault = false;
  for (const key of keys) {
    if (!key.startsWith(BRAIN_PROFILE_KEY_PREFIX)) continue;
    const id = key.slice(BRAIN_PROFILE_KEY_PREFIX.length);
    if (!isBrainProfileId(id) || RESERVED_IDS.has(id)) continue;
    const p = parseBrainProfile(await kv.get(key), id);
    if (!p) continue;
    if (id === DEFAULT_BRAIN_PROFILE_ID) hasDefault = true;
    out.push(p);
  }
  if (!hasDefault) out.push(synthesizedDefaultProfile());
  return out.sort((a, b) =>
    a.id === DEFAULT_BRAIN_PROFILE_ID
      ? -1
      : b.id === DEFAULT_BRAIN_PROFILE_ID
        ? 1
        : a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
  );
}

/** How many profiles count against BRAIN_PROFILES_MAX (`default` always counts). */
async function profileCount(): Promise<number> {
  return (await listBrainProfiles()).length;
}

function parseTombstones(raw: string | null): string[] {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return isStringArray(v) ? v : [];
  } catch {
    return [];
  }
}

export async function readTombstones(kv: KVStore = store()): Promise<string[]> {
  try {
    return parseTombstones(await kv.get(TOMBSTONES_KEY));
  } catch {
    return [];
  }
}

/**
 * D-05 (2026-11 audit): the list is rewritten only while it is still the one
 * read (compare-and-set / set-if-absent), so two deletions at the same time
 * both keep their tombstone.
 */
async function addTombstone(id: string): Promise<void> {
  const kv = store();
  for (let attempt = 0; attempt < 5; attempt++) {
    const raw = await kv.get(TOMBSTONES_KEY);
    const list = parseTombstones(raw);
    if (list.includes(id)) return;
    const next = JSON.stringify([...list, id]);
    if (raw === null) {
      if (typeof kv.setIfNotExists === "function") {
        if ((await kv.setIfNotExists(TOMBSTONES_KEY, next)).ok) return;
        continue;
      }
    } else if (typeof kv.compareAndSet === "function") {
      if (await kv.compareAndSet(TOMBSTONES_KEY, raw, next)) return;
      continue;
    }
    await kv.set(TOMBSTONES_KEY, next);
    return;
  }
  throw new Error("Profile tombstones changed while being updated; try again");
}

async function writeProfile(p: BrainProfile): Promise<void> {
  await store().set(keyOf(p.id), JSON.stringify(p));
}

// ── registry (rules validation, mirror) ───────────────────────────────

export interface RegistryTool {
  connectorId: string;
  tool: AccessGatedTool & { name: string; title?: string | undefined; description: string };
}

/** Every tool of every known connector (set up or not). */
export async function registryTools(): Promise<RegistryTool[]> {
  const out: RegistryTool[] = [];
  for (const id of getKnownConnectorIds()) {
    const manifest = await loadConnectorManifest(id).catch(() => null);
    if (!manifest) continue;
    for (const tool of manifest.tools) out.push({ connectorId: id, tool });
  }
  return out;
}

async function approvalModeNow(): Promise<"link" | "confirm"> {
  try {
    const { getApprovalMode } = await import("./approvals");
    return getApprovalMode();
  } catch {
    // silent-swallow-ok: an undetermined mode gets the restrictive answer.
    return "confirm";
  }
}

// ── validation ────────────────────────────────────────────────────────

/** The fields a write may set (spec §6.3: partial, minus id, origin and dates). */
export type BrainProfilePatch = Partial<
  Omit<
    BrainProfile,
    "id" | "origin" | "createdAt" | "updatedAt" | "role" | "groupRules" | "approvalChannel"
  >
> & {
  role?: string | null;
  groupRules?: Record<string, ToolRule> | null;
  /** `null` = back to the default ("client"). */
  approvalChannel?: "client" | "inbox" | null;
};

const PATCH_FIELDS = new Set([
  "name",
  "role",
  "mode",
  "rules",
  "groupRules",
  "tools",
  "connectors",
  "accounts",
  "skillTags",
  "contextDocs",
  "vaultRead",
  "vaultWrite",
  "budgets",
  "approvalTtlSeconds",
  "approvalChannel",
]);
const IGNORED_FIELDS = new Set(["id", "origin", "createdAt", "updatedAt"]);

/** Read a patch from untrusted JSON: unknown fields are refused. */
export function readPatch(body: unknown): BrainProfilePatch {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw invalid("The profile must be a JSON object.");
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (IGNORED_FIELDS.has(k)) continue;
    if (!PATCH_FIELDS.has(k)) throw invalid(`Unknown field "${k}".`, k);
    out[k] = v;
  }
  return out as BrainProfilePatch;
}

function slugOf(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

function normalizeTags(v: unknown): string[] {
  if (!Array.isArray(v)) throw invalid("skillTags must be a list of tags or null.", "skillTags");
  const out: string[] = [];
  for (const t of v) {
    if (typeof t !== "string") throw invalid("skillTags must be strings.", "skillTags");
    const n = slugOf(t).slice(0, 32);
    if (n && !out.includes(n)) out.push(n);
  }
  return out.slice(0, 20);
}

function normalizeToolNames(v: unknown): string[] {
  if (!Array.isArray(v)) throw invalid("tools must be a list of tool names or null.", "tools");
  const out: string[] = [];
  for (const t of v) {
    const n = typeof t === "string" ? t.trim() : "";
    if (!n) throw invalid("Tool names must be non-empty strings.", "tools");
    if (!out.includes(n)) out.push(n);
  }
  if (!isToolList(out)) throw invalid("Too many tools, or a malformed name.", "tools");
  return out;
}

function normalizeConnectors(v: unknown): string[] {
  if (!Array.isArray(v)) throw invalid("connectors must be a list or null.", "connectors");
  const known = new Set(getKnownConnectorIds());
  const out: string[] = [];
  for (const c of v) {
    if (typeof c !== "string" || !known.has(c)) {
      throw invalid(`Unknown connector id: ${JSON.stringify(c)}`, "connectors");
    }
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

function normalizeAccounts(v: unknown): Record<string, string[]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw invalid("accounts must be an object: connector id → account ids.", "accounts");
  }
  const known = new Set(getKnownConnectorIds());
  const out: Record<string, string[]> = {};
  for (const [c, list] of Object.entries(v)) {
    if (!known.has(c)) throw invalid(`Unknown connector id: ${JSON.stringify(c)}`, "accounts");
    if (!Array.isArray(list) || list.length > 50) {
      throw invalid(`accounts.${c} must be a list of at most 50 account ids.`, "accounts");
    }
    const ids: string[] = [];
    for (const a of list) {
      if (typeof a !== "string" || !a.trim() || a.length > 200) {
        throw invalid(`accounts.${c} holds a malformed account id.`, "accounts");
      }
      if (!ids.includes(a.trim())) ids.push(a.trim());
    }
    out[c] = ids;
  }
  return out;
}

/**
 * Group rules from untrusted JSON: "<known connector id>:read|write" →
 * allow / approval / blocked. Not checked against the hard limits here (a
 * group mixes tools): the gate ignores a group rule for each tool it would
 * break a limit for, exactly as it ignores such a tool rule (§1.5).
 */
function normalizeGroupRules(v: unknown): Record<string, ToolRule> {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw invalid(
      'groupRules must be an object: "<connectorId>:read" or "<connectorId>:write" → rule.',
      "groupRules"
    );
  }
  const known = new Set(getKnownConnectorIds());
  const out: Record<string, ToolRule> = {};
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > GROUP_RULES_MAX) throw invalid("Too many group rules.", "groupRules");
  for (const [k, r] of entries) {
    if (!isGroupRuleKey(k) || !known.has(k.slice(0, k.lastIndexOf(":")))) {
      throw invalid(`Unknown group ${JSON.stringify(k)}.`, "groupRules");
    }
    if (!isToolRule(r)) {
      throw invalid(`groupRules.${k} must be one of ${TOOL_RULES.join(", ")}.`, "groupRules");
    }
    out[k] = r;
  }
  return out;
}

async function normalizeZone(v: unknown, field: "vaultRead" | "vaultWrite"): Promise<string[]> {
  if (!Array.isArray(v)) throw invalid(`${field} must be a list of folders or null.`, field);
  const { normalizeZoneFolder } = await import("./vault-zones");
  const out: string[] = [];
  for (const f of v) {
    let n: string;
    try {
      n = normalizeZoneFolder(typeof f === "string" ? f.trim() : "");
    } catch (err) {
      throw invalid(`Invalid folder ${JSON.stringify(f)}: ${(err as Error).message}`, field);
    }
    if (!out.includes(n)) out.push(n);
  }
  if (!isVaultFolderList(out)) throw invalid("Too many or malformed folders.", field);
  return out;
}

async function normalizeContextDocs(v: unknown): Promise<string[]> {
  if (!Array.isArray(v)) throw invalid("contextDocs must be a list of names.", "contextDocs");
  const { DEFAULT_PROFILE, profileExists } = await import("./profiles");
  const out: string[] = [];
  for (const d of v) {
    const n = typeof d === "string" ? d.trim().toLowerCase() : "";
    if (!isProfileList([n]))
      throw invalid(`Invalid document name ${JSON.stringify(d)}.`, "contextDocs");
    if (n !== DEFAULT_PROFILE && !(await profileExists(n))) {
      throw invalid(`No instructions named "${n}".`, "contextDocs");
    }
    if (!out.includes(n)) out.push(n);
  }
  if (out.length > CONTEXT_DOCS_MAX) {
    throw invalid(`At most ${CONTEXT_DOCS_MAX} documents.`, "contextDocs");
  }
  return out;
}

/**
 * PRF-01 / spec §1.5 — each rule: a known value, and allowed by the hard
 * limits for this mode. A rule on a tool the registry does not know can
 * only be "blocked" (always the safe side).
 */
async function validateRules(p: BrainProfile, base: BrainProfile): Promise<void> {
  // A rule already stored is only re-checked when what it depends on
  // changes (mode, write zone): an approval-mode switch must not lock the
  // owner out of editing a profile; such a rule is ignored at read (§1.5).
  const recheckAll =
    p.mode !== base.mode || JSON.stringify(p.vaultWrite) !== JSON.stringify(base.vaultWrite);
  const entries = Object.entries(p.rules).filter(
    ([name, rule]) => recheckAll || base.rules[name] !== rule
  );
  if (entries.length === 0) return;
  if (entries.length > 1000) throw invalid("Too many rules.", "rules");
  const byName = new Map((await registryTools()).map((t) => [t.tool.name, t.tool]));
  const approvalMode = await approvalModeNow();
  const vaultWriteZone = (p.vaultWrite?.length ?? 0) > 0;
  for (const [name, rule] of entries) {
    if (!isToolRule(rule)) throw invalid(`Invalid rule for ${name}.`, "rules");
    const tool = byName.get(name);
    if (!tool) {
      if (rule !== "blocked") throw invalid(`Unknown tool "${name}".`, "rules");
      continue;
    }
    const why = ruleViolation(tool, p.mode, rule, { approvalMode, vaultWriteZone });
    if (why) throw invalid(`${name}: ${why}`, "rules");
  }
}

/** Normalize and validate every field of `patch` onto `base`. */
async function applyPatch(base: BrainProfile, patch: BrainProfilePatch): Promise<BrainProfile> {
  const next: BrainProfile = {
    ...base,
    rules: { ...base.rules },
    ...(base.groupRules ? { groupRules: { ...base.groupRules } } : {}),
    accounts: { ...base.accounts },
  };
  if (patch.name !== undefined) {
    const n = typeof patch.name === "string" ? patch.name.trim() : "";
    if (!isOneLine(n, BRAIN_PROFILE_NAME_MAX)) {
      throw invalid(
        `The name must be 1 to ${BRAIN_PROFILE_NAME_MAX} characters, one line.`,
        "name"
      );
    }
    next.name = n;
  }
  if (patch.role !== undefined) {
    const r = typeof patch.role === "string" ? patch.role.trim() : patch.role;
    if (r === null || r === "") delete next.role;
    else if (!isOneLine(r, BRAIN_PROFILE_ROLE_MAX)) {
      throw invalid(
        `The role must be at most ${BRAIN_PROFILE_ROLE_MAX} characters, one line.`,
        "role"
      );
    } else next.role = r;
  }
  if (patch.mode !== undefined) {
    if (!isAccessLevel(patch.mode)) throw invalid("Unknown mode.", "mode");
    // §6.2: choosing a mode resets the grid to the mode's defaults.
    // The rules too: the mode's own (none, or the preset's for `assist`).
    Object.assign(next, await modeDefaults(patch.mode, next.name, next.vaultWrite));
    next.mode = patch.mode;
    delete next.groupRules;
  }
  if (patch.rules !== undefined) {
    if (!isRules(patch.rules))
      throw invalid(`rules must map tool names to ${TOOL_RULES.join(", ")}.`, "rules");
    next.rules = { ...patch.rules };
  }
  if (patch.groupRules !== undefined) {
    const groups = patch.groupRules === null ? {} : normalizeGroupRules(patch.groupRules);
    if (Object.keys(groups).length > 0) next.groupRules = groups;
    else delete next.groupRules;
  }
  if (patch.tools !== undefined) {
    next.tools = patch.tools === null ? null : normalizeToolNames(patch.tools);
  }
  if (patch.connectors !== undefined) {
    next.connectors = patch.connectors === null ? null : normalizeConnectors(patch.connectors);
  }
  if (patch.accounts !== undefined) next.accounts = normalizeAccounts(patch.accounts);
  if (patch.skillTags !== undefined) {
    next.skillTags = patch.skillTags === null ? null : normalizeTags(patch.skillTags);
  }
  if (patch.contextDocs !== undefined) {
    next.contextDocs = await normalizeContextDocs(patch.contextDocs);
  }
  if (patch.vaultRead !== undefined) {
    next.vaultRead =
      patch.vaultRead === null ? null : await normalizeZone(patch.vaultRead, "vaultRead");
  }
  if (patch.vaultWrite !== undefined) {
    next.vaultWrite =
      patch.vaultWrite === null ? null : await normalizeZone(patch.vaultWrite, "vaultWrite");
  }
  if (patch.budgets !== undefined) {
    if (patch.budgets !== null && !isBudgets(patch.budgets)) {
      throw invalid("Invalid budgets.", "budgets");
    }
    next.budgets = patch.budgets === null ? null : { ...patch.budgets };
  }
  if (patch.approvalTtlSeconds !== undefined) {
    if (patch.approvalTtlSeconds !== null && !isApprovalTtl(patch.approvalTtlSeconds)) {
      throw invalid("The preview lifetime must be 900 to 86400 seconds.", "approvalTtlSeconds");
    }
    next.approvalTtlSeconds = patch.approvalTtlSeconds;
  }
  if (patch.approvalChannel !== undefined) {
    const c = patch.approvalChannel;
    if (c !== null && c !== "client" && c !== "inbox") {
      throw invalid('approvalChannel must be "client" or "inbox".', "approvalChannel");
    }
    if (c === "client" && next.mode === "assist") {
      throw invalid(
        "An Asks first profile is approved in the Inbox only: it is meant for clients nobody watches, which could answer an in-client approval by themselves.",
        "approvalChannel"
      );
    }
    if (c === null) delete next.approvalChannel;
    else next.approvalChannel = c;
  }
  // Switching to Asks first drops an in-client choice (Inbox only).
  if (next.mode === "assist" && next.approvalChannel === "client") delete next.approvalChannel;
  if (next.mode === "assist") {
    try {
      // AGT-08: never a write zone holding Memory/ or the profile note.
      await assertAssistWriteZone(next.vaultWrite);
    } catch (err) {
      throw invalid((err as Error).message, "vaultWrite");
    }
  }
  await validateRules(next, base);
  return next;
}

/**
 * The settings a mode starts from. `assist` gets the chief-of-staff preset
 * (src/core/device-presets.ts) as the mode plus rules: no tool list (a tool
 * added later reaches the profile like any tool of its mode), an "allow"
 * rule for each tool the preset lists that the mode alone would refuse,
 * its budgets, preview lifetime and a work folder `Agents/<slug>/` (the
 * current one is kept). The other modes have none of them.
 */
async function modeDefaults(
  mode: AccessLevel,
  name: string,
  currentZone: string[] | null
): Promise<
  Pick<BrainProfile, "tools" | "rules" | "budgets" | "approvalTtlSeconds" | "vaultWrite">
> {
  if (mode !== "assist")
    return { tools: null, rules: {}, budgets: null, approvalTtlSeconds: null, vaultWrite: null };
  const { CHIEF_OF_STAFF_PRESET, presetProfileSettings, presetVaultZone } =
    await import("./device-presets");
  let zone: string;
  try {
    zone = currentZone?.[0] ?? presetVaultZone(name);
  } catch {
    zone = "Agents/assistant/";
  }
  const settings = await presetProfileSettings(CHIEF_OF_STAFF_PRESET, name, zone);
  return {
    tools: null,
    rules: { ...settings.rules },
    budgets: settings.budgets,
    approvalTtlSeconds: settings.approvalTtlSeconds,
    vaultWrite: currentZone ?? settings.vaultWrite,
  };
}

/**
 * Whether the profile's grid differs from its mode's starting point (the
 * Profiles page's "Custom"): a tool list, a group rule, or rules other than
 * `seedRules`, the ones the mode starts with (modeDefaults; device-presets
 * modeSeedRules).
 */
export function isCustomGrid(
  p: Pick<BrainProfile, "tools" | "rules" | "groupRules">,
  seedRules: Readonly<Record<string, string>> = {}
): boolean {
  if (p.tools !== null) return true;
  if (p.groupRules && Object.keys(p.groupRules).length > 0) return true;
  const names = Object.keys(p.rules);
  const seedNames = Object.keys(seedRules);
  return names.length !== seedNames.length || names.some((n) => seedRules[n] !== p.rules[n]);
}

// ── bound clients ─────────────────────────────────────────────────────

export interface BoundDevice {
  id: string;
  /** Stable id (audit, detected clients); the token id when unset. */
  deviceId: string;
  label: string | null;
  /** OAuth clients: the client's own name. */
  clientName: string | null;
  oauth: boolean;
  suspended: boolean;
}

/**
 * The root client entries bound to a profile (not revoked; suspended and
 * expired included). `profileId` omitted = every bound entry.
 */
export async function listBoundDevices(
  profileId?: string
): Promise<(BoundDevice & { profileId: string })[]> {
  const kv = store();
  const keys = await kvScanAll(kv, "devices:*");
  const out: (BoundDevice & { profileId: string })[] = [];
  for (const key of keys) {
    const m = /^devices:([0-9a-f]{8})$/.exec(key);
    if (!m) continue;
    const state = parseDeviceEntry(await kv.get(key));
    if (state.kind !== "ok") continue;
    const e = state.entry;
    if (typeof e.revokedAt === "string" && e.revokedAt) continue;
    if (typeof e.profileId !== "string") continue;
    if (profileId !== undefined && e.profileId !== profileId) continue;
    out.push({
      id: m[1]!,
      profileId: e.profileId,
      deviceId: e.deviceId ?? m[1]!,
      label: typeof e.label === "string" ? e.label : null,
      clientName: e.oauth?.clientName ?? null,
      oauth: Boolean(e.oauth),
      suspended: e.suspendedAt !== undefined,
    });
  }
  return out;
}

/**
 * AGT-05 — whether binding the key `id` to a profile of this mode must be
 * refused: the mode asks first (Asks first) and the key also opens the
 * dashboard, so the client holding it could approve its own previews.
 * Shared by bindDeviceToProfile, updateBrainProfile and the migration.
 */
export async function adminTokenAssistBlocked(mode: AccessLevel, id: string): Promise<boolean> {
  if (mode !== "assist") return false;
  const { isAdminTokenId } = await import("./admin-token-use");
  return isAdminTokenId(id);
}

/** AGT-05: a key that opens the dashboard never gets an `assist` profile. */
async function assertNoAdminTokenAssist(
  mode: AccessLevel,
  ids: readonly string[],
  message: string = new AdminTokenAssistError().message
): Promise<void> {
  if (mode !== "assist" || ids.length === 0) return;
  for (const id of ids) {
    if (await adminTokenAssistBlocked(mode, id)) {
      throw new BrainProfileError(message, "admin_token_assist", 409);
    }
  }
}

/** The owner's message when a profile used by a dashboard key would ask first. */
function adminKeyProfileMessage(profileName: string): string {
  return (
    `"${profileName}" cannot ask first (Asks first): a client of this profile uses a key that also opens the dashboard ` +
    "(the main key, or a key equal to the admin token), so it could approve its own requests in the Inbox. " +
    'Give that client its own connection first (AI clients → "Give it its own connection"), ' +
    "or set a separate ADMIN_AUTH_TOKEN for the dashboard."
  );
}

// ── mirror (spec §4.5) ────────────────────────────────────────────────

/** The documents served (§1.2 contextDocs) as the legacy `profile` / `profiles` fields. */
export function contextDocsToLegacy(docs: readonly string[]): {
  profile: string | null;
  profiles: string[] | null;
} {
  if (docs.length === 0) return { profile: null, profiles: null };
  if (docs.length === 1)
    return { profile: docs[0] === "default" ? null : docs[0]!, profiles: null };
  return { profile: null, profiles: [...docs] };
}

/**
 * Spec §4.5 — the legacy fields a bound client gets, so an older version
 * reading only them never gives more than the profile. A rule that is not
 * "allow" is folded to the safe side: the tool leaves the `tools` list
 * (computed from the registry when the profile has none: every tool the
 * mode allows without a list, so the list never widens `assist`).
 * Group rules (`groupRules`) are folded the same way, for every tool of
 * the group without a rule of its own.
 * Not representable, hence not mirrored (docs/SECURITY.md, "Profiles",
 * rollback): an "allow" that widens the mode (the older version gives
 * less — the safe side), a "blocked" / "approval" on a tool of a
 * scope-exempt core connector (a legacy tool list never hides those tools,
 * so the older version applies the mode's default to them), and account
 * limits.
 */
export async function mirrorFieldsOf(p: BrainProfile): Promise<DeviceMirrorFields> {
  const withheld = Object.entries(p.rules)
    .filter(([, r]) => r !== "allow")
    .map(([name]) => name);
  const groups = p.groupRules ?? {};
  if (Object.values(groups).some((r) => r !== "allow")) {
    for (const { tool, connectorId } of await registryTools()) {
      if (p.rules[tool.name] !== undefined) continue;
      const g = groups[toolGroupKey(tool, connectorId)];
      if (g !== undefined && g !== "allow") withheld.push(tool.name);
    }
  }
  let tools = p.tools;
  if (withheld.length > 0) {
    const out = new Set(withheld);
    if (tools === null) {
      const approvalMode = await approvalModeNow();
      const ctx = {
        access: p.mode,
        tools: null,
        approvalMode,
        ...((p.vaultWrite?.length ?? 0) > 0 ? { vaultWriteZone: true } : {}),
      };
      tools = (await registryTools())
        .filter(({ tool, connectorId }) => decideToolAccess(tool, ctx, connectorId).allowed)
        .map(({ tool }) => tool.name);
    }
    tools = [...new Set(tools)].filter((t) => !out.has(t)).sort();
  }
  return {
    access: p.mode,
    connectors: p.connectors,
    skillTags: p.skillTags,
    ...contextDocsToLegacy(p.contextDocs),
    tools,
    vaultWrite: p.vaultWrite,
    vaultRead: p.vaultRead,
    budgets: p.budgets,
    approvalTtlSeconds: p.approvalTtlSeconds,
  };
}

async function mirrorBoundDevices(p: BrainProfile): Promise<void> {
  const bound = await listBoundDevices(p.id);
  if (bound.length === 0) return;
  const mirror = await mirrorFieldsOf(p);
  for (const d of bound) await writeDeviceBinding(d.id, p.id, mirror);
}

// ── CRUD ──────────────────────────────────────────────────────────────

export interface CreateBrainProfileInput extends BrainProfilePatch {
  name: string;
  mode: AccessLevel;
}

async function freeIdFor(name: string): Promise<string> {
  const tombstones = new Set(await readTombstones());
  const base = slugOf(name) || "profile";
  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? "" : `-${i}`;
    const id = `${base.slice(0, 40 - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (RESERVED_IDS.has(id) || id === DEFAULT_BRAIN_PROFILE_ID || tombstones.has(id)) continue;
    if ((await store().get(keyOf(id))) === null) return id;
  }
  throw invalid("No free id for this name.");
}

/**
 * PRF-01 — create a profile from a name and a mode (§6.2 "New profile"),
 * with the mode's defaults unless given. At most BRAIN_PROFILES_MAX.
 */
export async function createBrainProfile(input: CreateBrainProfileInput): Promise<BrainProfile> {
  if (!input || typeof input !== "object") throw invalid("Missing profile.");
  if (!isAccessLevel(input.mode)) throw invalid("Choose a mode.", "mode");
  if ((await profileCount()) >= BRAIN_PROFILES_MAX) {
    throw new BrainProfileError(
      `At most ${BRAIN_PROFILES_MAX} profiles.`,
      "too_many_profiles",
      409
    );
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!isOneLine(name, BRAIN_PROFILE_NAME_MAX)) {
    throw invalid(`The name must be 1 to ${BRAIN_PROFILE_NAME_MAX} characters, one line.`, "name");
  }
  const now = new Date().toISOString();
  const base: BrainProfile = {
    ...synthesizedDefaultProfile(),
    id: await freeIdFor(name),
    name,
    mode: input.mode,
    origin: "owner",
    createdAt: now,
    updatedAt: now,
    ...(await modeDefaults(input.mode, name, null)),
  };
  const { name: _n, mode: _m, ...rest } = input;
  // Review (COS-01 parity): an Asks first profile serves About you then the
  // chief-of-staff instructions `cos-rules` (created empty when missing), as
  // the legacy preset did — unless the owner chose its documents.
  if (input.mode === "assist" && rest.contextDocs === undefined) {
    await ensureCosRulesDoc();
    rest.contextDocs = [...ASSIST_CONTEXT_DOCS];
  }
  const profile = await applyPatch(base, rest);
  await writeProfile(profile);
  return profile;
}

/** The documents a new Asks first profile serves (the legacy chief of staff's). */
export const ASSIST_CONTEXT_DOCS: readonly string[] = ["default", "cos-rules"];

/** The chief of staff's instructions document, created empty when missing. */
async function ensureCosRulesDoc(): Promise<void> {
  const { profileExists, saveProfile } = await import("./profiles");
  if (!(await profileExists("cos-rules"))) {
    await saveProfile("cos-rules", "", { by: "Doggybrain" });
  }
}

/**
 * PRF-08 — store a profile built by the migration, exactly as given (its
 * values come from a client entry that was readable, so they are not
 * re-validated: a document deleted since stays listed, as it is today).
 * Returns false when the id is tombstoned or the cap is reached.
 */
export async function storeMigratedProfile(p: BrainProfile): Promise<boolean> {
  if ((await readTombstones()).includes(p.id)) return false;
  if ((await store().get(keyOf(p.id))) !== null) return true;
  if ((await profileCount()) >= BRAIN_PROFILES_MAX) return false;
  if (parseBrainProfile(JSON.stringify(p), p.id) === null) return false;
  await writeProfile(p);
  return true;
}

/** A profile with its dates dropped, for "is it the same profile?". */
function comparable(p: BrainProfile): string {
  const { createdAt: _c, updatedAt: _u, origin: _o, ...rest } = p;
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as object)
              .sort()
              .map((k) => [k, sorted((v as Record<string, unknown>)[k])])
          )
        : v;
  return JSON.stringify(sorted(rest));
}

export type ImportedProfileOutcome =
  | { kind: "added" | "replaced" | "kept" | "unchanged" }
  | { kind: "skipped"; reason: string };

/**
 * "Bring your brain" — bring a profile from a `.dbrain` file into this
 * instance. The ONLY import path that writes `brainprofile:*` (an
 * authorization key): it runs from the owner's browser session, never from
 * a backup or an MCP tool (PRF-07 stays true for `mcp_backup_import`).
 *
 * Safe by construction: no client is bound by an import (AI clients come
 * back as entries to reconnect), so a new profile widens nobody's access.
 * A profile that already exists here is kept unless `overwrite`; then it
 * goes through `updateBrainProfile` — the same validation, AGT-05/08
 * checks and mirror on its bound clients as an edit in the dashboard. A
 * profile deleted here before (tombstone) is never re-created. `default`
 * always goes through `updateBrainProfile`.
 */
export async function importBrainProfile(
  raw: unknown,
  opts: { overwrite: boolean }
): Promise<ImportedProfileOutcome> {
  const id = raw && typeof raw === "object" ? (raw as { id?: unknown }).id : undefined;
  if (typeof id !== "string" || !isBrainProfileId(id) || RESERVED_IDS.has(id)) {
    return { kind: "skipped", reason: "not a profile" };
  }
  const incoming = parseBrainProfile(JSON.stringify(raw), id);
  if (!incoming) return { kind: "skipped", reason: "unreadable in the file" };
  if ((await readTombstones()).includes(id)) {
    return { kind: "skipped", reason: "deleted on this instance before" };
  }
  const stored = await store().get(keyOf(id));
  const current = stored === null ? null : parseBrainProfile(stored, id);
  if (stored !== null && current === null) {
    return { kind: "skipped", reason: "the profile here is unreadable" };
  }
  const existing =
    current ?? (id === DEFAULT_BRAIN_PROFILE_ID ? synthesizedDefaultProfile() : null);
  if (existing && comparable(existing) === comparable(incoming)) return { kind: "unchanged" };
  // `default` untouched here (never stored) counts as missing: the file's wins.
  const isNew = stored === null;
  if (!isNew && !opts.overwrite) return { kind: "kept" };
  try {
    if (existing) {
      const { id: _i, origin: _o, createdAt: _c, updatedAt: _u, ...fields } = incoming;
      await updateBrainProfile(id, {
        ...fields,
        role: incoming.role ?? null,
        groupRules: incoming.groupRules ?? null,
      });
      return { kind: isNew ? "added" : "replaced" };
    }
    if ((await profileCount()) >= BRAIN_PROFILES_MAX) {
      return {
        kind: "skipped",
        reason: `this instance already has ${BRAIN_PROFILES_MAX} profiles`,
      };
    }
    if (incoming.mode === "assist") await assertAssistWriteZone(incoming.vaultWrite);
    const now = new Date().toISOString();
    await writeProfile({ ...incoming, origin: "owner", updatedAt: now });
    return { kind: "added" };
  } catch (err) {
    return { kind: "skipped", reason: toMsg(err) };
  }
}

/**
 * PRF-01 — partial update, validated as a whole (§1.5 limits included),
 * then mirrored on every bound client (§4.5). Sending `mode` resets the
 * rules and the mode's defaults.
 */
export async function updateBrainProfile(
  id: string,
  patch: BrainProfilePatch
): Promise<BrainProfile> {
  const state = await readBrainProfileState(id);
  if (state.kind !== "ok") {
    throw new BrainProfileError(
      state.kind === "corrupt" ? `Profile "${id}" is unreadable.` : `No profile "${id}".`,
      "not_found",
      404
    );
  }
  const next = await applyPatch(state.profile, readPatch(patch));
  if (next.mode === "assist") {
    // AGT-05: no key that opens the dashboard may end up on an Asks first
    // profile — the clients bound to it, and for `default` the main key
    // the migration is still to bind to it (rule 1).
    const ids = (await listBoundDevices(id)).map((d) => d.id);
    if (id === DEFAULT_BRAIN_PROFILE_ID) {
      const { mainKeyPendingForDefault } = await import("./brain-profiles-migration");
      const pending = await mainKeyPendingForDefault(store());
      if (pending !== null && !ids.includes(pending)) ids.push(pending);
    }
    await assertNoAdminTokenAssist("assist", ids, adminKeyProfileMessage(next.name));
  }
  next.updatedAt = new Date().toISOString();
  await writeProfile(next);
  await mirrorBoundDevices(next);
  return next;
}

/** PRF-09 — the profile a patch would give, validated, nothing written (the diff). */
export async function previewBrainProfileUpdate(
  id: string,
  patch: BrainProfilePatch
): Promise<{ before: BrainProfile; after: BrainProfile }> {
  const state = await readBrainProfileState(id);
  if (state.kind !== "ok") throw new BrainProfileError(`No profile "${id}".`, "not_found", 404);
  return { before: state.profile, after: await applyPatch(state.profile, readPatch(patch)) };
}

/** PRF-01 / §4.3 — delete a profile no client uses. `default` never. The id is never reused. */
export async function deleteBrainProfile(id: string): Promise<void> {
  if (id === DEFAULT_BRAIN_PROFILE_ID) {
    throw new BrainProfileError("The default profile cannot be deleted.", "default_profile", 409);
  }
  const state = await readBrainProfileState(id);
  if (state.kind === "missing")
    throw new BrainProfileError(`No profile "${id}".`, "not_found", 404);
  if ((await listBoundDevices(id)).length > 0) {
    throw new BrainProfileError(
      "This profile is used by AI clients: move them to another profile first.",
      "profile_in_use",
      409
    );
  }
  await addTombstone(id);
  await store().delete(keyOf(id));
}

/**
 * PRF-02 — bind a client to a profile and mirror its settings (§4.5).
 * Used by setDeviceProfileId and the OAuth consent. `null` unbinds.
 */
export async function bindDeviceToProfile(
  deviceId: string,
  profileId: string | null
): Promise<void> {
  if (profileId === null) {
    await writeDeviceBinding(deviceId, null, null);
    return;
  }
  const profile = await getBrainProfile(profileId);
  if (!profile) throw new BrainProfileError(`No profile "${profileId}".`, "not_found", 404);
  await assertNoAdminTokenAssist(profile.mode, [deviceId]);
  await writeDeviceBinding(deviceId, profile.id, await mirrorFieldsOf(profile));
}

/** PRF-08 — the deterministic id of a migrated profile. */
export function migratedProfileId(fingerprint: string): string {
  return `m-${createHash("sha256").update(fingerprint).digest("hex").slice(0, 8)}`;
}
