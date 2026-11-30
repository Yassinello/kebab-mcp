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
 * Pure module (no KV, no config): the caller resolves the context once per
 * request and passes it in.
 */
import type { AccessLevel } from "./access-levels";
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
  | "assist_open";

export type ToolAccessDecision = { allowed: true } | { allowed: false; reason: ToolRefusal };

const ALLOWED: ToolAccessDecision = { allowed: true };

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
 * AGT-02 — whether the transport must put this call under its generic
 * approval gate: an `assist` caller, an `outbound` tool, no gate of its own.
 * For every other level (and every other tool) the call runs directly, as
 * before.
 */
export function needsTransportApproval(tool: AccessGatedTool, access: AccessLevel): boolean {
  return (
    access === "assist" && assistClassOf(tool).effect === "outbound" && tool.approval !== "own"
  );
}

/**
 * Decide whether a device may use a tool, and why not. `connectorId` is the
 * connector the tool belongs to (for the tool-list exemption of core
 * connectors); omit it when the tool has no connector.
 */
export function decideToolAccess(
  tool: AccessGatedTool,
  ctx: ToolGateContext,
  connectorId?: string
): ToolAccessDecision {
  if (tool.adminOnly && ctx.access !== "full") return refuse("admin_only");
  if (ctx.tools !== null) {
    const listed = tool.name !== undefined && ctx.tools.has(tool.name);
    const exempt = connectorId !== undefined && ctx.exemptConnectors?.has(connectorId) === true;
    if (!listed && !exempt) return refuse("not_listed");
  }
  switch (ctx.access) {
    case "full":
      return ALLOWED;
    case "read":
      return tool.destructive ? refuse("read_only") : ALLOWED;
    case "memory":
      return !tool.destructive || tool.memoryWrite === true ? ALLOWED : refuse("memory_only");
    case "assist":
      return decideForAssist(tool, ctx);
  }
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

/** Where the owner changes what a device may do. */
const WHERE = "The owner can change this in Kebab House → AI clients.";

/**
 * The refusal a device gets when it calls a tool the gate does not allow
 * (the same tools are absent from its tools/list): why, and what level or
 * list would allow it.
 */
export function accessRefusalText(
  toolName: string,
  reason: ToolRefusal,
  access: AccessLevel
): string {
  switch (reason) {
    case "admin_only":
      return `Tool "${toolName}" is an owner tool and this client does not have full access. ${WHERE}`;
    case "not_listed":
      return `Tool "${toolName}" is not on this client's tool list. The owner can add it to the list in Kebab House → AI clients.`;
    case "read_only":
    case "memory_only": {
      const can =
        access === "memory"
          ? "can read and save to your profile, notes and skills only"
          : "can only read";
      return `Tool "${toolName}" changes things and this client ${can}. ${WHERE}`;
    }
    case "assist_egress":
      return `Tool "${toolName}" opens a URL or spends a paid quota, and this client is an unattended assistant: it may only use such a tool when the owner put it on its tool list. ${WHERE}`;
    case "assist_memory":
      return VAULT_ZONED_WRITE_TOOLS.has(toolName)
        ? `Tool "${toolName}" writes vault notes, and this client is an unattended assistant without a vault write folder: it cannot write notes. The owner can give it a folder (for example Agents/<name>/). ${WHERE}`
        : `Tool "${toolName}" writes to the owner's profile or skills, and this client is an unattended assistant: it cannot write there yet. A client with "Read + profile and notes" or full access can. ${WHERE}`;
    case "assist_outbound":
      return `Tool "${toolName}" reaches other people and has no approval step here (only the MCP transport puts it under the owner's approval), and this client is an unattended assistant. Call it directly as an MCP tool, or use a client with full access. ${WHERE}`;
    case "assist_confirm_mode":
      return `Tool "${toolName}" sends to other people, and this instance does not ask for the owner's approval in the browser (KEBAB_APPROVAL_MODE=confirm): an unattended assistant cannot send. The owner can switch the approval mode to "link", or use a client with full access.`;
    case "assist_external":
      return `Tool "${toolName}" changes a connected app, and this client is an unattended assistant: it may only use such a tool when the owner put it on its tool list. ${WHERE}`;
    case "assist_open":
      return `Tool "${toolName}" can delete or act without limits, and this client is an unattended assistant: it can never use it. Only a client with full access can. ${WHERE}`;
  }
}
