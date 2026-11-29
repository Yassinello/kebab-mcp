/**
 * U1 (UX audit 2026-11) — GET /api/admin/inbox/summary: how many things wait
 * for the owner, for the badge of the Inbox navigation item and the
 * document title.
 *
 * → { approvals, proposals, total }
 *
 *   - approvals: outgoing-action previews still waiting for a decision
 *     (root scope only: the approval index lives in the root namespace;
 *     a tenant-scoped admin gets 0, as the approvals route refuses them);
 *   - proposals: brain proposals (profile, fact, skill) still pending.
 *
 * Counts only — no tool name, no device, no content.
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import { getCurrentTenantId } from "@/core/request-context";
import { listApprovalIndex } from "@/core/approvals";
import { listProposalEntries, statusOf } from "@/core/brain-proposals";

async function countApprovals(): Promise<number> {
  if (getCurrentTenantId() !== null) return 0;
  try {
    return (await listApprovalIndex()).filter((e) => e.status === "pending").length;
  } catch {
    // silent-swallow-ok: a badge must never break the dashboard; 0 is shown.
    return 0;
  }
}

async function countProposals(): Promise<number> {
  try {
    return (await listProposalEntries()).filter((e) => statusOf(e) === "pending").length;
  } catch {
    // silent-swallow-ok: a badge must never break the dashboard; 0 is shown.
    return 0;
  }
}

async function getHandler(): Promise<Response> {
  const [approvals, proposals] = await Promise.all([countApprovals(), countProposals()]);
  return NextResponse.json(
    { approvals, proposals, total: approvals + proposals },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export const GET = withAdminAuth(getHandler);
