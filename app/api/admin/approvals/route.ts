/**
 * AGT-07 — GET /api/admin/approvals: the approval index for the Approvals
 * tab (admin, root scope only).
 *
 * → { pending: [entry + approvalUrl], history: [entry] }
 *
 * An entry is METADATA only (tool, device, tenant, dates, status — never
 * the message text, src/core/approvals.ts). The signed decision link of a
 * pending preview is built here, for the owner: an agent never receives it
 * for a transport-gated tool (AGT-02). Deciding still happens on
 * /approve/<id>, behind the browser-session pipeline of
 * POST /api/approvals/<id>.
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import { getCurrentTenantId } from "@/core/request-context";
import { buildApprovalUrl, listApprovalIndex } from "@/core/approvals";
import { toMsg } from "@/core/error-utils";

async function getHandler(): Promise<Response> {
  if (getCurrentTenantId() !== null) {
    return NextResponse.json({ error: "root_only" }, { status: 403 });
  }
  try {
    const entries = await listApprovalIndex();
    const pending = await Promise.all(
      entries
        .filter((e) => e.status === "pending" || e.status === "approved")
        .map(async (e) => ({ ...e, approvalUrl: await buildApprovalUrl(e.id, e.tenant) }))
    );
    const history = entries.filter((e) => e.status !== "pending" && e.status !== "approved");
    return NextResponse.json({ pending, history }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: "approvals_unavailable", message: toMsg(err) },
      { status: 503 }
    );
  }
}

export const GET = withAdminAuth(getHandler);
