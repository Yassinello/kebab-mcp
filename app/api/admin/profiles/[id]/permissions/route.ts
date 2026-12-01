/**
 * PRF-09 (profiles spec §6.3) — GET /api/admin/profiles/[id]/permissions:
 * the permission grid → { approvalMode, groups: PermissionConnector[] }:
 * every connector with its read-only and write tools, tagged with where the
 * dashboard shows it — Your brain, Connectors or Doggybrain
 * (src/core/brain-profiles-admin.ts).
 */
import { NextResponse } from "next/server";
import type { PipelineContext } from "@/core/pipeline";
import { withAdminAuth } from "@/core/with-admin-auth";
import { getBrainProfile } from "@/core/brain-profiles";
import { approvalModeOrConfirm, permissionGrid } from "@/core/brain-profiles-admin";
import { profileError, profileIdParam, rootOnlyRefusal } from "@/core/brain-profiles-http";

async function getHandler(ctx: PipelineContext): Promise<Response> {
  const refused = rootOnlyRefusal();
  if (refused) return refused;
  const id = await profileIdParam(ctx.routeParams);
  const profile = await getBrainProfile(id);
  if (!profile) return profileError("not_found", `No profile "${id}".`, 404);
  return NextResponse.json({
    approvalMode: approvalModeOrConfirm(),
    groups: await permissionGrid(profile),
  });
}

export const GET = withAdminAuth(getHandler);
