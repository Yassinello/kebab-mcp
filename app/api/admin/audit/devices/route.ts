/**
 * AGT-07 — GET /api/admin/audit/devices?deviceId=&limit=: the audit trail
 * of the devices (admin, root scope only), newest first.
 *
 * → { events: AuditEvent[] }
 *
 * An event holds the tool, its effect, the outcome and a target without
 * content (vault path, hostname, preview or proposal id) — never the
 * arguments or a message text (src/core/audit.ts). `deviceId` limits the
 * list to one device; `limit` defaults to 200 (max 1000).
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import type { PipelineContext } from "@/core/pipeline/types";
import { getCurrentTenantId } from "@/core/request-context";
import { listAuditEvents } from "@/core/audit";
import { toMsg } from "@/core/error-utils";

const DEVICE_RE = /^[A-Za-z0-9_-]{1,64}$/;

async function getHandler(ctx: PipelineContext): Promise<Response> {
  if (getCurrentTenantId() !== null) {
    return NextResponse.json({ error: "root_only" }, { status: 403 });
  }
  const url = new URL(ctx.request.url);
  const deviceId = url.searchParams.get("deviceId");
  if (deviceId !== null && !DEVICE_RE.test(deviceId)) {
    return NextResponse.json({ error: "invalid_device" }, { status: 400 });
  }
  const rawLimit = Number(url.searchParams.get("limit") ?? "200");
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(1000, Math.floor(rawLimit))) : 200;
  try {
    const events = await listAuditEvents({ ...(deviceId ? { deviceId } : {}), limit });
    return NextResponse.json({ events }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: "audit_unavailable", message: toMsg(err) }, { status: 503 });
  }
}

export const GET = withAdminAuth(getHandler);
