import { composeRequestPipeline, rehydrateStep, rateLimitStep } from "@/core/pipeline";
import type { PipelineContext } from "@/core/pipeline";
import { OAuthError, exchangeCode, refreshTokens } from "@/core/oauth";
import { jsonResponse, oauthErrorResponse, preflight, readForm } from "@/core/oauth-http";
import { checkRateLimit, peekRateLimit } from "@/core/rate-limit";

/** Grants issued per minute to one client_id (every address together). */
const CLIENT_LIMIT_PER_MIN = 120;
const CLIENT_BUDGET = { scope: "oauth-token-client", limit: CLIENT_LIMIT_PER_MIN } as const;

function rateLimited(resetAt: number): Response {
  return new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
    status: 429,
    headers: {
      "Content-Type": "application/json",
      "Retry-After": String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))),
      "X-RateLimit-Remaining": "0",
    },
  });
}

/**
 * A-05 (2026-11 audit) + 2026-12 review: a second budget per client_id, on
 * top of the per-IP one, bounds one client across addresses. It is charged
 * only for a grant that succeeded: a client_id is public, so charging every
 * request would let anyone exhaust a real client's budget with requests
 * that fail. Failed grants stay bounded by the per-IP limit. The budget is
 * checked before the grant (without charging) so a client over it is
 * refused before its code or refresh token is consumed.
 */
async function issue(clientId: string, grant: () => Promise<unknown>): Promise<Response> {
  const before = await peekRateLimit(`oauth-client:${clientId}`, CLIENT_BUDGET);
  if (!before.allowed) return rateLimited(before.resetAt);
  const tokens = await grant();
  await checkRateLimit(`oauth-client:${clientId}`, CLIENT_BUDGET);
  return jsonResponse(tokens);
}

/** OAU-07 — token endpoint (authorization_code with PKCE, refresh_token). */
async function postHandler(ctx: PipelineContext): Promise<Response> {
  try {
    const form = await readForm(ctx.request);
    const grant = form.get("grant_type");
    const clientId = form.get("client_id") ?? "";
    if (!clientId) throw new OAuthError("invalid_client", "client_id is required", 401);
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
      return await issue(clientId, () =>
        exchangeCode({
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
      return await issue(clientId, () => refreshTokens({ refresh_token: rt, client_id: clientId }));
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
