/**
 * Phase 52 / DEV-04 — /api/welcome/device-claim.
 *
 * The second-device mini-welcome endpoint. A caller presents the
 * HMAC-signed invite token (minted via /api/admin/devices { action:
 * 'invite' }) and, on a valid + unexpired + unconsumed invite:
 *
 *   1. Consumes the nonce atomically via kv.setIfNotExists.
 *   2. Mints a fresh MANAGED device token (AGT-04: recognisable prefix).
 *   3. Writes the device entry FIRST — label, the access level carried by
 *      the invite (default "memory"), `managed: true`. If that write fails
 *      the claim fails and no token is activated.
 *   4. Only then appends the new token to MCP_AUTH_TOKEN's comma-list via
 *      the Phase 48 env-store facade.
 *   5. PRF-11: when the invite names a profile, binds the device to it
 *      (bindDeviceToProfile: AGT-05 check and mirror). The device is
 *      created at the profile's current mode; a profile gone since the
 *      invite, or a failed bind, revokes the device (no unbound key left).
 *   6. Returns the minted token in the response body — once, never
 *      re-fetchable.
 *
 * No admin auth: the HMAC-signed URL IS the auth. Rate-limited per IP
 * so an attacker with a leaked signed URL cannot mint millions of
 * tokens against the comma-list. Opt-in via the rate-limit env flag.
 *
 * Error mapping:
 *   - 400: malformed body / missing token
 *   - 410: expired invite
 *   - 409: nonce already consumed (replay)
 *   - 401: signature mismatch / wrong intent
 *   - 422: the invite's profile no longer exists or cannot be bound
 *          (`profile_unavailable`, PRF-11)
 *   - 503: getSigningSecret refusal (SEC-05)
 *   - 500: the device entry or the env list could not be written
 */

import { NextResponse } from "next/server";
import {
  composeRequestPipeline,
  rehydrateStep,
  rateLimitStep,
  type PipelineContext,
} from "@/core/pipeline";
import { verifyDeviceInvite, consumeDeviceInvite } from "@/core/device-invite";
import { SigningSecretUnavailableError } from "@/core/signing-secret";
import {
  AdminTokenAssistError,
  createManagedDevice,
  deleteDevice,
  isSelectableAccessLevel,
} from "@/core/devices";
import { BrainProfileError, bindDeviceToProfile, getBrainProfile } from "@/core/brain-profiles";
import { toMsg } from "@/core/error-utils";

interface ClaimBody {
  token?: string;
}

async function deviceClaimHandler(ctx: PipelineContext): Promise<Response> {
  let body: ClaimBody;
  try {
    body = (await ctx.request.json()) as ClaimBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const urlToken = typeof body.token === "string" ? body.token.trim() : "";
  if (!urlToken) {
    return NextResponse.json({ error: "missing_token" }, { status: 400 });
  }

  // Verify HMAC + expiry + intent.
  let verifyResult;
  try {
    verifyResult = await verifyDeviceInvite(urlToken);
  } catch (err) {
    if (err instanceof SigningSecretUnavailableError) {
      return NextResponse.json(
        {
          error: "signing_secret_unavailable",
          message: err.message,
          hint: "Set UPSTASH_REDIS_REST_URL (Upstash). See docs/SECURITY-ADVISORIES.md#sec-05.",
        },
        { status: 503 }
      );
    }
    throw err;
  }

  if (!verifyResult.ok) {
    switch (verifyResult.reason) {
      case "expired":
        return NextResponse.json({ error: "expired" }, { status: 410 });
      case "bad_signature":
      case "wrong_intent":
        return NextResponse.json({ error: "unauthorized" }, { status: 401 });
      case "malformed":
      default:
        return NextResponse.json({ error: "malformed_token" }, { status: 400 });
    }
  }

  const { payload } = verifyResult;

  // Atomic nonce consumption. Second caller with the same token → 409.
  const won = await consumeDeviceInvite(payload.nonce, payload.label, payload.expiresAt);
  if (!won) {
    return NextResponse.json({ error: "already_consumed" }, { status: 409 });
  }

  // PRF-11: an invite for a profile creates a device bound to it.
  let profile: Awaited<ReturnType<typeof getBrainProfile>> = null;
  if (payload.profileId !== undefined) {
    profile =
      typeof payload.profileId === "string"
        ? await getBrainProfile(payload.profileId).catch(() => null)
        : null;
    if (!profile) return profileUnavailable();
  }

  // AGT-04: the device is managed and gets the explicit level the owner
  // chose when minting the invite ("memory" for an invite without one), or
  // the mode of its profile. Its entry is written BEFORE the token joins
  // MCP_AUTH_TOKEN; a failed entry write fails the claim and activates nothing.
  const access = profile
    ? profile.mode
    : isSelectableAccessLevel(payload.access)
      ? payload.access
      : "memory";
  let created: { token: string; tokenId: string };
  try {
    created = await createManagedDevice({ label: payload.label, access });
  } catch (err) {
    if (profile && err instanceof AdminTokenAssistError) return profileUnavailable(err.message);
    // Env-store writes are best-effort on Vercel (requires VERCEL_TOKEN);
    // surface the error so the operator can retry with a new invite.
    return NextResponse.json(
      { error: "device_create_failed", message: toMsg(err) },
      { status: 500 }
    );
  }
  if (profile) {
    try {
      await bindDeviceToProfile(created.tokenId, profile.id);
    } catch (err) {
      // No unbound key left behind: the device is revoked.
      await deleteDevice(created.tokenId, created.token).catch(() => undefined);
      if (err instanceof BrainProfileError) return profileUnavailable(err.message);
      return NextResponse.json(
        { error: "device_create_failed", message: toMsg(err) },
        { status: 500 }
      );
    }
  }
  return NextResponse.json({
    token: created.token,
    tokenId: created.tokenId,
    label: payload.label,
    access,
    profileId: profile ? profile.id : null,
  });
}

/** PRF-11: the invite's profile is gone or refuses this device (422). */
function profileUnavailable(detail?: string): Response {
  return NextResponse.json(
    {
      error: "profile_unavailable",
      message: `The profile this invite was made for cannot be used${
        detail ? `: ${detail}` : " any more"
      }. Ask the operator for a fresh invite.`,
    },
    { status: 422 }
  );
}

export const POST = composeRequestPipeline(
  [rehydrateStep, rateLimitStep({ scope: "welcome-device-claim", keyFrom: "ip", limit: 5 })],
  deviceClaimHandler
);
