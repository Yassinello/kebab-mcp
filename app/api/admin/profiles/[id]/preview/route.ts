/**
 * Profiles spec §6.2 "Instructions" — GET /api/admin/profiles/[id]/preview
 * → { roleLine: string | null, context: string }: what a client of this
 * profile reads at the start of a conversation (the role line of MCP
 * `initialize.instructions`, then the `my_context` output), from the saved
 * profile. Read-only.
 */
import { NextResponse } from "next/server";
import type { PipelineContext } from "@/core/pipeline";
import { withAdminAuth } from "@/core/with-admin-auth";
import { getBrainProfile } from "@/core/brain-profiles";
import { callerMetaForProfile, runWithCallerMeta } from "@/core/token-scope";
import { profileRoleLine } from "@/core/profile-role";
import { handleMyContext } from "@/connectors/context/tools/my-context";
import {
  profileError,
  profileErrorResponse,
  profileIdParam,
  rootOnlyRefusal,
} from "@/core/brain-profiles-http";

async function getHandler(ctx: PipelineContext): Promise<Response> {
  const refused = rootOnlyRefusal();
  if (refused) return refused;
  const id = await profileIdParam(ctx.routeParams);
  try {
    const profile = await getBrainProfile(id);
    if (!profile) return profileError("not_found", `No profile "${id}".`, 404);
    const meta = callerMetaForProfile(profile);
    const roleLine = await profileRoleLine(meta);
    const result = await runWithCallerMeta(meta, () => handleMyContext());
    const context = result.content
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("\n")
      .trim();
    return NextResponse.json({ roleLine, context });
  } catch (err) {
    return profileErrorResponse(err);
  }
}

export const GET = withAdminAuth(getHandler);
