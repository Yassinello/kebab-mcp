/**
 * Phase 52 / DEV-03 — /api/admin/devices admin route.
 *
 * GET    → list devices (root-scope only); each device carries its
 *          optional connector allowlist (`connectors: string[] | null`) and,
 *          for an `assist` device, `activity: { lastCallAt, budget: [{ kind,
 *          used, limit }] }` (AGT-11; `null` at the other levels), and
 *          `lastActivityAt` — the latest audit event or detected call, else
 *          lastSeenAt (U9).
 *          AI clients (2026-11): each row also carries `clients` (the AI
 *          clients detected on that key: name, firstSeen, lastSeen, calls,
 *          kind) and `main: true` for the key the instance was set up with
 *          (the first MCP_AUTH_TOKEN entry, or the KV bootstrap token — then
 *          the row is added here, with `source: "bootstrap"`). Top-level
 *          `main` repeats that row with `unattended`: a client on it that
 *          looks like an assistant running without its owner, or null.
 * POST   → { action: "rotate" | "rename" | "set-connectors" | "set-skill-tags" | "set-profile"
 *            | "set-access" | "set-write-allowed" | "set-tools" | "suspend" | "resume"
 *            | "set-expiry" | "set-vault-zones" | "invite" | "preset-settings"
 *            | "create-preset" | "create-key", ... }
 *          create-key: { label, profileId? } — a device key for a client that
 *            needs a key (Claude Code, Cursor, scripts) → { token, tokenId,
 *            profileId } (AI clients, 2026-11). The token is shown once.
 *            Without `profileId`: full access, no profile. With it (PRF-11):
 *            the key is created at the profile's mode, then bound to it
 *            (bindDeviceToProfile: AGT-05 check and mirror); a failed bind
 *            revokes the key. Browser session only, like set-profile-id.
 *          rotate: also rotates the bootstrap main key (no MCP_AUTH_TOKEN).
 *          set-access: { tokenId, access: "read" | "memory" | "assist" | "full" }
 *            (audit 2026-11). `assist` is refused for a key that also opens
 *            the dashboard (AGT-05).
 *          preset-settings: { label, workFolder? } — the settings a "Chief
 *            of staff" device would get, nothing created (COS-01), and
 *            `existingFolder`: a top-level vault folder named like it, or null.
 *          create-preset: { label, tools?, workFolder?, profileId? } — create
 *            it (managed, `assist`, Agents/<name>/ or `workFolder`, profiles
 *            default + cos-rules) → { token, tokenId, deviceId, profileId }
 *            (COS-01). `workFolder` follows the zone rules: never Memory/ or
 *            the profile note. With `profileId` (PRF-11), `tools` and
 *            `workFolder` are ignored: the client is created at the
 *            profile's mode and bound to it, the profile carrying the rest;
 *            browser session only, a failed bind revokes it.
 *          set-connectors: { tokenId, connectors: string[] | null } — pin or
 *          clear a token's per-connector scope (v0.20). null = full access.
 *          set-tools: { tokenId, tools: string[] | null } — per-token tool list (AGT-04).
 *          set-profiles: { tokenId, profiles: string[] | null } — profiles
 *            served by my_context, in order, max 5 (PRP-06).
 *          suspend / resume: { tokenId } — refuse the device everywhere, then
 *            restore it with identical settings (AGT-06a).
 *          set-expiry: { tokenId, expiresAt: ISO date | null } (AGT-06a).
 *          set-vault-zones: { tokenId, vaultWrite?: string[] | null,
 *            vaultRead?: string[] | null } — vault folders (AGT-08). An
 *            `assist` device can never get Memory/ or the profile note.
 *          invite: { label, access?, profileId? } — the invite carries the
 *            level of the device it will create (default "memory"). With
 *            `profileId` (PRF-11, must exist), `access` is ignored: the
 *            profile's mode is used and the claim binds the device to the
 *            profile. Browser session only when `profileId` is given.
 *          set-profile-id: { id (or tokenId), profileId: string | null } —
 *            bind a client to a profile, its settings mirrored on the entry
 *            (PRF-02, spec §4.5). Browser session only (PRF-07: 403 with a
 *            key in a header). `null` unbinds ("Custom settings").
 *          On a client bound to a profile, the setting actions (set-access,
 *          set-write-allowed, set-tools, set-vault-zones, set-profile,
 *          set-profiles, set-skill-tags, set-connectors) answer 409
 *          { error: "uses_profile", profileId, message } (PRF-09).
 *          GET runs the profiles migration first (PRF-08); each row carries
 *          `profileId` (null = custom settings).
 * DELETE → ?tokenId=XXXXXXXX revoke a device
 *
 * All three verbs compose the standard admin pipeline:
 *   composeRequestPipeline([rehydrateStep, authStep("admin"), rateLimitStep({...})])
 *
 * Root-scope gate: scoped admins (non-null tenantId) see 403 root_only
 * on every action — per-tenant device management is out of scope for
 * Phase 52 (multi-tenant admin granularity is a Phase 53+ topic).
 *
 * Rate-limit scope: "admin-devices", limit=10/min keyed by token.
 * Mutating admin actions are tighter than the default 60 rpm because a
 * compromised admin token should not be able to mass-rotate the whole
 * device list in a single burst.
 *
 * Invite semantics: POST { action: "invite" } delegates to
 * `src/core/device-invite.ts::mintDeviceInvite`. The nonce is
 * NOT marked consumed here — consumption happens on the claim side
 * (`/api/welcome/device-claim`) so an invite URL can expire unused
 * without polluting the consumed-nonce namespace.
 */

import { NextResponse } from "next/server";
import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  browserSessionStep,
  rateLimitStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import {
  ASSIST_CONTEXT_DOCS,
  BrainProfileError,
  bindDeviceToProfile,
  getBrainProfile,
  type BrainProfile,
} from "@/core/brain-profiles";
import { runBrainProfilesMigration } from "@/core/brain-profiles-migration";
import { getCurrentTenantId } from "@/core/request-context";
import {
  listDevices,
  setDeviceLabel,
  deleteDevice,
  rotateDeviceToken,
  migrateEnvManagedKeys,
  setDeviceConnectors,
  setDeviceSkillTags,
  setDeviceProfile,
  setDeviceProfiles,
  isOAuthDevice,
  isKvManagedDevice,
  revokeKvManagedDevice,
  revokeOAuthDevice,
  setDeviceWriteAllowed,
  setDeviceAccessLevel,
  setDeviceTools,
  setDeviceVaultZones,
  assertAssistWriteZone,
  ReservedVaultZoneError,
  suspendDevice,
  resumeDevice,
  setDeviceExpiry,
  isAccessLevel,
  isSelectableAccessLevel,
  AdminTokenAssistError,
  createManagedDevice,
  getMainKey,
  mainKeyRow,
  rotateBootstrapMainKey,
  getDeviceProfileId,
  setDeviceProfileId,
  type DeviceRow,
} from "@/core/devices";
import { readSeenClients, unattendedSignal, type SeenClient } from "@/core/client-seen";
import { CHIEF_OF_STAFF_PRESET, presetDeviceSettings } from "@/core/device-presets";
import { BUDGET_KINDS, budgetLimitFor, readBudgetUsage } from "@/core/budgets";
import { lastAuditEventAt, lastToolCallAt } from "@/core/audit";
import { profileExists, saveProfile } from "@/core/profiles";
import { mintDeviceInvite } from "@/core/device-invite";
import { SigningSecretUnavailableError } from "@/core/signing-secret";
import { parseTokens, tokenId } from "@/core/auth";
import { getConfig } from "@/core/config-facade";
import { toMsg } from "@/core/error-utils";
import { withTimeout } from "@/core/timeout";
import { normalizeZoneFolder } from "@/core/vault-zones";
import { getVaultBackend } from "@/connectors/vault/lib/select";

/**
 * A device id is known when it is a static token in MCP_AUTH_TOKEN, the
 * bootstrap main key, a managed key held in KV or an active OAuth client.
 */
async function isKnownDevice(id: string): Promise<boolean> {
  const tokens = parseTokens(getConfig("MCP_AUTH_TOKEN"));
  if (tokens.some((t) => tokenId(t) === id)) return true;
  if ((await getMainKey())?.tokenId === id) return true;
  if (await isKvManagedDevice(id)) return true;
  return isOAuthDevice(id);
}

function rootOnlyGuard(): Response | null {
  if (getCurrentTenantId() !== null) {
    return NextResponse.json({ error: "root_only" }, { status: 403 });
  }
  return null;
}

// ── GET ────────────────────────────────────────────────────────────────

/**
 * AGT-11: what an Asks first client did today — its last call (from the
 * audit) and its budget usage against its ceilings. Other levels have no
 * budget and no audit: `activity` is `null`.
 */
async function activityOf(row: DeviceRow): Promise<DeviceActivity | null> {
  if (row.access !== "assist") return null;
  const deviceId = row.deviceId ?? row.tokenId;
  const [lastCallAt, used] = await Promise.all([
    lastToolCallAt(deviceId).catch(() => null),
    readBudgetUsage(deviceId),
  ]);
  const budget = BUDGET_KINDS.map((kind) => ({
    kind,
    used: used[kind],
    limit: budgetLimitFor("assist", row.budgets, kind),
  }));
  return { lastCallAt, budget };
}

interface DeviceActivity {
  lastCallAt: string | null;
  budget: { kind: string; used: number | null; limit: number | null }[];
}

/** What the dashboard shows of a detected client (epoch ms → ISO). */
function clientView(c: SeenClient) {
  return {
    name: c.name,
    kind: c.kind,
    calls: c.calls,
    firstSeen: new Date(c.firstSeen).toISOString(),
    lastSeen: new Date(c.lastSeen).toISOString(),
  };
}

function latest(...dates: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const d of dates) {
    if (!d || !Number.isFinite(Date.parse(d))) continue;
    if (best === null || Date.parse(d) > Date.parse(best)) best = d;
  }
  return best;
}

async function getHandler(_ctx: PipelineContext): Promise<Response> {
  const guard = rootOnlyGuard();
  if (guard) return guard;
  // A-01: managed keys still listed in MCP_AUTH_TOKEN get their KV entry.
  await migrateEnvManagedKeys().catch((err: unknown) =>
    console.warn(`[Doggybrain] env managed-key migration skipped: ${toMsg(err)}`)
  );
  // PRF-08: clients are moved to profiles before they are listed.
  await runBrainProfilesMigration();
  const listed = await listDevices();
  const main = await getMainKey();
  const mainRow = main ? await mainKeyRow(main, listed) : null;
  // The bootstrap main key has no row in listDevices: it is added first.
  const rows: (DeviceRow & { source?: "env" | "bootstrap" })[] =
    mainRow && !listed.some((r) => r.tokenId === mainRow.tokenId)
      ? [mainRow, ...listed]
      : listed.map((r) => (mainRow && r.tokenId === mainRow.tokenId ? mainRow : r));
  let unattended: ReturnType<typeof unattendedSignal> = null;
  const devices = await Promise.all(
    rows.map(async (r) => {
      const id = r.deviceId ?? r.tokenId;
      const [activity, lastAudit, seen] = await Promise.all([
        activityOf(r),
        lastAuditEventAt(id).catch(() => null),
        readSeenClients(id).catch(() => [] as SeenClient[]),
      ]);
      const isMain = mainRow !== null && r.tokenId === mainRow.tokenId;
      if (isMain) unattended = unattendedSignal(seen);
      const lastClient = seen[0] ? new Date(seen[0].lastSeen).toISOString() : null;
      // U9 (UX audit 2026-11): ONE "last activity" for the row and the
      // detail — the latest audit event or detected call, else the
      // rate-limit based lastSeenAt.
      return {
        ...r,
        activity,
        lastActivityAt: latest(lastAudit, lastClient) ?? r.lastSeenAt,
        clients: seen.map(clientView),
        ...(isMain ? { main: true } : {}),
      };
    })
  );
  const mainOut = devices.find((d) => "main" in d && d.main === true) ?? null;
  return NextResponse.json({
    devices,
    main: mainOut ? { ...mainOut, unattended } : null,
  });
}

// ── POST (action dispatch) ────────────────────────────────────────────

interface PostBody {
  action?: string;
  tokenId?: string;
  /** set-profile-id: the client id (same as tokenId). */
  id?: string;
  profileId?: unknown;
  label?: string;
  connectors?: string[] | null;
  skillTags?: string[] | null;
  profile?: string | null;
  profiles?: unknown;
  writeAllowed?: boolean;
  access?: string;
  tools?: string[] | null;
  expiresAt?: string | null;
  vaultWrite?: string[] | null;
  vaultRead?: string[] | null;
  workFolder?: unknown;
}

async function handleSetAccess(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  if (!isAccessLevel(body.access)) {
    return NextResponse.json({ error: "invalid_access" }, { status: 400 });
  }
  // AGT-01: a level a human may not pick (none since lot A3 turned `assist` on).
  if (!isSelectableAccessLevel(body.access)) {
    return NextResponse.json(
      {
        error: "assist_not_available",
        message: "The Asks first mode cannot be selected yet.",
      },
      { status: 400 }
    );
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    await setDeviceAccessLevel(targetId, body.access);
    return NextResponse.json({ ok: true });
  } catch (err) {
    // AGT-05: a key that also opens the dashboard can never be `assist`.
    if (err instanceof AdminTokenAssistError) {
      return NextResponse.json(
        { error: "admin_token_assist", message: err.message },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "set_access_failed", message: toMsg(err) }, { status: 500 });
  }
}

/** AGT-04: pin (array) or clear (null) a device's tool list. */
async function handleSetTools(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  const tools = body.tools;
  if (tools !== null && !Array.isArray(tools)) {
    return NextResponse.json({ error: "invalid_tools" }, { status: 400 });
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    await setDeviceTools(targetId, tools);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = toMsg(err);
    if (msg.toLowerCase().includes("invalid tools")) {
      return NextResponse.json({ error: "invalid_tools", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "set_tools_failed", message: msg }, { status: 500 });
  }
}

/** AGT-08: set or clear a device's vault write / read folders. */
async function handleSetVaultZones(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  const valid = (v: unknown) => v === undefined || v === null || Array.isArray(v);
  if (!valid(body.vaultWrite) || !valid(body.vaultRead)) {
    return NextResponse.json({ error: "invalid_vault_zones" }, { status: 400 });
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    await setDeviceVaultZones(targetId, {
      ...(body.vaultWrite !== undefined ? { vaultWrite: body.vaultWrite } : {}),
      ...(body.vaultRead !== undefined ? { vaultRead: body.vaultRead } : {}),
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ReservedVaultZoneError) {
      return NextResponse.json(
        { error: "reserved_vault_zone", message: err.message },
        { status: 409 }
      );
    }
    const msg = toMsg(err);
    if (msg.startsWith("Invalid vault")) {
      return NextResponse.json({ error: "invalid_vault_zones", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "set_vault_zones_failed", message: msg }, { status: 500 });
  }
}

/** AGT-06a: suspend or resume a device; no other setting is touched. */
async function handleSuspension(body: PostBody, suspend: boolean): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    if (suspend) await suspendDevice(targetId);
    else await resumeDevice(targetId);
    return NextResponse.json({ ok: true, suspended: suspend });
  } catch (err) {
    return NextResponse.json(
      { error: suspend ? "suspend_failed" : "resume_failed", message: toMsg(err) },
      { status: 500 }
    );
  }
}

/** AGT-06a: set (ISO date) or clear (null) the end of validity of a device. */
async function handleSetExpiry(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  const expiresAt = body.expiresAt;
  if (expiresAt !== null && typeof expiresAt !== "string") {
    return NextResponse.json({ error: "invalid_expiry" }, { status: 400 });
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    await setDeviceExpiry(targetId, expiresAt);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = toMsg(err);
    if (msg.toLowerCase().includes("invalid expiry")) {
      return NextResponse.json({ error: "invalid_expiry", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "set_expiry_failed", message: msg }, { status: 500 });
  }
}

async function handleSetWriteAllowed(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  if (typeof body.writeAllowed !== "boolean") {
    return NextResponse.json({ error: "invalid_writeAllowed" }, { status: 400 });
  }
  if (!(await isOAuthDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  await setDeviceWriteAllowed(targetId, body.writeAllowed);
  return NextResponse.json({ ok: true });
}

async function handleSetProfile(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  const profile = body.profile;
  if (profile !== null && profile !== undefined && typeof profile !== "string") {
    return NextResponse.json({ error: "invalid_profile" }, { status: 400 });
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    await setDeviceProfile(targetId, profile ?? null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = toMsg(err);
    if (msg.toLowerCase().includes("profile")) {
      return NextResponse.json({ error: "invalid_profile", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "set_profile_failed", message: msg }, { status: 500 });
  }
}

/** PRP-06: the ordered list of profiles served by my_context (max 5). */
async function handleSetProfiles(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  const profiles = body.profiles;
  if (profiles !== null && !Array.isArray(profiles)) {
    return NextResponse.json({ error: "invalid_profiles" }, { status: 400 });
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    await setDeviceProfiles(targetId, profiles as string[] | null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = toMsg(err);
    if (msg.toLowerCase().includes("profile")) {
      return NextResponse.json({ error: "invalid_profiles", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "set_profiles_failed", message: msg }, { status: 500 });
  }
}

async function handleSetSkillTags(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  // Skills v2 §6: array of tags (only skills sharing a tag are visible to
  // the token), or null to clear the scope (every skill).
  const tags = body.skillTags;
  if (tags !== null && !Array.isArray(tags)) {
    return NextResponse.json({ error: "invalid_skill_tags" }, { status: 400 });
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    await setDeviceSkillTags(targetId, tags ?? null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: "invalid_skill_tags", message: toMsg(err) }, { status: 400 });
  }
}

async function handleRotate(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  // Pre-validate presence so we return a clean 404 rather than the
  // bubbled-up "not_found: tokenId …" from rotateDeviceToken.
  const tokens = parseTokens(getConfig("MCP_AUTH_TOKEN"));
  const present =
    tokens.some((t) => tokenId(t) === targetId) || (await isKvManagedDevice(targetId));
  const main = present ? null : await getMainKey();
  const bootstrap = main?.source === "bootstrap" && main.tokenId === targetId;
  if (!present && !bootstrap) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    const { newToken, newTokenId } = bootstrap
      ? await rotateBootstrapMainKey()
      : await rotateDeviceToken(targetId);
    return NextResponse.json({ newToken, newTokenId });
  } catch (err) {
    const msg = toMsg(err);
    if (msg.toLowerCase().includes("not_found")) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    if (msg.startsWith("main_key_env:")) {
      return NextResponse.json(
        { error: "main_key_env", message: msg.slice("main_key_env:".length).trim() },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "rotate_failed", message: msg }, { status: 500 });
  }
}

async function handleRename(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  const label = body.label;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  if (typeof label !== "string" || label.trim().length === 0) {
    return NextResponse.json({ error: "invalid_label" }, { status: 400 });
  }
  try {
    await setDeviceLabel(targetId, label);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = toMsg(err);
    if (msg.toLowerCase().includes("label")) {
      return NextResponse.json({ error: "invalid_label", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "rename_failed", message: msg }, { status: 500 });
  }
}

async function handleSetConnectors(body: PostBody): Promise<Response> {
  const targetId = body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  // `connectors` must be an array of connector ids, or null to clear the
  // scope (full access). Anything else is a bad request.
  const connectors = body.connectors;
  if (connectors !== null && !Array.isArray(connectors)) {
    return NextResponse.json({ error: "invalid_connectors" }, { status: 400 });
  }
  // Pre-validate presence so we return a clean 404 rather than silently
  // pinning a scope to an id that is neither a static token nor an OAuth client.
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  try {
    await setDeviceConnectors(targetId, connectors);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = toMsg(err);
    if (msg.toLowerCase().includes("unknown connector")) {
      return NextResponse.json({ error: "unknown_connector", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "set_connectors_failed", message: msg }, { status: 500 });
  }
}

async function handleInvite(body: PostBody): Promise<Response> {
  const label = body.label;
  if (typeof label !== "string" || label.trim().length === 0 || label.length > 40) {
    return NextResponse.json({ error: "invalid_label" }, { status: 400 });
  }
  // PRF-11: an invite for a profile — the device is bound to it on claim,
  // and `access` is ignored: the profile's mode is used.
  const profile = await requestedProfile(body);
  if (profile instanceof Response) return profile;
  // AGT-04: the device an invite creates gets an explicit level, carried by
  // the invite itself. Default "memory" (read + profile and notes).
  const access = profile ? profile.mode : body.access === undefined ? "memory" : body.access;
  if (!isSelectableAccessLevel(access)) {
    return NextResponse.json({ error: "invalid_access" }, { status: 400 });
  }
  try {
    const { url, nonce, expiresAt } = await mintDeviceInvite({
      tenantId: getCurrentTenantId(),
      label: label.trim(),
      access,
      ...(profile ? { profileId: profile.id } : {}),
    });
    return NextResponse.json({
      url,
      nonce,
      expiresAt,
      access,
      profileId: profile ? profile.id : null,
    });
  } catch (err) {
    if (err instanceof SigningSecretUnavailableError) {
      return NextResponse.json(
        {
          error: "signing_secret_unavailable",
          message: err.message,
          hint: "Set UPSTASH_REDIS_REST_URL (Upstash). See docs/SECURITY-ADVISORIES.md#sec-05.",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "invite_failed", message: toMsg(err) }, { status: 500 });
  }
}

/**
 * PRF-11 — the profile a new key is created for (`profileId` of create-key
 * and create-preset): `null` when absent, a 400 when not a known profile.
 */
async function requestedProfile(body: PostBody): Promise<BrainProfile | null | Response> {
  if (body.profileId === undefined || body.profileId === null) return null;
  const profile =
    typeof body.profileId === "string"
      ? await getBrainProfile(body.profileId).catch(() => null)
      : null;
  return (
    profile ??
    NextResponse.json({ error: "invalid_profile", message: "Choose a profile." }, { status: 400 })
  );
}

/** True when a create action names a profile: the write then needs the browser session. */
function namesProfile(body: PostBody): boolean {
  return body.profileId !== undefined && body.profileId !== null;
}

/**
 * PRF-11 — bind a device just created to its profile (bindDeviceToProfile:
 * AGT-05 check, then the mirror of §4.5). On failure the device is revoked,
 * so no unbound key is left behind, and the refusal is returned.
 */
async function bindNewDevice(
  created: { token: string; tokenId: string },
  profile: BrainProfile
): Promise<Response | null> {
  try {
    await bindDeviceToProfile(created.tokenId, profile.id);
    return null;
  } catch (err) {
    await deleteDevice(created.tokenId, created.token).catch(() => undefined);
    if (err instanceof BrainProfileError) {
      return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    }
    if (err instanceof AdminTokenAssistError) {
      return NextResponse.json(
        { error: "admin_token_assist", message: err.message },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "bind_failed", message: toMsg(err) }, { status: 500 });
  }
}

/** COS-01: the profiles a chief of staff serves, in order (an Asks first profile's too). */
const COS_PROFILES = [...ASSIST_CONTEXT_DOCS];

function presetName(body: PostBody): string | null {
  const label = typeof body.label === "string" ? body.label.trim() : "";
  return label.length > 0 && label.length <= 40 && !/[\r\n]/.test(label) ? label : null;
}

/** How long the preset flow waits for the vault listing before going on without it. */
const WORK_FOLDER_LOOKUP_MS = 3000;

/**
 * The preset's settings for this request. `workFolder` (optional) replaces
 * the zone Agents/<name>/; it is normalised and, before anything is created,
 * refused when it holds Memory/ or the profile note (rule 7).
 */
async function presetSettingsFor(name: string, workFolder: string | undefined) {
  const settings = await presetDeviceSettings(CHIEF_OF_STAFF_PRESET, name, workFolder);
  if (workFolder !== undefined) await assertAssistWriteZone(settings.vaultWrite);
  return settings;
}

/** The response for a refused `workFolder`, or null for any other error. */
function workFolderRefusal(err: unknown): Response | null {
  if (err instanceof ReservedVaultZoneError) {
    return NextResponse.json(
      { error: "reserved_vault_zone", message: err.message },
      { status: 409 }
    );
  }
  const msg = toMsg(err);
  return msg.startsWith("Invalid work folder")
    ? NextResponse.json({ error: "invalid_work_folder", message: msg }, { status: 400 })
    : null;
}

/**
 * A top-level vault folder named like the assistant, whatever the case
 * ("Captain/" for "captain"): an assistant that already keeps its notes
 * there should keep writing there. Null when there is none, when it is a
 * reserved folder, or when the vault cannot be listed — the flow goes on
 * with Agents/<name>/. Unscoped backend: this is the owner's dashboard.
 */
async function existingWorkFolder(name: string): Promise<string | null> {
  const wanted = name.normalize("NFC").toLowerCase();
  try {
    const entries = await withTimeout(
      getVaultBackend().list(),
      WORK_FOLDER_LOOKUP_MS,
      "Vault listing"
    );
    const hit = entries.find(
      (e) => e.type === "dir" && e.name.normalize("NFC").toLowerCase() === wanted
    );
    if (!hit) return null;
    const folder = normalizeZoneFolder(hit.name);
    await assertAssistWriteZone([folder]);
    return folder;
  } catch {
    // silent-swallow-ok: the lookup only prefills a field the owner can edit.
    return null;
  }
}

/**
 * COS-01 — the settings a "Chief of staff" device would get (nothing is
 * created): level, materialized tool list, zone, budgets, preview lifetime,
 * profiles. The Devices tab shows them so the owner can edit the tool list
 * and the work folder (`existingFolder`: what to suggest instead of the zone).
 */
async function handlePresetSettings(body: PostBody): Promise<Response> {
  const name = presetName(body);
  if (!name) return NextResponse.json({ error: "invalid_label" }, { status: 400 });
  const workFolder = body.workFolder;
  if (workFolder !== undefined && typeof workFolder !== "string") {
    return NextResponse.json({ error: "invalid_work_folder" }, { status: 400 });
  }
  try {
    const settings = await presetSettingsFor(name, workFolder);
    return NextResponse.json({
      preset: CHIEF_OF_STAFF_PRESET.id,
      settings: { ...settings, profiles: COS_PROFILES },
      existingFolder: await existingWorkFolder(name),
    });
  } catch (err) {
    return (
      workFolderRefusal(err) ??
      NextResponse.json({ error: "invalid_label", message: toMsg(err) }, { status: 400 })
    );
  }
}

/**
 * COS-01 — create a managed `assist` device from the chief-of-staff preset
 * (CHIEF_OF_STAFF_PRESET): its rules materialized into a tool list (the
 * owner may have edited it: `tools`), the zone Agents/<name>/ (or the
 * `workFolder` the owner chose), the preset's budgets and preview lifetime,
 * the profiles `default` + `cos-rules` (`cos-rules` created empty when
 * missing). The key lives in KV only and never opens the dashboard, so
 * AGT-05 does not refuse it.
 */
async function handleCreatePreset(body: PostBody): Promise<Response> {
  const name = presetName(body);
  if (!name) return NextResponse.json({ error: "invalid_label" }, { status: 400 });
  const profile = await requestedProfile(body);
  if (profile instanceof Response) return profile;
  if (profile) return createForProfile(name, profile, true);
  if (body.tools !== undefined && !Array.isArray(body.tools)) {
    return NextResponse.json({ error: "invalid_tools" }, { status: 400 });
  }
  const workFolder = body.workFolder;
  if (workFolder !== undefined && typeof workFolder !== "string") {
    return NextResponse.json({ error: "invalid_work_folder" }, { status: 400 });
  }
  try {
    const settings = await presetSettingsFor(name, workFolder);
    if (!(await profileExists("cos-rules"))) {
      await saveProfile("cos-rules", "", { by: "Doggybrain" });
    }
    const created = await createManagedDevice({
      ...settings,
      ...(Array.isArray(body.tools) ? { tools: body.tools } : {}),
      profiles: COS_PROFILES,
    });
    return NextResponse.json({
      token: created.token,
      tokenId: created.tokenId,
      deviceId: created.deviceId,
      profileId: null,
    });
  } catch (err) {
    const refusal = workFolderRefusal(err);
    if (refusal) return refusal;
    const msg = toMsg(err);
    if (/^Invalid/.test(msg)) {
      return NextResponse.json({ error: "invalid_preset", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "create_preset_failed", message: msg }, { status: 500 });
  }
}

/**
 * PRF-11 — create-key / create-preset with a profile: a managed device with
 * only what createManagedDevice needs (label, the profile's mode), then
 * bound to the profile, which mirrors the rest of its settings. The new key
 * lives in KV only and never opens the dashboard, so an Asks first profile
 * accepts it (AGT-05 only refuses a key that opens the dashboard).
 */
async function createForProfile(
  name: string,
  profile: BrainProfile,
  preset: boolean
): Promise<Response> {
  let created: { token: string; tokenId: string; deviceId: string };
  try {
    created = await createManagedDevice({ label: name, access: profile.mode });
  } catch (err) {
    const msg = toMsg(err);
    if (/^Invalid/.test(msg)) {
      return NextResponse.json({ error: "invalid_label", message: msg }, { status: 400 });
    }
    return NextResponse.json(
      { error: preset ? "create_preset_failed" : "create_key_failed", message: msg },
      { status: 500 }
    );
  }
  const refusal = await bindNewDevice(created, profile);
  if (refusal) return refusal;
  return NextResponse.json({
    token: created.token,
    tokenId: created.tokenId,
    ...(preset ? { deviceId: created.deviceId } : {}),
    profileId: profile.id,
  });
}

/**
 * AI clients (2026-11) — a key for a client that cannot sign in with the
 * Doggybrain URL (Claude Code, Cursor, scripts): full access, or bound to the
 * profile named by `profileId` (PRF-11). Managed: its entry is written
 * before the token works.
 */
async function handleCreateKey(body: PostBody): Promise<Response> {
  const name = presetName(body);
  if (!name) return NextResponse.json({ error: "invalid_label" }, { status: 400 });
  const profile = await requestedProfile(body);
  if (profile instanceof Response) return profile;
  if (profile) return createForProfile(name, profile, false);
  try {
    const created = await createManagedDevice({ label: name, access: "full" });
    return NextResponse.json({ token: created.token, tokenId: created.tokenId, profileId: null });
  } catch (err) {
    const msg = toMsg(err);
    if (/^Invalid/.test(msg)) {
      return NextResponse.json({ error: "invalid_label", message: msg }, { status: 400 });
    }
    return NextResponse.json({ error: "create_key_failed", message: msg }, { status: 500 });
  }
}

/** PRF-09: the actions that set what a client may do — on the profile once it has one. */
const PROFILE_SETTING_ACTIONS = new Set([
  "set-access",
  "set-write-allowed",
  "set-tools",
  "set-vault-zones",
  "set-profile",
  "set-profiles",
  "set-skill-tags",
  "set-connectors",
  "set-budgets",
  "set-approval-ttl",
]);

/** PRF-09: 409 when a setting action targets a client bound to a profile. */
async function usesProfileRefusal(body: PostBody): Promise<Response | null> {
  if (!body.action || !PROFILE_SETTING_ACTIONS.has(body.action)) return null;
  if (typeof body.tokenId !== "string" || !body.tokenId) return null;
  const profileId = await getDeviceProfileId(body.tokenId);
  if (profileId === null) return null;
  const name = (await getBrainProfile(profileId).catch(() => null))?.name ?? profileId;
  return NextResponse.json(
    {
      error: "uses_profile",
      profileId,
      message: `This client uses the profile "${name}": change the profile.`,
    },
    { status: 409 }
  );
}

/** PRF-02 / PRF-07: bind a client to a profile (browser session only). */
async function handleSetProfileId(body: PostBody): Promise<Response> {
  const targetId = typeof body.id === "string" && body.id ? body.id : body.tokenId;
  if (!targetId || typeof targetId !== "string") {
    return NextResponse.json(
      { error: "missing_id", message: "Say which client to move." },
      { status: 400 }
    );
  }
  const profileId = body.profileId;
  if (profileId !== null && typeof profileId !== "string") {
    return NextResponse.json(
      { error: "invalid_profile", message: "Choose a profile." },
      { status: 400 }
    );
  }
  if (!(await isKnownDevice(targetId))) {
    return NextResponse.json(
      { error: "not_found", message: "No such AI client." },
      { status: 404 }
    );
  }
  await runBrainProfilesMigration();
  try {
    await setDeviceProfileId(targetId, profileId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof BrainProfileError) {
      return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    }
    if (err instanceof AdminTokenAssistError) {
      return NextResponse.json(
        { error: "admin_token_assist", message: err.message },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: "set_profile_id_failed", message: toMsg(err) },
      { status: 500 }
    );
  }
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  const guard = rootOnlyGuard();
  if (guard) return guard;

  let body: PostBody;
  try {
    body = (await ctx.request.json()) as PostBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  const usesProfile = await usesProfileRefusal(body);
  if (usesProfile) return usesProfile;
  switch (body.action) {
    case "set-profile-id":
      // PRF-07 (spec §4.1): only the owner, in the browser — never a key.
      return browserSessionStep(ctx, () => handleSetProfileId(body));
    case "rotate":
      return handleRotate(body);
    case "rename":
      return handleRename(body);
    case "set-connectors":
      return handleSetConnectors(body);
    case "set-skill-tags":
      return handleSetSkillTags(body);
    case "set-profile":
      return handleSetProfile(body);
    case "set-profiles":
      return handleSetProfiles(body);
    case "set-write-allowed":
      return handleSetWriteAllowed(body);
    case "set-access":
      return handleSetAccess(body);
    case "set-tools":
      return handleSetTools(body);
    case "suspend":
      return handleSuspension(body, true);
    case "resume":
      return handleSuspension(body, false);
    case "set-expiry":
      return handleSetExpiry(body);
    case "set-vault-zones":
      return handleSetVaultZones(body);
    case "invite":
      return namesProfile(body)
        ? browserSessionStep(ctx, () => handleInvite(body))
        : handleInvite(body);
    case "preset-settings":
      return handlePresetSettings(body);
    case "create-preset":
      // PRF-07 (spec §4.1): binding a client to a profile is a browser-session write.
      return namesProfile(body)
        ? browserSessionStep(ctx, () => handleCreatePreset(body))
        : handleCreatePreset(body);
    case "create-key":
      return namesProfile(body)
        ? browserSessionStep(ctx, () => handleCreateKey(body))
        : handleCreateKey(body);
    default:
      return NextResponse.json({ error: "unknown_action" }, { status: 400 });
  }
}

// ── DELETE ────────────────────────────────────────────────────────────

async function deleteHandler(ctx: PipelineContext): Promise<Response> {
  const guard = rootOnlyGuard();
  if (guard) return guard;

  const url = new URL(ctx.request.url);
  const targetId = url.searchParams.get("tokenId")?.trim();
  if (!targetId) {
    return NextResponse.json({ error: "missing_tokenId" }, { status: 400 });
  }
  const tokens = parseTokens(getConfig("MCP_AUTH_TOKEN"));
  const match = tokens.find((t) => tokenId(t) === targetId);
  if (!match) {
    // Kebab House phase 1: OAuth clients have no env token — revoke the device.
    if (await isOAuthDevice(targetId)) {
      await revokeOAuthDevice(targetId);
      return NextResponse.json({ revoked: true, oauth: true });
    }
    // A managed key held in KV: its entry becomes a tombstone.
    const revoked = await revokeKvManagedDevice(targetId);
    if (revoked) return NextResponse.json({ revoked: true, envDeleted: false, ...revoked });
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const result = await deleteDevice(targetId, match);
  return NextResponse.json({ revoked: true, ...result });
}

// ── pipeline wiring ────────────────────────────────────────────────────

const pipelineSteps = [
  rehydrateStep,
  authStep("admin"),
  rateLimitStep({ scope: "admin-devices", keyFrom: "token", limit: 10 }),
  // The work-folder lookup lists the vault in use (GitHub saved in Connectors, Memory → Storage).
  hydrateCredentialsStep,
];

export const GET = composeRequestPipeline(pipelineSteps, getHandler);
export const POST = composeRequestPipeline(pipelineSteps, postHandler);
export const DELETE = composeRequestPipeline(pipelineSteps, deleteHandler);
