import { NextResponse } from "next/server";
import {
  getOrCreateClaim,
  isFirstRunMode,
  isBootstrapActive,
  FIRST_RUN_COOKIE_NAME,
  CLAIM_TTL_MS,
} from "@/core/first-run";
import { SigningSecretUnavailableError, getSigningSecret } from "@/core/signing-secret";
import {
  composeRequestPipeline,
  rehydrateStep,
  rateLimitStep,
  type PipelineContext,
} from "@/core/pipeline";
import { getConfig } from "@/core/config-facade";
import { readClaimCookie } from "@/core/first-run/claim";
import { checkSetupProof, SETUP_FAILURE_WINDOW_SECONDS } from "@/core/first-run/setup-proof";

/**
 * A-03 (2026-11 audit): a NEW claim needs a setup proof — the host's
 * KEBAB_SETUP_TOKEN (12 characters or more), or else the setup code this
 * instance printed to its runtime log (src/core/first-run/setup-proof.ts).
 * The proof comes in the `x-kebab-setup-token` header only (the welcome
 * page asks for it). Wrong proofs are counted instance-wide: past the
 * budget, every proof is refused (429) until the window ends.
 * Requests that already carry a valid claim cookie are unaffected.
 */
async function setupProofRejection(request: Request): Promise<Response | null> {
  const proof = await checkSetupProof(request);
  if (proof.ok) return null;
  const error = proof.locked
    ? "Too many wrong setup attempts on this instance. Wait 15 minutes, then try again."
    : proof.source === "env"
      ? "Enter the setup password set in KEBAB_SETUP_TOKEN to claim this instance."
      : "Enter the setup code printed in this instance's logs to claim it.";
  return NextResponse.json(
    {
      status: "setup-token-required",
      source: proof.source,
      ...(proof.locked ? { locked: true } : {}),
      ...(proof.setupTokenTooShort ? { setupTokenTooShort: true } : {}),
      error,
    },
    proof.locked
      ? { status: 429, headers: { "Retry-After": String(SETUP_FAILURE_WINDOW_SECONDS) } }
      : { status: 401 }
  );
}

/**
 * POST /api/welcome/claim
 *
 * Returns one of:
 *   { status: "already-initialized" } — instance has a permanent token
 *   { status: "claimer", isNew: false }
 *   { status: "new", isNew: true } (sets cookie)
 *   { status: "claimed-by-other" }
 *   { status: "setup-token-required", source: "env" | "log" } (401; 429 + locked)
 *
 * v0.11 Phase 41: pipeline provides rehydrate + IP-keyed rate-limit.
 * PIPE-04 rate-limit scope: 10/min/IP, always on (anonymous endpoint that
 * writes to storage — whatever MYMCP_RATE_LIMIT_ENABLED says). Closes the
 * claim-spam surface explicitly called out in POST-V0.10-AUDIT §B.2.
 */
async function welcomeClaimHandler(ctx: PipelineContext): Promise<Response> {
  const request = ctx.request;

  if (!isFirstRunMode() && !isBootstrapActive()) {
    return NextResponse.json({ status: "already-initialized" });
  }

  let result;
  try {
    // SEC-05 first: a deploy without a durable secret cannot hold a claim,
    // whatever proof the visitor has.
    await getSigningSecret();
    if ((await readClaimCookie(request)) === null) {
      const rejection = await setupProofRejection(request);
      if (rejection) return rejection;
    }
    result = await getOrCreateClaim(request);
  } catch (err) {
    // SEC-05: refuse to mint claims on deploys without a durable secret.
    if (err instanceof SigningSecretUnavailableError) {
      return NextResponse.json(
        {
          status: "signing_secret_unavailable",
          error: "signing_secret_unavailable",
          message: err.message,
          hint: "Set UPSTASH_REDIS_REST_URL (Upstash) or, for local dev, MYMCP_ALLOW_EPHEMERAL_SECRET=1. See docs/SECURITY-ADVISORIES.md#sec-05.",
        },
        { status: 503 }
      );
    }
    throw err;
  }

  if (!result.isClaimer) {
    return NextResponse.json({ status: "claimed-by-other" }, { status: 423 });
  }

  const status = result.isNewClaim ? "new" : "claimer";
  const res = NextResponse.json({ status, isNew: result.isNewClaim });

  if (result.cookieToSet) {
    // Secure cookie. Marked HttpOnly so the token claim can't be read from JS.
    const secureFlag = getConfig("VERCEL") === "1" ? "; Secure" : "";
    res.headers.set(
      "set-cookie",
      `${FIRST_RUN_COOKIE_NAME}=${encodeURIComponent(result.cookieToSet)}; Path=/; HttpOnly; SameSite=Strict${secureFlag}; Max-Age=${Math.floor(CLAIM_TTL_MS / 1000)}`
    );
  }

  return res;
}

export const POST = composeRequestPipeline(
  [rehydrateStep, rateLimitStep({ scope: "claim", keyFrom: "ip", limit: 10, alwaysOn: true })],
  welcomeClaimHandler
);
