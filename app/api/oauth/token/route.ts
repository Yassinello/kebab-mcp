import { composeRequestPipeline, rehydrateStep, rateLimitStep } from "@/core/pipeline";
import type { PipelineContext } from "@/core/pipeline";
import { OAuthError, exchangeCode, refreshTokens } from "@/core/oauth";
import { jsonResponse, oauthErrorResponse, preflight, readForm } from "@/core/oauth-http";
import { checkRateLimit } from "@/core/rate-limit";

/** Token requests per minute for one client_id (every address together). */
const CLIENT_LIMIT_PER_MIN = 120;

/** OAU-07 — token endpoint (authorization_code with PKCE, refresh_token). */
async function postHandler(ctx: PipelineContext): Promise<Response> {
  try {
    const form = await readForm(ctx.request);
    const grant = form.get("grant_type");
    const clientId = form.get("client_id") ?? "";
    if (!clientId) throw new OAuthError("invalid_client", "client_id is required", 401);
    // A-05 (2026-11 audit): a second budget per client_id, on top of the
    // per-IP one, so callers that share an address (or an unknown one) do
    // not all draw from a single bucket, and one client is bounded across
    // addresses.
    const perClient = await checkRateLimit(`oauth-client:${clientId}`, {
      scope: "oauth-token-client",
      limit: CLIENT_LIMIT_PER_MIN,
    });
    if (!perClient.allowed) {
      return new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(Math.max(1, Math.ceil((perClient.resetAt - Date.now()) / 1000))),
          "X-RateLimit-Remaining": "0",
        },
      });
    }
    if (grant === "authorization_code") {
      const code = form.get("code");
      const redirectUri = form.get("redirect_uri");
      const verifier = form.get("code_verifier");
      if (!code || !redirectUri || !verifier) {
        throw new OAuthError(
          "invalid_request",
          "code, redirect_uri and code_verifier are required"
        );
      }
      return jsonResponse(
        await exchangeCode({
          code,
          client_id: clientId,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          resource: form.get("resource") ?? undefined,
        })
      );
    }
    if (grant === "refresh_token") {
      const rt = form.get("refresh_token");
      if (!rt) throw new OAuthError("invalid_request", "refresh_token is required");
      return jsonResponse(await refreshTokens({ refresh_token: rt, client_id: clientId }));
    }
    return jsonResponse(
      { error: "unsupported_grant_type", error_description: "unsupported grant_type" },
      400
    );
  } catch (err) {
    return oauthErrorResponse(err);
  }
}

export const POST = composeRequestPipeline(
  [
    rehydrateStep,
    rateLimitStep({ scope: "oauth-token", keyFrom: "ip", limit: 60, alwaysOn: true }),
  ],
  postHandler
);

export function OPTIONS(): Response {
  return preflight();
}
