/**
 * POST /api/admin/sign-out — sign the owner out of this browser (redesign
 * 2026-11: "Sign out" in the owner menu of the sidebar).
 *
 * Expires both admin cookies (`clearAdminCookies`: the modern and the
 * legacy name). The token itself stays valid; the next visit to /config
 * shows the sign-in page. Admin-authed (with the CSRF check), so another
 * site cannot sign the owner out.
 */
import { withAdminAuth } from "@/core/with-admin-auth";
import { clearAdminCookies } from "@/core/auth";

async function postHandler(): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "no-store" });
  clearAdminCookies(headers);
  return Response.json({ ok: true }, { headers });
}

export const POST = withAdminAuth(postHandler);
