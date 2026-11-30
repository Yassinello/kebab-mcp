import { NextResponse } from "next/server";
import {
  authStep,
  browserSessionStep,
  composeRequestPipeline,
  rehydrateStep,
  type PipelineContext,
} from "@/core/pipeline";
import {
  OAuthError,
  issueCode,
  newOAuthDeviceId,
  publicOrigin,
  readAuthorizeParams,
  validateAuthorize,
} from "@/core/oauth";
import { findOAuthDeviceByClientId, isBrainProfileId } from "@/core/devices";
import { getBrainProfile } from "@/core/brain-profiles";
import { getCurrentTenantId } from "@/core/request-context";

interface DecisionBody {
  query?: unknown;
  decision?: unknown;
  /** PRF-11: the profile the client will use (required to approve). */
  profileId?: unknown;
  /** Legacy consent fields, ignored since profiles v3 (PRF-11). */
  label?: unknown;
  skillTags?: unknown;
  profile?: unknown;
  /** Audit 2026-11: "read" | "memory" | "full". */
  access?: unknown;
  /** Legacy consent form: true = "full". */
  writeAllowed?: unknown;
}

function withParams(base: string, params: Record<string, string | undefined>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

/**
 * Kebab House phase 1 (OAU-06) — the owner's decision on an authorization
 * request. Returns the URL the browser must navigate to (code or
 * access_denied, with state + iss).
 *
 * Audit 2026-11: only the dashboard cookie session of a same-origin browser
 * request is accepted (browserSessionStep) — a client holding the admin key
 * cannot approve itself. The device is created (or the client's existing
 * device reused) when the code is exchanged, not here.
 *
 * PRF-11 (profiles v3): approving names the profile the client uses
 * (`profileId`, required: absent or unknown ⇒ 400); the client is bound to
 * it on exchange. Label, skill tags, profile and access of older consent
 * forms are ignored.
 */
async function postHandler(ctx: PipelineContext): Promise<Response> {
  if (getCurrentTenantId() !== null) {
    return NextResponse.json(
      { message: "OAuth is only available on the root instance." },
      { status: 403 }
    );
  }
  let body: DecisionBody;
  try {
    body = (await ctx.request.json()) as DecisionBody;
  } catch {
    return NextResponse.json({ message: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body.query !== "string") {
    return NextResponse.json({ message: "Missing authorization request" }, { status: 400 });
  }
  const origin = publicOrigin(ctx.request);
  let v;
  try {
    v = await validateAuthorize(readAuthorizeParams(new URLSearchParams(body.query)), origin);
  } catch (err) {
    const message = err instanceof OAuthError ? err.message : "Invalid authorization request";
    return NextResponse.json({ message }, { status: 400 });
  }

  if (body.decision !== "approve") {
    return NextResponse.json({
      redirect: withParams(v.redirect_uri, {
        error: "access_denied",
        error_description: "The owner denied the request",
        state: v.state,
        iss: origin,
      }),
    });
  }

  const profile = isBrainProfileId(body.profileId) ? await getBrainProfile(body.profileId) : null;
  if (!profile) {
    return NextResponse.json(
      {
        error: "invalid_profile",
        message: "Choose the profile this client will use.",
      },
      { status: 400 }
    );
  }
  const existing = await findOAuthDeviceByClientId(v.client.client_id);
  const code = await issueCode(v, existing?.id ?? newOAuthDeviceId(), {
    label: v.client.client_name,
    clientName: v.client.client_name,
    skillTags: null,
    profile: null,
    access: profile.mode,
    profileId: profile.id,
  });
  return NextResponse.json({
    redirect: withParams(v.redirect_uri, { code, state: v.state, iss: origin }),
  });
}

export const POST = composeRequestPipeline(
  [rehydrateStep, browserSessionStep, authStep("admin")],
  postHandler
);
