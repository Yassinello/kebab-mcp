/**
 * UX audit 2026-11 (U20, Chantier 3) — GET /api/admin/assistants: one entry
 * per unattended assistant (device at access `assist`), for the cards at the
 * top of the Overview.
 *
 * → {
 *     assistants: [{
 *       id,                 // stable device id (never shown raw)
 *       name,               // label, else "Unnamed device · abcd"
 *       state,              // "active" (a call in the last 24 h) | "idle" | "suspended" | "expired"
 *       lastCallAt,         // ISO | null, from the audit
 *       today: { reads, done, proposed, asked, refused, failed },   // UTC day
 *       waiting: { approvals, proposals },  // pending items it waits on
 *       budget: [{ kind, used, limit }]     // today's budget (UTC)
 *     }],
 *     errors: string[]
 *   }
 *
 * Aggregates src/core/devices.ts, the audit (src/core/audit.ts), the
 * budgets (src/core/budgets.ts), the approval index and the proposal queue.
 * Admin only, root scope only (like /api/admin/devices). Content-free: no
 * argument, message or proposal text.
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import { getCurrentTenantId } from "@/core/request-context";
import { listDevices } from "@/core/devices";
import { listAuditEvents, type AuditEvent } from "@/core/audit";
import { BUDGET_KINDS, budgetLimitFor, readBudgetUsage } from "@/core/budgets";
import { listApprovalIndex } from "@/core/approvals";
import { listProposalEntries } from "@/core/brain-proposals";
import { assistantState, countToday, utcMidnight } from "@/core/assistant-activity";
import { overviewDeviceName } from "@/core/device-label";
import { toMsg } from "@/core/error-utils";

/** Audit events read per assistant (newest first): enough for a busy day. */
const EVENTS_PER_DEVICE = 500;

async function getHandler(): Promise<Response> {
  if (getCurrentTenantId() !== null) {
    return NextResponse.json({ error: "root_only" }, { status: 403 });
  }
  const errors: string[] = [];
  const now = Date.now();
  const since = utcMidnight(now);
  try {
    const rows = (await listDevices()).filter(
      (r) => r.access === "assist" && !r.label.includes("(revoked")
    );
    const [approvals, proposals] = await Promise.all([
      rows.length
        ? listApprovalIndex().catch((err: unknown) => {
            errors.push(`approvals: ${toMsg(err)}`);
            return [];
          })
        : Promise.resolve([]),
      rows.length
        ? listProposalEntries().catch((err: unknown) => {
            errors.push(`proposals: ${toMsg(err)}`);
            return [];
          })
        : Promise.resolve([]),
    ]);
    const assistants = await Promise.all(
      rows.map(async (row) => {
        const id = row.deviceId ?? row.tokenId;
        const [events, used] = await Promise.all([
          listAuditEvents({ deviceId: id, limit: EVENTS_PER_DEVICE }).catch((err: unknown) => {
            errors.push(`audit: ${toMsg(err)}`);
            return [] as AuditEvent[];
          }),
          readBudgetUsage(id),
        ]);
        const lastCallAt = events.find((e) => e.kind === "tool_call")?.at ?? null;
        return {
          id,
          name: overviewDeviceName(row.label, id),
          state: assistantState(row, lastCallAt, now),
          lastCallAt,
          today: countToday(events, since),
          waiting: {
            approvals: approvals.filter(
              (a) => a.deviceId === id && a.status === "pending" && a.expiresAt > now
            ).length,
            proposals: proposals.filter(
              (p) => p.proposal.author.deviceId === id && p.decision === null
            ).length,
          },
          budget: BUDGET_KINDS.map((kind) => ({
            kind,
            used: used[kind],
            limit: budgetLimitFor("assist", row.budgets, kind),
          })),
        };
      })
    );
    return NextResponse.json({ assistants, errors }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: "assistants_unavailable", message: toMsg(err) },
      { status: 503 }
    );
  }
}

export const GET = withAdminAuth(getHandler);
