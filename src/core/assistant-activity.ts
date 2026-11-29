/**
 * UX audit 2026-11 (U20) — what the Overview says about an unattended
 * assistant: its state and today's tool calls by outcome. Pure functions
 * over audit events (src/core/audit.ts), read by GET /api/admin/assistants.
 */
import type { AuditEvent } from "./audit";
import { PROPOSAL_BACKED_TOOLS } from "./tool-access";

const DAY_MS = 24 * 3600 * 1000;

export type AssistantState = "active" | "idle" | "suspended" | "expired";

/** Today's tool calls, by what they did for the owner. */
export interface AssistantToday {
  reads: number;
  /** Changes that ran (notes in its folder, app changes, approved sends). */
  done: number;
  /** Proposals created for the owner to decide (profile, facts, skills). */
  proposed: number;
  /** Sends or invites waiting for the owner's approval. */
  asked: number;
  refused: number;
  failed: number;
}

/** Start of the current UTC day (budgets count per UTC day too). */
export function utcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export function countToday(events: readonly AuditEvent[], since: number): AssistantToday {
  const out: AssistantToday = { reads: 0, done: 0, proposed: 0, asked: 0, refused: 0, failed: 0 };
  for (const e of events) {
    if (e.kind !== "tool_call" || Date.parse(e.at) < since) continue;
    switch (e.outcome) {
      case "executed":
        if (e.tool !== undefined && PROPOSAL_BACKED_TOOLS.has(e.tool)) out.proposed++;
        else if (e.effect === "read" || e.effect === undefined) out.reads++;
        else out.done++;
        break;
      case "approval_requested":
        out.asked++;
        break;
      case "refused":
        out.refused++;
        break;
      case "failed":
        out.failed++;
        break;
      default:
        break; // `started`: still running, or interrupted
    }
  }
  return out;
}

export function assistantState(
  device: { suspendedAt?: string | null | undefined; expiresAt?: string | null | undefined },
  lastCallAt: string | null,
  now: number
): AssistantState {
  if (device.suspendedAt) return "suspended";
  if (device.expiresAt && Date.parse(device.expiresAt) <= now) return "expired";
  if (lastCallAt && now - Date.parse(lastCallAt) < DAY_MS) return "active";
  return "idle";
}
