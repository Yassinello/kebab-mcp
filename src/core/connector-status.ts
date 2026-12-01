/**
 * UX audit 2026-11 (U22, U24) — one status per connector, and what an
 * Asks first client can do with it.
 *
 * Pure module (no KV, no config, no Node import): the server routes compute
 * it and the dashboard (Connectors, Health, the chief-of-staff flow) reads
 * the same codes. User-facing words live in app/components/glossary.ts.
 */
import {
  assistClassOf,
  PROPOSAL_BACKED_TOOLS,
  VAULT_ZONED_WRITE_TOOLS,
  type AccessGatedTool,
} from "./tool-access";

// ── U22: health ─────────────────────────────────────────────────────────

/** Why a connector check failed, in words the owner can act on. */
export type HealthReason =
  | "token_rejected"
  | "not_configured"
  /** S1: a saved secret cannot be decrypted (master key missing or changed). */
  | "reconnect_needed"
  | "unreachable"
  | "timeout"
  | "rate_limited"
  | "check_failed";

/** Classify a diagnose() / test message. Never returns the message itself. */
export function classifyHealthMessage(message: string | null | undefined): HealthReason {
  const m = (message ?? "").toLowerCase();
  if (/missing env|not configured|no credentials|missing credential|not set/.test(m)) {
    return "not_configured";
  }
  if (
    /\b40[13]\b|unauthori[sz]ed|forbidden|invalid[_ ]?(token|grant|auth|api key|credentials)|bad credentials|token\b[^.]{0,20}\b(invalid|rejected|expired|revoked)|expired token|authentication failed|invalid_client/.test(
      m
    )
  ) {
    return "token_rejected";
  }
  if (/timed out|timeout|etimedout/.test(m)) return "timeout";
  if (/\b429\b|rate.?limit|too many requests|quota/.test(m)) return "rate_limited";
  if (/enotfound|econnrefused|econnreset|fetch failed|network|unreachable|dns|socket/.test(m)) {
    return "unreachable";
  }
  return "check_failed";
}

/** The one status shown for a connector everywhere. */
export type ConnectorHealthState = "ok" | "degraded" | "setup" | "off";

export interface ConnectorHealth {
  state: ConnectorHealthState;
  /** Set when `degraded` (and `setup`: not_configured). */
  reason?: HealthReason;
  /** Epoch ms of the check behind the state, when there was one. */
  checkedAt?: number;
}

export interface HealthCheck {
  ok: boolean;
  reason?: HealthReason | undefined;
  /** Raw message, classified when `reason` is absent. */
  message?: string | undefined;
  at: number;
}

/**
 * The status of one connector from its registry state and its latest checks
 * (deep health sample, "Test connection" result): the most recent check wins.
 */
export function connectorHealth(input: {
  enabled: boolean;
  /** Registry reason when disabled ("missing env: …", "disabled by user"…). */
  reason?: string | undefined;
  checks?: readonly (HealthCheck | null | undefined)[] | undefined;
}): ConnectorHealth {
  if (!input.enabled) {
    const reason = input.reason ?? "";
    if (reason.startsWith("missing env")) {
      return {
        state: "setup",
        reason: reason.includes("reconnect needed") ? "reconnect_needed" : "not_configured",
      };
    }
    return { state: "off" };
  }
  let latest: HealthCheck | null = null;
  for (const c of input.checks ?? []) {
    if (c && (!latest || c.at > latest.at)) latest = c;
  }
  if (!latest) return { state: "ok" };
  if (latest.ok) return { state: "ok", checkedAt: latest.at };
  return {
    state: "degraded",
    reason: latest.reason ?? classifyHealthMessage(latest.message),
    checkedAt: latest.at,
  };
}

// ── U24: what an Asks first client can do ────────────────────────────

/**
 * One tool, for an `assist` device (src/core/tool-access.ts):
 *   - `read`:       a plain read, always allowed;
 *   - `approval`:   runs only after the owner approves (sends, invites) or
 *                   only creates a proposal the owner decides on;
 *   - `own-folder`: vault writes, only inside the device's own folder;
 *   - `list-only`:  allowed only when the owner puts it on the device's tool
 *                   list (changes in a connected app, web and paid calls);
 *   - `never`:      unbounded or owner tooling, never available.
 */
export type AssistToolClass = "read" | "approval" | "own-folder" | "list-only" | "never";

export function assistToolClass(
  tool: AccessGatedTool,
  approvalMode: "link" | "confirm"
): AssistToolClass {
  if (tool.adminOnly) return "never";
  const { effect, egress } = assistClassOf(tool);
  switch (effect) {
    case null:
      return egress ? "list-only" : "read";
    case "memory":
      if (tool.name !== undefined && PROPOSAL_BACKED_TOOLS.has(tool.name)) return "approval";
      if (tool.name !== undefined && VAULT_ZONED_WRITE_TOOLS.has(tool.name)) return "own-folder";
      return "never";
    case "outbound":
      return approvalMode === "link" ? "approval" : "never";
    case "external":
      return "list-only";
    case "open":
      return "never";
  }
}

/** The connector-level answer shown on each Connectors row. */
export type AssistCapability = "approval" | "read" | "none";

export interface ConnectorAssistAccess {
  capability: AssistCapability;
  /** Tools usable only once on the assistant's tool list. */
  listOnly: number;
  /** Vault writes limited to the assistant's own folder. */
  ownFolder: boolean;
}

export function connectorAssistAccess(classes: readonly AssistToolClass[]): ConnectorAssistAccess {
  const has = (c: AssistToolClass) => classes.includes(c);
  const capability: AssistCapability = has("approval")
    ? "approval"
    : has("read") || has("own-folder")
      ? "read"
      : "none";
  return {
    capability,
    listOnly: classes.filter((c) => c === "list-only").length,
    ownFolder: has("own-folder"),
  };
}
