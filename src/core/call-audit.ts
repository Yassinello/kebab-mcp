/**
 * AI clients (2026-11) — the audit of the tool calls that do not go through
 * the `assist` path (src/core/assist-transport.ts): every other level, every
 * key — the bootstrap key, legacy keys without a device entry, OAuth
 * sign-ins, device keys.
 *
 * One event per call, written after the response (best effort: a lost
 * event never fails a call), with the tool, its effect, the outcome, a
 * target without content, the calling client's name, the duration and an
 * error flag. Retention and caps are those of src/core/audit.ts.
 */
import { auditTargetOf, recordAuditAfterResponse, type AuditEffect } from "./audit";
import { resolveClientName } from "./client-seen";
import type { CallerMeta } from "./token-scope";
import { assistClassOf, type AccessGatedTool } from "./tool-access";

export interface ToolCallAuditInput {
  meta: CallerMeta | null | undefined;
  tool: AccessGatedTool & { name: string };
  params: Record<string, unknown> | null | undefined;
  outcome: "executed" | "proposed" | "failed" | "refused";
  /** Refusal code — never content. */
  reason?: string | undefined;
  durationMs?: number | undefined;
  /** The brain proposal the call created, used as target when it has none. */
  proposalId?: string | null | undefined;
}

/** The audit id of a caller: its device id, else its token id, else `local` (no auth). */
export function auditIdOf(meta: CallerMeta | null | undefined): string {
  return meta?.deviceId ?? meta?.tokenId ?? "local";
}

/** Record one tool call after the response. Never throws, never delays. */
export function recordToolCallAudit(input: ToolCallAuditInput): void {
  const { meta, tool } = input;
  const deviceId = auditIdOf(meta);
  const effect: AuditEffect = assistClassOf(tool).effect ?? "read";
  const target = auditTargetOf(tool.name, input.params) ?? input.proposalId ?? undefined;
  const keyId = meta?.deviceId ?? meta?.tokenId ?? null;
  recordAuditAfterResponse(async () => {
    const client = await resolveClientName(keyId, meta?.client);
    return {
      deviceId,
      kind: "tool_call",
      tool: tool.name,
      effect,
      outcome: input.outcome,
      ...(target ? { target } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      client: client.name,
      ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
      ...(input.outcome === "failed" || input.outcome === "refused" ? { error: true } : {}),
    };
  });
}
