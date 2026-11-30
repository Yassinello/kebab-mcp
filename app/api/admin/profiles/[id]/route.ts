/**
 * PRF-09 (profiles spec §6.3) — /api/admin/profiles/[id].
 *
 * GET    → { profile, clients: ClientRef[], contextDocs: { name, exists }[] }
 * PATCH  partial profile (minus id, origin, dates; `rules` replaces the whole
 *        map; `mode` resets rules and the mode's defaults) → { profile },
 *        validated (§1.5) and mirrored on every bound client (§4.5).
 * DELETE → 204 | 409 { error: "profile_in_use", clients } | 409 { error:
 *        "default_profile" } | 404.
 * Writes: browser session only (PRF-07: 403 with a key in a header).
 */
import { NextResponse } from "next/server";
import {
  authStep,
  browserSessionStep,
  composeRequestPipeline,
  rehydrateStep,
  type PipelineContext,
} from "@/core/pipeline";
import { withAdminAuth } from "@/core/with-admin-auth";
import {
  BrainProfileError,
  deleteBrainProfile,
  getBrainProfile,
  updateBrainProfile,
  type BrainProfilePatch,
} from "@/core/brain-profiles";
import { runBrainProfilesMigration } from "@/core/brain-profiles-migration";
import { clientsOf } from "@/core/brain-profiles-admin";
import {
  profileError,
  profileErrorResponse,
  profileIdParam,
  readJsonObject,
  rootOnlyRefusal,
} from "@/core/brain-profiles-http";
import { DEFAULT_PROFILE, profileExists } from "@/core/profiles";

async function getHandler(ctx: PipelineContext): Promise<Response> {
  const refused = rootOnlyRefusal();
  if (refused) return refused;
  await runBrainProfilesMigration();
  const id = await profileIdParam(ctx.routeParams);
  const profile = await getBrainProfile(id);
  if (!profile) return profileError("not_found", `No profile "${id}".`, 404);
  const contextDocs = await Promise.all(
    profile.contextDocs.map(async (name) => ({
      name,
      exists: name === DEFAULT_PROFILE || (await profileExists(name)),
    }))
  );
  return NextResponse.json({ profile, clients: await clientsOf(id), contextDocs });
}

async function patchHandler(ctx: PipelineContext): Promise<Response> {
  const refused = rootOnlyRefusal();
  if (refused) return refused;
  const body = await readJsonObject(ctx.request);
  if (!body) return profileError("invalid_json", "Send the changes as a JSON object.", 400);
  await runBrainProfilesMigration();
  try {
    const profile = await updateBrainProfile(
      await profileIdParam(ctx.routeParams),
      body as BrainProfilePatch
    );
    return NextResponse.json({ profile });
  } catch (err) {
    return profileErrorResponse(err);
  }
}

async function deleteHandler(ctx: PipelineContext): Promise<Response> {
  const refused = rootOnlyRefusal();
  if (refused) return refused;
  await runBrainProfilesMigration();
  const id = await profileIdParam(ctx.routeParams);
  try {
    await deleteBrainProfile(id);
    return new Response(null, { status: 204 });
  } catch (err) {
    if (err instanceof BrainProfileError && err.code === "profile_in_use") {
      return NextResponse.json(
        { error: err.code, message: err.message, clients: await clientsOf(id) },
        { status: 409 }
      );
    }
    return profileErrorResponse(err);
  }
}

const writeSteps = [rehydrateStep, browserSessionStep, authStep("admin")];

export const GET = withAdminAuth(getHandler);
export const PATCH = composeRequestPipeline(writeSteps, patchHandler);
export const DELETE = composeRequestPipeline(writeSteps, deleteHandler);
