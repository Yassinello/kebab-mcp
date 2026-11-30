/**
 * Profiles v3 (docs/specs/profiles-cdc.md §1.4, §1.5) — one rule per tool.
 *
 * A profile may carry a rule for any tool: "allow" (Always allow),
 * "approval" (Needs approval: the owner approves each call in Doggybrain) or
 * "blocked". Without a rule, the tool gets its mode's default, decided by
 * the access gate (src/core/tool-access.ts).
 *
 * Shared contract between the profile store, the access gate, the transport
 * and the admin API.
 */
import type { AccessLevel } from "./access-levels";
import type { CallerMeta } from "./token-scope";
import {
  HARD_LIMIT_TEXT,
  PROPOSAL_BACKED_TOOLS,
  decideToolAccess,
  effectiveRuleOf,
  hardLimitOf,
  type AccessGatedTool,
  type ToolGateContext,
} from "./tool-access";

export type ToolRule = "allow" | "approval" | "blocked";

export const TOOL_RULES: readonly ToolRule[] = ["allow", "approval", "blocked"];

export function isToolRule(v: unknown): v is ToolRule {
  return v === "allow" || v === "approval" || v === "blocked";
}

/** How a tool appears in a profile's permission grid. */
export interface ToolStateView {
  /** What happens when a client of this profile calls the tool. */
  state: ToolRule;
  /**
   * The tool's own rule stored on the profile, or null (its group's rule,
   * else the mode's default, applies).
   */
  rule: ToolRule | null;
  /** The owner cannot change this row (hard limit, spec §1.5). */
  locked: boolean;
  /** Why the row is locked, in the owner's words. */
  lockReason: string | null;
  /** The tool has its own approval step (send tools, "Review before sending"). */
  ownApproval: boolean;
  /**
   * The rule values the owner cannot pick for this row, each with its
   * reason (a hard limit). "blocked" is never in it. Empty = all three.
   */
  unavailable: Partial<Record<ToolRule, string>>;
}

/**
 * Why `rule` is not allowed for this tool in this mode (spec §1.5), or null.
 * Server-side validation of every rule written to a profile.
 */
export function ruleViolation(
  tool: AccessGatedTool,
  mode: AccessLevel,
  rule: ToolRule,
  opts: { approvalMode: "link" | "confirm"; vaultWriteZone: boolean }
): string | null {
  const limit = hardLimitOf(tool, mode, rule, opts);
  return limit === null ? null : HARD_LIMIT_TEXT[limit];
}

/**
 * Whether a brain tool that can propose (`my_context_update`,
 * `memory_remember`, `skill_propose`) must PROPOSE its change (a proposal
 * the owner accepts in the Inbox) instead of writing: an `assist` caller, or
 * a profile whose rule for the tool is "approval" (spec §1.4, §2.3). The
 * transport never puts these tools under its own approval gate.
 */
export function shouldPropose(toolName: string, meta: CallerMeta | null | undefined): boolean {
  if (!meta) return false;
  if (meta.access === "assist") return true;
  // The tool's own rule, else its group's (these tools all write).
  const connectorId = PROPOSAL_TOOL_CONNECTORS[toolName];
  const rule = effectiveRuleOf(
    { name: toolName, destructive: true },
    { rules: meta.rules ?? undefined, groupRules: meta.groupRules ?? undefined },
    connectorId
  );
  return rule === "approval";
}

/** The connector of each tool that proposes (its group, for `shouldPropose`). */
const PROPOSAL_TOOL_CONNECTORS: Readonly<Record<string, string>> = {
  my_context_update: "context",
  skill_propose: "context",
  memory_remember: "memory",
};

/** The state of a tool for a caller context (rules included). */
export function describeToolState(
  tool: AccessGatedTool,
  ctx: ToolGateContext,
  connectorId?: string
): ToolStateView {
  const decision = decideToolAccess(tool, ctx, connectorId);
  const stored = tool.name !== undefined ? ctx.rules?.[tool.name] : undefined;
  const rule: ToolRule | null = isToolRule(stored) ? stored : null;
  // The rule that applies (the tool's, else its group's).
  const applied = effectiveRuleOf(tool, ctx, connectorId);
  const ownApproval = tool.approval === "own";
  const opts = { approvalMode: ctx.approvalMode, vaultWriteZone: ctx.vaultWriteZone === true };
  const proposes =
    tool.name !== undefined &&
    PROPOSAL_BACKED_TOOLS.has(tool.name) &&
    (ctx.access === "assist" || applied === "approval");
  const state: ToolRule = !decision.allowed
    ? "blocked"
    : decision.approval || (ownApproval && ctx.approvalMode === "link") || proposes
      ? "approval"
      : "allow";
  const unavailable: Partial<Record<ToolRule, string>> = {};
  for (const r of ["allow", "approval"] as const) {
    const why = ruleViolation(tool, ctx.access, r, opts);
    if (why !== null) unavailable[r] = why;
  }
  // Locked: "blocked" is the only value the owner may pick.
  const locked = unavailable.allow !== undefined && unavailable.approval !== undefined;
  return {
    state,
    rule,
    locked,
    lockReason: locked ? (unavailable.approval ?? unavailable.allow ?? null) : null,
    ownApproval,
    unavailable,
  };
}
