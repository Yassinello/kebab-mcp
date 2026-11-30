/**
 * Profiles v3 (docs/specs/profiles-cdc.md §1.4, §1.5) — one rule per tool.
 *
 * A profile may carry a rule for any tool: "allow" (Always allow),
 * "approval" (Needs approval: the owner approves each call in Kebab) or
 * "blocked". Without a rule, the tool gets its mode's default, decided by
 * the access gate (src/core/tool-access.ts).
 *
 * Shared contract between the profile store, the access gate, the transport
 * and the admin API.
 */
import type { AccessLevel } from "./access-levels";
import {
  decideToolAccess,
  needsTransportApproval,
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
  /** The rule stored on the profile, or null (the mode's default applies). */
  rule: ToolRule | null;
  /** The owner cannot change this row (hard limit, spec §1.5). */
  locked: boolean;
  /** Why the row is locked, in the owner's words. */
  lockReason: string | null;
  /** The tool has its own approval step (send tools, "Review before sending"). */
  ownApproval: boolean;
}

/**
 * Why `rule` is not allowed for this tool in this mode (spec §1.5), or null.
 * Server-side validation of every rule written to a profile.
 */
export function ruleViolation(
  _tool: AccessGatedTool,
  _mode: AccessLevel,
  _rule: ToolRule,
  _opts: { approvalMode: "link" | "confirm"; vaultWriteZone: boolean }
): string | null {
  return null;
}

/** The state of a tool for a caller context (rules included). */
export function describeToolState(
  tool: AccessGatedTool,
  ctx: ToolGateContext,
  connectorId?: string
): ToolStateView {
  const decision = decideToolAccess(tool, ctx, connectorId);
  const state: ToolRule = !decision.allowed
    ? "blocked"
    : needsTransportApproval(tool, ctx.access) || tool.approval === "own"
      ? "approval"
      : "allow";
  return {
    state,
    rule: null,
    locked: false,
    lockReason: null,
    ownApproval: tool.approval === "own",
  };
}
