/**
 * PRF-09 (profiles spec §6.3) — /api/admin/profiles.
 *
 * GET  → { profiles: ProfileSummary[], approvalMode, defaultProfileId }
 *        (src/core/brain-profiles-admin.ts), after a migration pass (PRF-08).
 * POST { name, mode, role?, ...settings } → 201 { profile } — the mode's
 *        defaults unless given. Browser session only (PRF-07: 403 with a key
 *        in a header).
 */
import { NextResponse } from "next/server";
import {
  authStep,
  browserSessionStep,
  composeRequestPipeline,
  rehydrateStep,
} from "@/core/pipeline";
import { withAdminAuth } from "@/core/with-admin-auth";
import {
  DEFAULT_BRAIN_PROFILE_ID,
  createBrainProfile,
  listBrainProfiles,
  readPatch,
  type CreateBrainProfileInput,
} from "@/core/brain-profiles";
import { runBrainProfilesMigration } from "@/core/brain-profiles-migration";
import { approvalModeOrConfirm, clientsByProfile, summaryOf } from "@/core/brain-profiles-admin";
import {
  profileErrorResponse,
  readJsonObject,
  profileError,
  rootOnlyRefusal,
} from "@/core/brain-profiles-http";
import type { PipelineContext } from "@/core/pipeline";

async function getHandler(): Promise<Response> {
  const refused = rootOnlyRefusal();
  if (refused) return refused;
  await runBrainProfilesMigration();
  const [profiles, clients] = await Promise.all([listBrainProfiles(), clientsByProfile()]);
  return NextResponse.json({
    profiles: await Promise.all(profiles.map((p) => summaryOf(p, clients.get(p.id) ?? []))),
    approvalMode: approvalModeOrConfirm(),
    defaultProfileId: DEFAULT_BRAIN_PROFILE_ID,
  });
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  const refused = rootOnlyRefusal();
  if (refused) return refused;
  const body = await readJsonObject(ctx.request);
  if (!body) return profileError("invalid_json", "Send the profile as a JSON object.", 400);
  await runBrainProfilesMigration();
  try {
    const profile = await createBrainProfile(readPatch(body) as CreateBrainProfileInput);
    return NextResponse.json({ profile }, { status: 201 });
  } catch (err) {
    return profileErrorResponse(err);
  }
}

export const GET = withAdminAuth(getHandler);
export const POST = composeRequestPipeline(
  [rehydrateStep, browserSessionStep, authStep("admin")],
  postHandler
);
