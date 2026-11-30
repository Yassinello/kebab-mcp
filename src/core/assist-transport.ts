/**
 * AGT-02 / AGT-06b / AGT-07 — how the MCP transport runs a tool for an
 * `assist` device (personal brain spec §7.3, §7.4, §7.5), and — Profiles v3
 * (docs/specs/profiles-cdc.md §2) — every call the access gate puts under
 * the owner's approval (`approval: true`), whatever the caller's level.
 *
 * In this order:
 *   1. the access gate (src/core/tool-access.ts), with the transport's
 *      context — a refusal is audited and returned;
 *   2. the parameter restrictions and the `external` / `egress` budgets
 *      (src/core/assist-guards.ts) — same;
 *   3. for any tool that is not a plain read, ONE audit event is written and
 *      awaited BEFORE anything runs: if it cannot be written, the tool is not
 *      executed (§7.5 rule 1). The event is then updated with the outcome;
 *   4. a call the gate marks `approval: true` (an `outbound` tool without
 *      its own gate for `assist`, or a "Needs approval" rule of the
 *      profile) goes through the generic approval gate
 *      (src/core/approval-gate.ts `gateTransportCall`): the first call
 *      stores the arguments and returns a preview id, the call with an
 *      approved `preview_id` runs the STORED arguments once;
 *   5. a plain read runs, then its event is recorded (14-day retention).
 *
 * Every event carries the tool, its effect, the outcome and a target
 * without content (src/core/audit.ts `auditTargetOf`) — never the
 * arguments. The best-effort events started during the call (egress
 * hosts, proposals, approval transitions) are awaited before returning.
 *
 * Other levels come here only for a call under approval; their other calls
 * keep the transport's historical path.
 */
import {
  auditTargetOf,
  flushAuditWrites,
  recordAuditEvent,
  updateAuditEvent,
  writeAuditEvent,
  type AuditEffect,
  type AuditEvent,
} from "./audit";
import { gateTransportCall, readEnvelope } from "./approval-gate";
import { assistCallRefusal } from "./assist-guards";
import type { CallerMeta } from "./token-scope";
import {
  accessRefusalText,
  assistClassOf,
  decideToolAccess,
  type AccessGatedTool,
  type ToolGateContext,
} from "./tool-access";
import type { ToolResult } from "./types";
import { isFailedResult } from "./usage";
import { toMsg } from "./error-utils";

export interface GatedToolCall {
  tool: AccessGatedTool & { name: string };
  connectorId: string;
  /** Connector label, shown in the approval preview. */
  connectorLabel: string;
  params: Record<string, unknown>;
  meta: CallerMeta;
  gate: ToolGateContext;
  /** Run the tool's handler with these arguments. */
  execute: (args: Record<string, unknown>) => Promise<ToolResult>;
  /** Audit writer, for tests. Default: src/core/audit.ts. */
  writeAudit?: typeof writeAuditEvent;
}

export interface GatedToolCallResult {
  result: ToolResult;
  /** The handler ran (the result is the tool's own). */
  executed: boolean;
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify({ error: text }) }], isError: true };
}

/**
 * U5 (UX audit 2026-11): the id of the brain proposal a call created
 * (`structuredContent.proposal_id`), or null. A call that only proposed
 * wrote nothing: its outcome is `proposed`, not `executed`.
 */
export function proposalIdOf(result: ToolResult): string | null {
  const id = result.structuredContent?.proposal_id;
  return typeof id === "string" && /^prp_[0-9a-f]{16}$/.test(id) ? id : null;
}

/** The outcome of a call, from its result. Content-free. */
function outcomeOf(result: ToolResult): { outcome: string; reason?: string; previewId?: string } {
  const env = readEnvelope(result);
  if (env && env.approval_required === true) {
    return {
      outcome: "approval_requested",
      ...(typeof env.preview_id === "string" ? { previewId: env.preview_id } : {}),
    };
  }
  if (env && typeof env.error === "string" && env.error.startsWith("error_")) {
    return { outcome: "refused", reason: env.error };
  }
  return { outcome: isFailedResult(result) ? "failed" : "executed" };
}

/**
 * Whether the transport runs this call through `runGatedToolCall`: every
 * call of an `assist` caller, and every call the gate puts under approval.
 */
export function isGatedCall(
  meta: CallerMeta | null | undefined,
  tool: AccessGatedTool,
  gate: ToolGateContext,
  connectorId: string
): boolean {
  if (meta?.access === "assist") return true;
  const decision = decideToolAccess(tool, gate, connectorId);
  return decision.allowed && decision.approval;
}

export async function runGatedToolCall(call: GatedToolCall): Promise<GatedToolCallResult> {
  const { tool, meta, params } = call;
  const write = call.writeAudit ?? writeAuditEvent;
  const deviceId = meta.deviceId ?? meta.tokenId ?? "unknown";
  const cls = assistClassOf(tool);
  const effect: AuditEffect = cls.effect ?? "read";
  const target = auditTargetOf(tool.name, params);
  // The calling client, as far as the request itself tells (no KV read
  // before the awaited event): its declared name, else its User-Agent's.
  const client = meta.client?.name ?? meta.client?.uaName ?? undefined;
  const base = {
    deviceId,
    kind: "tool_call" as const,
    tool: tool.name,
    effect,
    ...(target !== undefined ? { target } : {}),
    ...(client ? { client } : {}),
  };
  const startedAt = Date.now();

  try {
    // 1-2. Refusals are traced (90 days), best effort: nothing runs anyway.
    const decision = decideToolAccess(tool, call.gate, call.connectorId);
    const refusal = !decision.allowed
      ? accessRefusalText(
          tool.name,
          decision.reason,
          call.gate.access,
          meta.profileName ?? meta.profileId
        )
      : await assistCallRefusal(tool, params, meta);
    if (refusal !== null) {
      recordAuditEvent({
        ...base,
        outcome: "refused",
        reason: decision.allowed ? "assist_guard" : decision.reason,
        error: true,
      });
      return { result: errorResult(refusal), executed: false };
    }

    const approval = decision.allowed && decision.approval;

    // 5. A plain read runs first, its event follows.
    if (effect === "read" && !cls.egress && !approval) {
      const result = await call.execute(params);
      const proposed = isFailedResult(result) ? null : proposalIdOf(result);
      recordAuditEvent({
        ...base,
        outcome: isFailedResult(result) ? "failed" : proposed ? "proposed" : "executed",
        ...(proposed !== null && target === undefined ? { target: proposed } : {}),
        durationMs: Date.now() - startedAt,
        ...(isFailedResult(result) ? { error: true } : {}),
      });
      return { result, executed: true };
    }

    // 3. Anything else: the event is written BEFORE the tool runs.
    let event: AuditEvent;
    try {
      event = await write({ ...base, outcome: "started" });
    } catch (err) {
      return {
        result: errorResult(
          `Tool "${tool.name}" was not run: the audit trail of this client cannot be written right now (${toMsg(err)}). Nothing was done. Try again later.`
        ),
        executed: false,
      };
    }

    let result: ToolResult;
    let executed: boolean;
    if (approval) {
      // 4. The generic approval gate (AGT-02, Profiles v3 §2).
      let ran = false;
      result = await gateTransportCall(
        {
          tool: tool.name,
          connector: call.connectorLabel,
          outbound: cls.effect === "outbound",
          // AGT-02: an `assist` agent never gets the link (it is the one
          // relaying links); the owner decides in the Inbox.
          linkToAgent: meta.access !== "assist",
        },
        params,
        async (stored) => {
          ran = true;
          return call.execute(stored);
        }
      );
      executed = ran;
    } else {
      result = await call.execute(params);
      executed = true;
    }

    const out = outcomeOf(result);
    const failed = isFailedResult(result);
    const proposalId = executed && !failed ? proposalIdOf(result) : null;
    try {
      await updateAuditEvent(event, {
        outcome: executed
          ? failed
            ? "failed"
            : proposalId
              ? "proposed"
              : "executed"
          : out.outcome,
        ...(out.reason !== undefined ? { reason: out.reason } : {}),
        ...(out.previewId !== undefined && target === undefined
          ? { target: `preview:${out.previewId}` }
          : {}),
        ...(proposalId !== null && target === undefined ? { target: proposalId } : {}),
        durationMs: Date.now() - startedAt,
        ...(failed || out.outcome === "refused" ? { error: true } : {}),
      });
    } catch {
      // silent-swallow-ok: the `started` event is already stored.
    }
    return { result, executed };
  } finally {
    await flushAuditWrites();
  }
}
