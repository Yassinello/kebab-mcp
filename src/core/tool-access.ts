/**
 * The access gate (audit 2026-11 contract 1, personal brain spec §7.2).
 *
 * ONE function decides whether a device may use a tool. It is shared by MCP
 * `tools/list` (hidden tools), `tools/call` (refused tools) and the Custom
 * Tools runner (each step), so listing and calling can never disagree.
 *
 * | The tool is…            | read | memory | assist                          | full |
 * | plain read              | yes  | yes    | yes                             | yes  |
 * | read with `egress`      | yes  | yes    | only if on the device tool list | yes  |
 * | effect `memory`         | no   | yes    | vault writes in its zones, and  | yes  |
 * |                         |      |        | proposal-backed tools (lot B)   |      |
 * | effect `outbound`       | no   | no     | under approval, link mode only: | yes  |
 * |                         |      |        | its own gate, or the transport's|      |
 * |                         |      |        | generic gate (AGT-02)           |      |
 * | effect `external`       | no   | no     | only if on the device tool list | yes  |
 * | effect `open`           | no   | no     | no                              | yes  |
 * | `adminOnly`             | no   | no     | no                              | yes  |
 *
 * `read`, `memory` and `full` decide on `destructive` / `memoryWrite` /
 * `adminOnly` exactly as before the `assist` level existed.
 *
 * AGT-08: for `assist`, the `memory` row is bounded. The vault write tools
 * (`VAULT_ZONED_WRITE_TOOLS`) are allowed when the device has a non-empty
 * write zone (`vaultWrite`); the scoped vault backend then checks every path
 * against it (src/connectors/vault/lib/scoped.ts). Profile, facts and skills
 * (`my_context_update`, `skill_template_install`) stay refused until the
 * proposals of lot B. Without a zone, no vault write.
 *
 * At every level, a device that carries a tool list only gets the tools on
 * it, plus the tools of the scope-exempt core connectors.
 *
 * Profiles v3 (docs/specs/profiles-cdc.md §1.4, §1.5): the table above is
 * the mode's default. A profile rule for a tool ("allow" / "approval" /
 * "blocked", `ctx.rules`) replaces it within the hard limits
 * (`hardLimitOf`), and the gate also says whether the owner must approve
 * each call (`approval`), for any level.
 *
 * Pure module (no KV, no config): the caller resolves the context once per
 * request and passes it in.
 */
import { ACCESS_LEVEL_LABELS, type AccessLevel } from "./access-levels";
import type { ToolEffect } from "./types";

/** Minimal tool shape the gate needs (a subset of ToolDefinition). */
export interface AccessGatedTool {
  name?: string | undefined;
  destructive: boolean;
  memoryWrite?: boolean | undefined;
  adminOnly?: boolean | undefined;
  effect?: ToolEffect | undefined;
  egress?: boolean | undefined;
  approval?: "own" | undefined;
  dynamicEffect?: "read" | "open" | undefined;
}

/** What the gate knows about the caller, resolved once per request. */
export interface ToolGateContext {
  access: AccessLevel;
  /** The device's tool list. `null` = no list. */
  tools: ReadonlySet<string> | null;
  /** `KEBAB_APPROVAL_MODE` of the instance. */
  approvalMode: "link" | "confirm";
  /**
   * Connectors whose tools a tool list never hides (scope-exempt core
   * connectors, see token-scope.ts). Only read when `tools` is set.
   */
  exemptConnectors?: ReadonlySet<string> | undefined;
  /**
   * AGT-08: the device has a non-empty vault write zone (`vaultWrite`).
   * Only read for `assist`.
   */
  vaultWriteZone?: boolean | undefined;
  /**
   * AGT-02: the caller is the MCP transport, which puts every `outbound`
   * tool without its own gate under the generic approval gate
   * (`needsTransportApproval`). Only read for `assist`: without it (Custom
   * Tools steps) such a tool stays refused.
   */
  transportApproval?: boolean | undefined;
  /**
   * Profiles v3: the per-tool rules of the caller's profile
   * (src/core/tool-rules.ts). Absent = no rule (the mode's defaults).
   */
  rules?: Readonly<Record<string, "allow" | "approval" | "blocked">> | undefined;
  /**
   * Profiles v3: the rules per group of the caller's profile
   * ("<connectorId>:read" | "<connectorId>:write", see `toolGroupKey`),
   * applied to a tool without a rule of its own. Absent = none.
   */
  groupRules?: Readonly<Record<string, "allow" | "approval" | "blocked">> | undefined;
}

/**
 * Profiles v3 (spec §6.2 "Read-only tools" / "Write tools") — the group of
 * a tool: "<connectorId>:write" for a tool that changes something
 * (`destructive`), "<connectorId>:read" otherwise. The permission grid
 * groups the tools the same way.
 */
export function toolGroupKey(
  tool: Pick<AccessGatedTool, "destructive">,
  connectorId: string
): string {
  return `${connectorId}:${tool.destructive ? "write" : "read"}`;
}

/**
 * The rule that applies to a tool: its own rule, else its group's rule
 * (only known with `connectorId`), else none (the mode's default).
 */
export function effectiveRuleOf(
  tool: AccessGatedTool,
  ctx: Pick<ToolGateContext, "rules" | "groupRules">,
  connectorId?: string
): "allow" | "approval" | "blocked" | undefined {
  const own = tool.name !== undefined ? ctx.rules?.[tool.name] : undefined;
  if (own !== undefined) return own;
  if (connectorId === undefined || !ctx.groupRules) return undefined;
  return ctx.groupRules[toolGroupKey(tool, connectorId)];
}

/**
 * AGT-08 — the `memory` tools whose only effect is writing vault notes:
 * allowed for `assist` inside its write zone, enforced path by path by the
 * scoped vault backend. Every other `memory` tool (profile, skills) stays
 * refused for `assist` until lot B.
 */
export const VAULT_ZONED_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "vault_write",
  "vault_append",
  "vault_move",
  "save_article",
]);

/** Why a tool was refused. */
export type ToolRefusal =
  | "admin_only"
  | "not_listed"
  | "read_only"
  | "memory_only"
  | "assist_egress"
  | "assist_memory"
  | "assist_outbound"
  | "assist_confirm_mode"
  | "assist_external"
  | "assist_open"
  /** Profiles v3: the profile's rule for this tool is "blocked". */
  | "blocked_by_profile"
  /** Profiles v3: the rule is "approval", and the instance is in confirm mode. */
  | "approval_needs_link_mode";

/**
 * The gate's answer. `approval: true` = the call runs only once the owner
 * approved it in Doggybrain (the transport's approval gate, spec §2); it is never
 * set for a tool with an approval step of its own (`approval: "own"`) or a
 * tool that proposes (`PROPOSAL_BACKED_TOOLS`).
 */
export type ToolAccessDecision =
  | { allowed: true; approval: boolean }
  | { allowed: false; reason: ToolRefusal };

const ALLOWED: ToolAccessDecision = { allowed: true, approval: false };

function refuse(reason: ToolRefusal): ToolAccessDecision {
  return { allowed: false, reason };
}

/**
 * What a tool is for an `assist` device: its effect (`null` = a read) and
 * whether it leaves the instance. A destructive tool without a declared
 * effect is `open` (when in doubt, a tool is open).
 */
export function assistClassOf(tool: AccessGatedTool): {
  effect: ToolEffect | null;
  egress: boolean;
} {
  // AGT-03: dynamic tools are classified when their manifest is built, and
  // that classification wins over the stored `destructive` flag.
  if (tool.dynamicEffect === "open") return { effect: "open", egress: tool.egress === true };
  if (tool.dynamicEffect === "read") return { effect: null, egress: true };
  if (!tool.destructive) return { effect: null, egress: tool.egress === true };
  const effect: ToolEffect = tool.effect ?? (tool.memoryWrite === true ? "memory" : "open");
  return { effect, egress: tool.egress === true };
}

/**
 * PRP-02 / PRP-03 (lot B): memory tools that, for an `assist` device, only
 * create a proposal in the brain proposal queue — never a direct write.
 */
export const PROPOSAL_BACKED_TOOLS: ReadonlySet<string> = new Set([
  "my_context_update",
  "skill_propose",
  "memory_remember",
]);

function decideForAssist(tool: AccessGatedTool, ctx: ToolGateContext): ToolAccessDecision {
  const { effect, egress } = assistClassOf(tool);
  const listed = tool.name !== undefined && ctx.tools !== null && ctx.tools.has(tool.name);
  switch (effect) {
    case null:
      return egress && !listed ? refuse("assist_egress") : ALLOWED;
    case "memory":
      // PRP-02 / PRP-03: the tools that only PROPOSE a brain change (the
      // owner accepts it in the dashboard) are allowed.
      if (tool.name !== undefined && PROPOSAL_BACKED_TOOLS.has(tool.name)) return ALLOWED;
      // AGT-08: vault writes inside the device's write zone (checked path
      // by path by the scoped vault backend).
      if (tool.name !== undefined && VAULT_ZONED_WRITE_TOOLS.has(tool.name)) {
        return ctx.vaultWriteZone === true ? ALLOWED : refuse("assist_memory");
      }
      return refuse("assist_memory");
    case "outbound":
      // AGT-02: always under approval — the tool's own gate, or the
      // transport's generic one. Never in confirm mode.
      if (ctx.approvalMode !== "link") return refuse("assist_confirm_mode");
      if (tool.approval !== "own" && ctx.transportApproval !== true) {
        return refuse("assist_outbound");
      }
      return ALLOWED;
    case "external":
      return listed ? ALLOWED : refuse("assist_external");
    case "open":
      return refuse("assist_open");
  }
}

/**
 * AGT-02 — the mode's default: whether the transport puts this call under
 * its generic approval gate when the profile has no rule for the tool — an
 * `assist` caller, an `outbound` tool, no gate of its own. Profiles v3: the
 * gate's answer (`decideToolAccess(...).approval`) is what the transport
 * reads; it equals this function when there is no rule.
 */
export function needsTransportApproval(tool: AccessGatedTool, access: AccessLevel): boolean {
  return (
    access === "assist" && assistClassOf(tool).effect === "outbound" && tool.approval !== "own"
  );
}

/**
 * Profiles v3: a tool whose approval is its own — a send tool with its own
 * gate ("Review before sending", link mode) or a brain tool that proposes.
 * A "Needs approval" rule adds no second approval to it.
 */
export function hasOwnApprovalStep(tool: AccessGatedTool): boolean {
  return (
    tool.approval === "own" || (tool.name !== undefined && PROPOSAL_BACKED_TOOLS.has(tool.name))
  );
}

/** Which hard limit (spec §1.5) a rule breaks. */
export type HardLimit =
  | "admin_only"
  | "assist_open"
  | "assist_outbound"
  | "assist_vault_zone"
  | "assist_brain"
  | "assist_proposal"
  | "confirm_mode";

/** The owner-readable reason of each hard limit (permission grid, 400 on save). */
export const HARD_LIMIT_TEXT: Readonly<Record<HardLimit, string>> = {
  admin_only:
    "Owner tool: only a profile that acts directly (Acts directly) can use it or ask for it.",
  assist_open:
    "It can delete or act without limits: a profile that asks first (Asks first) never uses it.",
  assist_outbound:
    "It reaches other people: a profile that asks first (Asks first) always asks you before.",
  assist_vault_zone:
    "It writes notes: a profile that asks first (Asks first) needs a working folder for that, and only writes there.",
  assist_brain:
    "It changes your brain and cannot make a proposal: a profile that asks first (Asks first) never uses it.",
  assist_proposal:
    "For a profile that asks first (Asks first), a change to your brain is always a proposal you accept in the Inbox.",
  confirm_mode:
    'Needs approval needs approval links in Doggybrain, and this instance uses KEBAB_APPROVAL_MODE=confirm. Switch it to "link" first.',
};

/**
 * Profiles v3 (spec §1.5) — the hard limit `rule` breaks for this tool in
 * this mode, or null. "blocked" never breaks one. A rule that breaks a limit
 * is refused when saved and ignored when read.
 */
export function hardLimitOf(
  tool: AccessGatedTool,
  mode: AccessLevel,
  rule: "allow" | "approval" | "blocked",
  opts: { approvalMode: "link" | "confirm"; vaultWriteZone: boolean }
): HardLimit | null {
  if (rule === "blocked") return null;
  // 1. Owner tools: never outside Acts directly.
  if (tool.adminOnly === true && mode !== "full") return "admin_only";
  // 2. Asks first.
  if (mode === "assist") {
    const { effect } = assistClassOf(tool);
    if (effect === "open") return "assist_open";
    if (effect === "outbound" && rule === "allow") return "assist_outbound";
    if (effect === "memory") {
      const name = tool.name ?? "";
      if (PROPOSAL_BACKED_TOOLS.has(name)) {
        if (rule === "allow") return "assist_proposal";
      } else if (VAULT_ZONED_WRITE_TOOLS.has(name)) {
        // The scoped vault backend writes nothing without a zone: an
        // approval would be granted for a write that is then refused.
        if (!opts.vaultWriteZone) return "assist_vault_zone";
      } else {
        return "assist_brain";
      }
    }
  }
  // 3. Confirm mode: no approval in Doggybrain. A tool that proposes does not
  // need approval links (the owner accepts proposals in the Inbox).
  if (
    rule === "approval" &&
    opts.approvalMode !== "link" &&
    !(tool.name !== undefined && PROPOSAL_BACKED_TOOLS.has(tool.name))
  ) {
    return "confirm_mode";
  }
  return null;
}

/** The mode's default (no rule): the historical gate. */
function decideByMode(
  tool: AccessGatedTool,
  ctx: ToolGateContext,
  connectorId: string | undefined
): ToolAccessDecision {
  if (tool.adminOnly && ctx.access !== "full") return refuse("admin_only");
  if (ctx.tools !== null) {
    const listed = tool.name !== undefined && ctx.tools.has(tool.name);
    const exempt = connectorId !== undefined && ctx.exemptConnectors?.has(connectorId) === true;
    if (!listed && !exempt) return refuse("not_listed");
  }
  let decision: ToolAccessDecision;
  switch (ctx.access) {
    case "full":
      decision = ALLOWED;
      break;
    case "read":
      decision = tool.destructive ? refuse("read_only") : ALLOWED;
      break;
    case "memory":
      decision = !tool.destructive || tool.memoryWrite === true ? ALLOWED : refuse("memory_only");
      break;
    case "assist":
      decision = decideForAssist(tool, ctx);
      break;
  }
  if (!decision.allowed) return decision;
  return { allowed: true, approval: needsTransportApproval(tool, ctx.access) };
}

/**
 * Decide whether a device may use a tool, whether the owner must approve
 * each call, and why not. `connectorId` is the connector the tool belongs to
 * (for the tool-list exemption of core connectors); omit it when the tool
 * has no connector.
 *
 * Profiles v3 (spec §1.4, §1.5) — the profile's rule for the tool, when it
 * has one (`ctx.rules`):
 *   - "blocked": refused (`blocked_by_profile`);
 *   - "allow": allowed, no approval;
 *   - "approval": allowed under the owner's approval (none added to a tool
 *     with its own approval step), refused in confirm mode
 *     (`approval_needs_link_mode`);
 *   - a rule that breaks a hard limit is ignored: the mode's default
 *     applies (which refuses every "approval" a limit forbids);
 *   - an "allow" / "approval" rule counts as being on the device tool list.
 * Without a rule of its own, the rule of the tool's group
 * (`ctx.groupRules[toolGroupKey(tool, connectorId)]`) applies the same way,
 * hard limits included: tool rule > group rule > mode default.
 * No rule: the mode's default, with `approval` = `needsTransportApproval`.
 */
export function decideToolAccess(
  tool: AccessGatedTool,
  ctx: ToolGateContext,
  connectorId?: string
): ToolAccessDecision {
  const stored = effectiveRuleOf(tool, ctx, connectorId);
  if (stored === "blocked") return refuse("blocked_by_profile");
  if (stored === "allow" || stored === "approval") {
    const limit = hardLimitOf(tool, ctx.access, stored, {
      approvalMode: ctx.approvalMode,
      vaultWriteZone: ctx.vaultWriteZone === true,
    });
    if (limit === "confirm_mode") return refuse("approval_needs_link_mode");
    if (limit === null) {
      return stored === "allow" ? ALLOWED : { allowed: true, approval: !hasOwnApprovalStep(tool) };
    }
  }
  return decideByMode(tool, ctx, connectorId);
}

/**
 * The gate. Pass the full context; a bare access level is accepted for
 * callers that only know the level (no tool list, and — for `assist` — the
 * most restrictive approval mode).
 */
export function isToolAllowedForAccess(
  tool: AccessGatedTool,
  ctx: ToolGateContext | AccessLevel,
  connectorId?: string
): boolean {
  const full: ToolGateContext =
    typeof ctx === "string" ? { access: ctx, tools: null, approvalMode: "confirm" } : ctx;
  return decideToolAccess(tool, full, connectorId).allowed;
}

/** Where the owner changes what a device may do (a client without a profile). */
const WHERE = "The owner can change this in Doggybrain → AI clients.";

/** Where the owner changes a profile's permissions (Profiles v3). */
const WHERE_PROFILE = "The owner can change it in Doggybrain → Profiles.";

/**
 * The refusal a device gets when it calls a tool the gate does not allow
 * (the same tools are absent from its tools/list): why, and what level or
 * list would allow it. `profile` is the NAME of the caller's profile, when
 * it has one (Profiles v3): the text then names it and points to Profiles,
 * where its mode, list and rules are changed.
 */
export function accessRefusalText(
  toolName: string,
  reason: ToolRefusal,
  access: AccessLevel,
  profile?: string | null
): string {
  const t = `Tool "${toolName}"`;
  // "this client's profile "Captain"" / "this client's profile" / "this client".
  const named = profile ? `this client's profile "${profile}"` : "this client's profile";
  const where = profile ? WHERE_PROFILE : WHERE;
  const mode = ACCESS_LEVEL_LABELS[access];
  // "this client" for a legacy device; the profile, with its mode, otherwise.
  const subject = profile ? `${named} (${mode})` : "this client";
  const asks = profile
    ? `${named} asks first (Asks first)`
    : "this client's profile asks first (Asks first)";
  switch (reason) {
    case "blocked_by_profile":
      return `${t} is blocked by ${named}. ${WHERE_PROFILE}`;
    case "approval_needs_link_mode":
      return `${t} needs the owner's approval for this client (${named} sets it to Needs approval), and this instance does not ask for approvals in Doggybrain (KEBAB_APPROVAL_MODE=confirm): it cannot run. The owner can switch the approval mode to "link", or change the tool's permission in Doggybrain → Profiles.`;
    case "admin_only":
      return profile
        ? `${t} is an owner tool, and ${subject} does not act directly: only an Acts directly profile can use it. ${where}`
        : `${t} is an owner tool and this client does not have full access. ${WHERE}`;
    case "not_listed":
      return profile
        ? `${t} is not on the tool list of ${named}. ${where}`
        : `${t} is not on this client's tool list. The owner can add it to the list in Doggybrain → AI clients.`;
    case "read_only":
    case "memory_only": {
      const can =
        access === "memory"
          ? "can read and save to About you, notes and skills only"
          : "can only read";
      return profile
        ? `${t} changes things, and ${subject} ${can}. ${where}`
        : `${t} changes things and this client ${can}. ${WHERE}`;
    }
    case "assist_egress":
      return `${t} opens a URL or spends a paid quota, and ${asks}: it may only use such a tool when the owner put it on its tool list or allowed it in the profile. ${where}`;
    case "assist_memory":
      return VAULT_ZONED_WRITE_TOOLS.has(toolName)
        ? `${t} writes vault notes, and ${asks} without a vault write folder: it cannot write notes. The owner can give it a folder (for example Agents/<name>/). ${where}`
        : `${t} writes to About you or skills, and ${asks}: it cannot write there yet. A client whose profile is "Notes only" or "Acts directly" can. ${where}`;
    case "assist_outbound":
      return `${t} reaches other people and has no approval step here (only the MCP transport puts it under the owner's approval), and ${asks}. Call it directly as an MCP tool, or use a client with full access. ${where}`;
    case "assist_confirm_mode":
      return `${t} sends to other people, and this instance does not ask for the owner's approval in the browser (KEBAB_APPROVAL_MODE=confirm): a client whose profile asks first (Asks first) cannot send. The owner can switch the approval mode to "link", or use a client with full access.`;
    case "assist_external":
      return `${t} changes a connected app, and ${asks}: it may only use such a tool when the owner put it on its tool list or allowed it in the profile. ${where}`;
    case "assist_open":
      return `${t} can delete or act without limits, and ${asks}: it can never use it. Only a client with full access (Acts directly) can. ${where}`;
  }
}
