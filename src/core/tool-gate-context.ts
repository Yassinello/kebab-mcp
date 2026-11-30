/**
 * AGT-01 — the context the access gate needs (src/core/tool-access.ts),
 * built from the caller's metadata resolved once per request.
 *
 * Shared by the three places that run a tool for an MCP token — the
 * transport's listing, the transport's call, and each step of a Custom Tool
 * — so all three hand the gate the same level, tool list and approval mode.
 */
import { getApprovalMode } from "./approvals";
import type { CallerMeta } from "./token-scope";
import type { ToolGateContext } from "./tool-access";

/**
 * The gate context of a caller. No caller metadata (loopback, server code,
 * tests) = full access without a tool list, as before.
 */
export function toolGateContext(
  meta: CallerMeta | null | undefined,
  opts: { transport?: boolean } = {}
): ToolGateContext {
  let approvalMode: ToolGateContext["approvalMode"];
  try {
    approvalMode = getApprovalMode();
  } catch {
    // silent-swallow-ok: an undetermined approval mode gets the restrictive
    // answer (an `assist` device then sends nothing; other levels ignore it).
    approvalMode = "confirm";
  }
  return {
    access: meta?.access ?? "full",
    tools: meta?.tools ?? null,
    approvalMode,
    exemptConnectors: meta?.toolListExempt,
    // AGT-08: an `assist` device may use the vault write tools only with a
    // write zone (the scoped vault backend checks each path).
    ...((meta?.vaultWrite?.length ?? 0) > 0 ? { vaultWriteZone: true } : {}),
    // AGT-02: only the transport applies the generic approval gate.
    ...(opts.transport === true ? { transportApproval: true } : {}),
    // Profiles v3: the per-tool rules of the caller's profile.
    ...(meta?.rules ? { rules: meta.rules } : {}),
    // Profiles v3: its rules per group (tools without a rule of their own).
    ...(meta?.groupRules ? { groupRules: meta.groupRules } : {}),
  };
}
