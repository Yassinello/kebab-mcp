/**
 * AGT-07 — GET /api/admin/approvals: the approval index for the Approvals
 * tab (admin, root scope only).
 *
 * → { pending: [entry + approvalUrl + preview?], history: [entry] }
 *
 * An entry is METADATA only (tool, device, tenant, dates, status — never
 * the message text, src/core/approvals.ts). The signed decision link of a
 * pending preview is built here, for the owner: an agent never receives it
 * for a transport-gated tool (AGT-02). Deciding still happens behind the
 * browser-session pipeline of POST /api/approvals/<id> (from /approve/<id>
 * or the Inbox card, both with the link signature).
 *
 * U1 / Inbox (UX audit 2026-11): a PENDING entry also carries `preview` —
 * the recipient and the exact text the owner is asked to approve, read from
 * the preview record itself (what /approve/<id> shows to the same admin).
 * It is absent once the preview is gone (expired, rejected, consumed).
 * History entries never carry it.
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import { getCurrentTenantId, runWithTenant } from "@/core/request-context";
import {
  buildApprovalUrl,
  getPreview,
  listApprovalIndex,
  type ApprovalIndexEntry,
} from "@/core/approvals";
import { toMsg } from "@/core/error-utils";

/** What the owner is asked to approve, from the preview record (or null). */
async function previewOf(
  e: ApprovalIndexEntry
): Promise<{ account: string | null; recipient: string; text: string | null } | null> {
  try {
    const read = () => getPreview(e.id);
    const rec = await (e.tenant ? runWithTenant(e.tenant, read) : read());
    if (!rec) return null;
    const { account, recipient, text } = rec.summary;
    return { account, recipient, text };
  } catch {
    // silent-swallow-ok: the card falls back to the decision link.
    return null;
  }
}

async function getHandler(): Promise<Response> {
  if (getCurrentTenantId() !== null) {
    return NextResponse.json({ error: "root_only" }, { status: 403 });
  }
  try {
    const entries = await listApprovalIndex();
    const pending = await Promise.all(
      entries
        .filter((e) => e.status === "pending" || e.status === "approved")
        .map(async (e) => {
          const preview = e.status === "pending" ? await previewOf(e) : null;
          return {
            ...e,
            approvalUrl: await buildApprovalUrl(e.id, e.tenant),
            ...(preview ? { preview } : {}),
          };
        })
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
