/**
 * PRF-09 (profiles spec §6.3) — POST /api/admin/profiles/[id]/diff
 * { patch } → { clients: [{ client: ClientRef, changes: [{ tool, from, to }] }],
 * changes } — what each client of the profile would gain and lose with this
 * draft (validated like a PATCH; nothing is written).
 */
import { NextResponse } from "next/server";
import type { PipelineContext } from "@/core/pipeline";
import { withAdminAuth } from "@/core/with-admin-auth";
import { previewBrainProfileUpdate, type BrainProfilePatch } from "@/core/brain-profiles";
import { clientsOf, profileDiff } from "@/core/brain-profiles-admin";
import {
  profileError,
  profileErrorResponse,
  profileIdParam,
  readJsonObject,
  rootOnlyRefusal,
} from "@/core/brain-profiles-http";

async function postHandler(ctx: PipelineContext): Promise<Response> {
  const refused = rootOnlyRefusal();
  if (refused) return refused;
  const body = await readJsonObject(ctx.request);
  const patch = body?.patch;
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return profileError("invalid_patch", "Send { patch: { …changes } }.", 400);
  }
  const id = await profileIdParam(ctx.routeParams);
  try {
    const { before, after } = await previewBrainProfileUpdate(id, patch as BrainProfilePatch);
    const changes = await profileDiff(before, after);
    const clients = await clientsOf(id);
    return NextResponse.json({
      clients: clients.map((client) => ({ client, changes })),
      changes,
    });
  } catch (err) {
    return profileErrorResponse(err);
  }
}

export const POST = withAdminAuth(postHandler);
