/**
 * v0.20 — Per-token connector scoping.
 *
 * A token may carry an optional connector allowlist on its device KV entry
 * (`devices:<tokenId>.connectors`, see src/core/devices.ts). This module
 * resolves that allowlist into a filter applied when building `tools/list`
 * and again at tool invocation.
 *
 * Semantics (opt-in, fail-open):
 *   - No caller token (loopback / dev without MCP_AUTH_TOKEN) → no filter.
 *   - No allowlist stored (absent field / missing / corrupt entry) → no filter.
 *   - Allowlist present → strict: only those connectors, PLUS the
 *     scope-exempt core connectors (`skills`). An empty allowlist therefore
 *     resolves to "skills only".
 *   - SEC-03 (2026-11 audit): `admin` is core (always loaded, hidden from the
 *     Connectors tab) but NOT scope-exempt — it exposes logs and cache
 *     controls, so a scoped token only gets it when listed explicitly.
 *
 * `null` from resolveTokenConnectorScope means "no filter" (full access) —
 * distinct from an empty Set, which means "block everything except core".
 */

import { AsyncLocalStorage } from "node:async_hooks";
import {
  accessLevelOf,
  deviceAccessFromState,
  deviceRefusalMessage,
  deviceRefusalOf,
  mostRestrictiveAccess,
  readDeviceState,
  type AccessLevel,
  type DeviceEntryState,
  type DeviceRefusal,
} from "./devices";
import { getKVStore, getTenantKVStore } from "./kv-store";
import type { DeviceBudgets } from "./devices";
import type { CallerClient } from "./client-seen";
import { intersectZones } from "./vault-zones";
import { toMsg } from "./error-utils";
import { getCurrentTenantId } from "./request-context";
import { CORE_CONNECTOR_IDS } from "./registry";
import { contextDocsToLegacy, readBrainProfileState, type BrainProfile } from "./brain-profiles";

/**
 * SEC-03: core connectors that are NOT implicitly granted to a scoped token.
 */
const SCOPE_RESTRICTED_CORE_IDS: ReadonlySet<string> = new Set(["admin"]);

/** Core connectors every scoped token always receives (today: `skills`). */
export function getScopeExemptConnectorIds(): string[] {
  return CORE_CONNECTOR_IDS.filter((id) => !SCOPE_RESTRICTED_CORE_IDS.has(id));
}

/**
 * Tri-state access decision for a caller token (SEC-04 / SEC-06).
 * - `full`: no restriction.
 * - `scoped`: only `connectors` (allowlist ∪ scope-exempt core).
 * - `revoked`: refuse the request. `reason` says why: the token was
 *   rotated/revoked, its device is suspended or expired (AGT-06a), or it is
 *   a managed token without a readable entry (AGT-04).
 */
export type TokenAccess =
  | { kind: "full" }
  | { kind: "scoped"; connectors: Set<string> }
  | { kind: "revoked"; reason?: DeviceRefusal };

function intersect(a: string[], b: string[]): string[] {
  const set = new Set(b);
  return a.filter((x) => set.has(x));
}

export interface TokenResolveOptions {
  /**
   * Whether the token is a managed one (AGT-04). Only the raw token tells:
   * the MCP auth step reads its prefix and publishes the answer on the
   * pipeline context (`ctx.tokenManaged`); routes pass it on. Absent = a
   * legacy token.
   */
  managed?: boolean | undefined;
}

/** One device entry of the caller token, as the resolution reads it. */
interface TokenState {
  state: DeviceEntryState;
  managed: boolean;
  /** PRF-03: the entry's profile is missing or malformed (401, never `default`). */
  profileRefusal?: true;
  /** PRF-03: the profile the entry is bound to (its settings are in `state`). */
  profile?: BrainProfile;
}

/**
 * PRF-03 (spec §3) — `resolveCallerSettings`, the single place a client
 * bound to a profile gets the PROFILE's settings: the entry keeps its
 * identity and life cycle (label, OAuth marker, managed, deviceId,
 * suspension, expiry, revocation) and takes access, tools, connectors,
 * skill tags, documents, zones, budgets and preview lifetime from the
 * profile. Every resolver below reads entries through it, so the existing
 * code applies the profile exactly as it applied the device fields. An
 * entry without `profileId` is returned unchanged.
 */
async function resolveCallerSettings(item: TokenState): Promise<TokenState> {
  const { state } = item;
  if (state.kind !== "ok" || typeof state.entry.profileId !== "string") return item;
  const read = await readBrainProfileState(state.entry.profileId, getKVStore());
  if (read.kind !== "ok") return { ...item, profileRefusal: true };
  return {
    ...item,
    state: { kind: "ok", entry: entryFromProfile(state.entry, read.profile) },
    profile: read.profile,
  };
}

/** The device entry a profile stands for: identity from the entry, settings from the profile. */
function entryFromProfile(
  e: Extract<DeviceEntryState, { kind: "ok" }>["entry"],
  p: BrainProfile
): Extract<DeviceEntryState, { kind: "ok" }>["entry"] {
  const out: Extract<DeviceEntryState, { kind: "ok" }>["entry"] = {};
  for (const k of IDENTITY_FIELDS) {
    if (e[k] !== undefined) (out as Record<string, unknown>)[k] = e[k];
  }
  out.access = p.mode;
  const docs = contextDocsToLegacy(p.contextDocs);
  if (docs.profile !== null) out.profile = docs.profile;
  if (docs.profiles !== null) out.profiles = docs.profiles;
  if (p.connectors !== null) out.connectors = p.connectors;
  if (p.skillTags !== null) out.skillTags = p.skillTags;
  if (p.tools !== null) out.tools = p.tools;
  if (p.vaultRead !== null) out.vaultRead = p.vaultRead;
  if (p.vaultWrite !== null) out.vaultWrite = p.vaultWrite;
  if (p.budgets !== null) out.budgets = p.budgets;
  if (p.approvalTtlSeconds !== null) out.approvalTtlSeconds = p.approvalTtlSeconds;
  return out;
}

/** What a bound client keeps from its own entry (§0.2: identity and life cycle). */
const IDENTITY_FIELDS = [
  "label",
  "createdAt",
  "oauth",
  "managed",
  "deviceId",
  "suspendedAt",
  "expiresAt",
  "revokedAt",
  "profileId",
] as const;

/**
 * The caller token's device entries: the ROOT namespace, plus the tenant
 * namespace when the request carries a tenant header (SEC-04). A managed
 * token's entry lives at the root, so only the root one is mandatory.
 * PRF-03: each entry goes through resolveCallerSettings.
 */
async function readTokenStates(
  callerTokenId: string,
  opts: TokenResolveOptions
): Promise<TokenState[]> {
  const tenantId = getCurrentTenantId();
  const managed = opts.managed === true;
  const reads = [readDeviceState(callerTokenId, getKVStore())];
  if (tenantId) reads.push(readDeviceState(callerTokenId, getTenantKVStore(tenantId)));
  const [root, tenant] = await Promise.all(reads);
  const out: TokenState[] = [{ state: root as DeviceEntryState, managed }];
  if (tenant) out.push({ state: tenant, managed: false });
  return Promise.all(out.map(resolveCallerSettings));
}

/** The refusal of one entry: its own state first, then a missing profile. */
function refusalOf({ state, managed, profileRefusal }: TokenState): DeviceRefusal | null {
  return deviceRefusalOf(state, { managed }) ?? (profileRefusal ? "missing_profile" : null);
}

/** The first refusal among a token's entries, or `null`. */
function refusalAmong(states: TokenState[]): DeviceRefusal | null {
  for (const s of states) {
    const refusal = refusalOf(s);
    if (refusal) return refusal;
  }
  return null;
}

/**
 * Resolve the access level for a caller token.
 *
 * SEC-04 (2026-11 audit): a global `MCP_AUTH_TOKEN` is accepted for any
 * tenant-header value (root-operator design). Its device entry lives in
 * the ROOT namespace, so reading only the tenant namespace let a scoped
 * token drop its scope by sending an arbitrary tenant header. We now read
 * both the root and the current tenant namespace and keep the most
 * restrictive answer:
 *   revoked anywhere → revoked; otherwise the intersection of every
 *   allowlist present; no allowlist anywhere → full access.
 * A missing entry stays "no restriction" (documented contract; the KV-only
 * bootstrap token never has an entry) — except for a managed token, which
 * is refused without one (AGT-04). A corrupt entry is fail-closed.
 * AGT-06a: a suspended or expired device is refused like a revoked one.
 */
export async function resolveTokenAccess(
  callerTokenId: string | null | undefined,
  opts: TokenResolveOptions = {}
): Promise<TokenAccess> {
  if (!callerTokenId) return { kind: "full" };
  const states = await readTokenStates(callerTokenId, opts);
  const refusal = refusalAmong(states);
  if (refusal) return { kind: "revoked", reason: refusal };
  let allow: string[] | null = null;
  for (const { state } of states) {
    const r = deviceAccessFromState(state);
    if (r === null || r === "revoked") continue;
    allow = allow === null ? r : intersect(allow, r);
  }
  if (allow === null) return { kind: "full" };
  return { kind: "scoped", connectors: new Set([...allow, ...getScopeExemptConnectorIds()]) };
}

/**
 * AGT-04 / AGT-06a — whether a token that just authenticated may be served
 * at all. Run by the MCP auth step, so EVERY route that accepts an MCP token
 * refuses:
 *   - a revoked, suspended or expired device, and a managed token without a
 *     readable entry (401);
 *   - an `assist` or managed token that comes with a tenant header (403):
 *     budgets, audit, suspension and proposals live in the root namespace,
 *     so switching the header must never reset or sidestep them.
 * Legacy tokens are unchanged: no entry = served, tenant header accepted.
 */
export type TokenStanding = { ok: true } | { ok: false; status: 401 | 403; message: string };

export async function resolveTokenStanding(
  callerTokenId: string | null | undefined,
  opts: TokenResolveOptions = {}
): Promise<TokenStanding> {
  if (!callerTokenId) return { ok: true };
  const states = await readTokenStates(callerTokenId, opts);
  const refusal = refusalAmong(states);
  if (refusal) return { ok: false, status: 401, message: deviceRefusalMessage(refusal) };
  if (getCurrentTenantId() !== null) {
    // PRF-03: a client bound to a profile is root-only too (§3).
    const rootOnly = states.some(
      ({ state, managed, profile }) =>
        managed ||
        profile !== undefined ||
        (state.kind === "ok" &&
          (state.entry.managed === true || accessLevelOf(state.entry) === "assist"))
    );
    if (rootOnly) {
      return {
        ok: false,
        status: 403,
        message:
          "Forbidden: this device key cannot be used with a tenant header. Remove the x-kebab-tenant header.",
      };
    }
  }
  return { ok: true };
}

/**
 * Resolve the connector scope for a caller token.
 *
 * @returns a Set of allowed connector ids (allowlist ∪ scope-exempt core),
 *   or `null` when no filter applies (full access). A revoked token
 *   resolves to an empty Set (nothing allowed) — callers that can refuse
 *   the whole request should prefer `resolveTokenAccess`.
 */
export async function resolveTokenConnectorScope(
  callerTokenId: string | null | undefined
): Promise<Set<string> | null> {
  const access = await resolveTokenAccess(callerTokenId);
  if (access.kind === "full") return null;
  if (access.kind === "revoked") return new Set();
  return access.connectors;
}

// ── Ambient tool-invocation scope (SEC-05) ────────────────────────────
//
// The MCP transport wraps every tool handler in `runWithToolAccess` so code
// that invokes OTHER tools on the caller's behalf (Custom Tools runner)
// can enforce the same connector scope + per-tool toggles as the
// transport itself.

export interface ToolAccessContext {
  /** `null` = full access. */
  connectorScope: Set<string> | null;
}

const toolAccessStorage = new AsyncLocalStorage<ToolAccessContext>();

export function runWithToolAccess<T>(ctx: ToolAccessContext, fn: () => T): T {
  return toolAccessStorage.run(ctx, fn);
}

/** The ambient tool-access context, or `undefined` outside an MCP tool call. */
export function getToolAccessContext(): ToolAccessContext | undefined {
  return toolAccessStorage.getStore();
}

/**
 * Whether a connector is allowed under a resolved scope. A `null` scope
 * (no filter) allows everything.
 */
export function isConnectorAllowed(scope: Set<string> | null, connectorId: string): boolean {
  if (scope === null) return true;
  return scope.has(connectorId);
}

// ── Skills v2: per-token skill tag scope ───────────────────────────────

/**
 * Resolve the caller token's skill tag scope. `null` = every skill (no
 * token id, no device entry, or no `skillTags` on it). Never throws.
 */
export async function resolveTokenSkillScope(
  callerTokenId: string | null | undefined
): Promise<string[] | null> {
  if (!callerTokenId) return null;
  try {
    // SEC-04 (2026-11 audit): like the connector scope, read the root AND
    // the tenant namespace and keep the most restrictive answer, so an
    // arbitrary tenant header cannot shed a tag scope either.
    let tags: string[] | null = null;
    for (const item of await readTokenStates(callerTokenId, {})) {
      const { state } = item;
      if (state.kind === "absent") continue;
      // Corrupt or refused entries fail closed (no skill).
      const r =
        state.kind === "corrupt" || refusalOf({ ...item, managed: false }) !== null
          ? []
          : (state.entry.skillTags ?? null);
      if (r === null) continue;
      tags = tags === null ? r : intersect(tags, r);
    }
    return tags;
  } catch {
    // Fail CLOSED: a KV error must not turn a tag-limited token into a
    // full-library token. An empty scope shows no skill for this request.
    return [];
  }
}

const skillScopeStore = new AsyncLocalStorage<{ tags: string[] | null }>();

/** Run `fn` with a skill tag scope ambient for the whole MCP request. */
export function runWithSkillScope<T>(tags: string[] | null, fn: () => T): T {
  return skillScopeStore.run({ tags }, fn);
}

/** Current request's skill tag scope (`null` = all skills / no request scope). */
export function getCurrentSkillScope(): string[] | null {
  return skillScopeStore.getStore()?.tags ?? null;
}

/** A skill is visible when no scope applies, or it shares at least one tag with it. */
export function isSkillVisible(skillTags: readonly string[], scope: string[] | null): boolean {
  if (scope === null) return true;
  return skillTags.some((t) => scope.includes(t));
}

// ── Kebab House phase 0: caller metadata (profile, label) ─────────────

export interface CallerMeta {
  /** 8-hex token id of the caller, `null` for loopback / no auth. */
  tokenId: string | null;
  /** Device label (for usage counters). `null` when the token has no entry. */
  label: string | null;
  /** Profile bound to the token. `null` = default profile. */
  profile: string | null;
  /**
   * PRP-06: profiles served in order (device `profiles`, max 5). `null` /
   * absent = `profile` applies.
   */
  profiles?: string[] | null;
  /**
   * Audit 2026-11: the device's access level ("read" | "memory" | "assist" |
   * "full"). Static tokens are "full" unless the owner lowered them; OAuth
   * clients get what the owner chose on the consent page.
   */
  access: AccessLevel;
  /**
   * Kebab House phase 1 (TRU-05), kept for existing callers: true only when
   * `access` is "full".
   */
  writeAllowed: boolean;
  /**
   * AGT-04: the device's tool list (root ∩ tenant). `null` / absent = no
   * list. Read by the access gate (src/core/tool-gate-context.ts).
   */
  tools?: ReadonlySet<string> | null;
  /** AGT-04: connectors whose tools a tool list never hides. */
  toolListExempt?: ReadonlySet<string>;
  /** AGT-04: stable device id (audit, budgets); the token id when unset. */
  deviceId?: string | null;
  /** AGT-04: the caller is a managed token. */
  managed?: boolean;
  /**
   * AGT-08: vault write / read folders (root ∩ tenant). `null` / absent = no
   * restriction (an `assist` device then writes nothing). Enforced by the
   * scoped vault backend (src/connectors/vault/lib/scoped.ts).
   */
  vaultWrite?: readonly string[] | null;
  vaultRead?: readonly string[] | null;
  /** AGT-08 / AGT-14: the device's daily ceilings (lowest of root and tenant). */
  budgets?: DeviceBudgets | null;
  /** AGT-02: lifetime of this device's approval previews (shortest of root and tenant). */
  approvalTtlSeconds?: number;
  /**
   * AI clients (2026-11): what the request says about the calling client
   * (clientInfo, User-Agent), set by the transport. Read by the audit.
   */
  client?: CallerClient | null;
  /**
   * Profiles v3 (docs/specs/profiles-cdc.md): the profile the client uses.
   * `null` / absent = legacy device settings (no profile).
   */
  profileId?: string | null;
  /** Profiles v3: the profile's per-tool rules (src/core/tool-rules.ts). */
  rules?: Readonly<Record<string, "allow" | "approval" | "blocked">> | null;
  /**
   * Profiles v3: the profile's rules per group ("<connectorId>:read" /
   * "<connectorId>:write"), for tools without a rule of their own.
   */
  groupRules?: Readonly<Record<string, "allow" | "approval" | "blocked">> | null;
  /** Profiles v3: allowed accounts per connector id. Absent connector = all accounts. */
  accounts?: Readonly<Record<string, readonly string[]>> | null;
  /** PRF-03: the profile's name and role (the role line of §3). */
  profileName?: string | null;
  profileRole?: string | null;
  /**
   * In-client approval (profiles-cdc §2.4): where the profile's held calls
   * are approved. Absent = "client" (src/core/in-client-approval.ts
   * `approvalChannelOf`; an Asks first caller is always "inbox").
   */
  approvalChannel?: "client" | "inbox";
}

function mergeBudgets(a: DeviceBudgets | null, b: DeviceBudgets): DeviceBudgets {
  if (a === null) return { ...b };
  const out: DeviceBudgets = { ...a };
  for (const [k, v] of Object.entries(b) as [keyof DeviceBudgets, number][]) {
    const cur = out[k];
    out[k] = cur === undefined ? v : Math.min(cur, v);
  }
  return out;
}

/**
 * Raised by resolveCallerMeta when the caller's entry or its profile cannot
 * be read (a KV error). The transport and the projections answer 503, like
 * the auth step (src/core/pipeline/auth-step.ts) for an unreadable entry.
 */
export class CallerMetaUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`Service unavailable: this token's settings could not be read (${toMsg(cause)})`);
    this.name = "CallerMetaUnavailableError";
  }
}

/** The 503 a route answers for a CallerMetaUnavailableError. */
export function callerMetaUnavailableResponse(): Response {
  return new Response("Service unavailable: this token's settings could not be read", {
    status: 503,
  });
}

/**
 * Resolve the caller's device label, bound profile, access level and tool
 * list once per request. For label and profile the tenant namespace wins
 * over the root one (a tenant may bind its own profile); the access level
 * and the tool list keep the most restrictive answer.
 *
 * Fails CLOSED: when the entry or its profile cannot be read (a KV error),
 * it throws CallerMetaUnavailableError and the request is refused (503).
 * There is no safe partial answer: a meta without the profile's rules,
 * folders, tool list or account limits would serve more than the profile.
 */
export async function resolveCallerMeta(
  callerTokenId: string | null | undefined,
  opts: TokenResolveOptions = {}
): Promise<CallerMeta> {
  if (!callerTokenId) {
    return {
      tokenId: null,
      label: null,
      profile: null,
      access: "full",
      writeAllowed: true,
      tools: null,
      deviceId: null,
      managed: false,
    };
  }
  let states: TokenState[];
  try {
    states = await readTokenStates(callerTokenId, opts);
  } catch (err) {
    throw new CallerMetaUnavailableError(err);
  }
  return metaFromStates(callerTokenId, states);
}

/**
 * PRF-09 — the metadata a client of this profile gets, without a client
 * (permission grid, diff, migration test). Same code as resolveCallerMeta.
 */
export function callerMetaForProfile(p: BrainProfile): CallerMeta {
  return metaFromStates(null, [
    { state: { kind: "ok", entry: entryFromProfile({}, p) }, managed: false, profile: p },
  ]);
}

/** The caller metadata of a token's entries (most restrictive answer). */
function metaFromStates(callerTokenId: string | null, states: TokenState[]): CallerMeta {
  let label: string | null = null;
  let profile: string | null = null;
  let profiles: string[] | null = null;
  let tools: string[] | null = null;
  let deviceId: string | null = null;
  let managed = false;
  let vaultWrite: string[] | null = null;
  let vaultRead: string[] | null = null;
  let budgets: DeviceBudgets | null = null;
  let approvalTtlSeconds: number | null = null;
  const levels: AccessLevel[] = [];
  let bound: BrainProfile | null = null;
  for (const item of states) {
    const { state, managed: managedToken } = item;
    if (managedToken) managed = true;
    // No entry → "full" (static token never labelled, KV-only bootstrap
    // token); corrupt, revoked, suspended, expired, or a managed token
    // without an entry → "read" (fail closed). PRF-03: so is a missing
    // profile.
    if (refusalOf(item) !== null || state.kind === "corrupt") {
      levels.push("read");
      continue;
    }
    if (state.kind === "absent") {
      levels.push("full");
      continue;
    }
    const e = state.entry;
    if (item.profile) bound = bound ?? item.profile;
    levels.push(accessLevelOf(e));
    if (typeof e.label === "string" && e.label) label = e.label;
    if (typeof e.profile === "string" && e.profile) profile = e.profile;
    if (Array.isArray(e.profiles)) profiles = e.profiles;
    if (e.managed === true) managed = true;
    if (e.deviceId) deviceId = deviceId ?? e.deviceId;
    if (e.tools !== undefined) tools = tools === null ? e.tools : intersect(tools, e.tools);
    if (e.vaultWrite !== undefined) {
      vaultWrite = vaultWrite === null ? e.vaultWrite : intersectZones(vaultWrite, e.vaultWrite);
    }
    if (e.vaultRead !== undefined) {
      vaultRead = vaultRead === null ? e.vaultRead : intersectZones(vaultRead, e.vaultRead);
    }
    if (e.budgets !== undefined) budgets = mergeBudgets(budgets, e.budgets);
    if (typeof e.approvalTtlSeconds === "number") {
      approvalTtlSeconds =
        approvalTtlSeconds === null
          ? e.approvalTtlSeconds
          : Math.min(approvalTtlSeconds, e.approvalTtlSeconds);
    }
  }
  // Most restrictive answer wins (a tenant header can't grant writes).
  const access = mostRestrictiveAccess(levels);
  return {
    tokenId: callerTokenId,
    label,
    profile,
    profiles,
    access,
    writeAllowed: access === "full",
    tools: tools === null ? null : new Set(tools),
    // Only resolved when a list exists: it is never read otherwise.
    ...(tools === null ? {} : { toolListExempt: new Set(getScopeExemptConnectorIds()) }),
    deviceId: deviceId ?? callerTokenId,
    managed,
    // AGT-08: only set when a zone exists, so callers without zones keep
    // the exact metadata they had.
    ...(vaultWrite === null ? {} : { vaultWrite }),
    ...(vaultRead === null ? {} : { vaultRead }),
    ...(budgets === null ? {} : { budgets }),
    ...(approvalTtlSeconds === null ? {} : { approvalTtlSeconds }),
    // PRF-03: only for a client bound to a profile, so other callers keep
    // the exact metadata they had.
    ...(bound === null
      ? {}
      : {
          profileId: bound.id,
          rules: bound.rules,
          ...(bound.groupRules ? { groupRules: bound.groupRules } : {}),
          accounts: bound.accounts,
          profileName: bound.name,
          profileRole: bound.role ?? null,
          ...(bound.approvalChannel ? { approvalChannel: bound.approvalChannel } : {}),
        }),
  };
}

const callerMetaStore = new AsyncLocalStorage<CallerMeta>();

/** Run `fn` with the caller's metadata ambient for the whole MCP request. */
export function runWithCallerMeta<T>(meta: CallerMeta, fn: () => T): T {
  return callerMetaStore.run(meta, fn);
}

/** The current MCP caller's metadata, or `null` outside an MCP request. */
export function getCallerMeta(): CallerMeta | null {
  return callerMetaStore.getStore() ?? null;
}
