/**
 * rateLimitStep — PIPE-03 + PIPE-04.
 *
 * Factory returning a Step that gates a request via `checkRateLimit(…)`.
 * Opt-in via `MYMCP_RATE_LIMIT_ENABLED=true` (defaults OFF so no existing
 * deployment is surprised), except for steps created with `alwaysOn`.
 *
 * Correctness precondition: this step MUST run after `authStep` on paths
 * that resolve a tenantId. `authStep` re-enters `requestContext.run`
 * with the tenantId so `checkRateLimit` (which reads
 * `getCurrentTenantId()`) keys buckets per-tenant. Pre-Phase-41 the
 * inline preamble in `[transport]/route.ts` ran `checkRateLimit`
 * BEFORE `requestContext.run`, which keyed every bucket under
 * `"global"` (POST-V0.10-AUDIT §B.2).
 *
 * Key derivation conventions (documented for Phase 42 authors):
 *   - `keyFrom: 'token'`    → `ctx.tokenId ?? extractToken(request) ?? 'unknown'`
 *                             Used by: MCP transport (per-token-per-tenant)
 *   - `keyFrom: 'ip'`       → `getClientIP` (Vercel: left-most `x-forwarded-for`; elsewhere
 *                             only with `KEBAB_TRUSTED_PROXY_HOPS`, else one shared bucket)
 *                             Used by: webhook/[name], welcome/claim (anonymous)
 *   - `keyFrom: 'cronSecretTokenId'` → sha256-first-8 of `process.env.CRON_SECRET`
 *                             Used by: cron/health (per-deployment rate)
 *
 * Response on deny: 429 with `Retry-After: <seconds>` + `X-RateLimit-Remaining: 0`,
 * body `{ error: "Rate limit exceeded" }` — matches the existing
 * transport preamble bit-for-bit.
 */

import type { Step } from "./types";
import { checkRateLimit } from "../rate-limit";
import { extractToken } from "../auth";
import { getClientIP } from "../request-utils";
import { createHash } from "node:crypto";
import { getConfig } from "../config-facade";

export type RateLimitKeyFrom = "token" | "ip" | "cronSecretTokenId";

export interface RateLimitStepOptions {
  scope: string;
  keyFrom: RateLimitKeyFrom;
  limit?: number;
  /** Window length in seconds (default 60). */
  windowSeconds?: number;
  /** Override the env var that controls opt-in. Defaults to `MYMCP_RATE_LIMIT_ENABLED`. */
  enabledEnv?: string;
  /**
   * Audit 2026-11: enforce the limit even when the opt-in flag is off — for
   * anonymous endpoints that write to storage (OAuth registration, token,
   * revocation).
   */
  alwaysOn?: boolean;
  /**
   * Low (2026-11 audit): count every message of a JSON-RPC batch, not one
   * per HTTP request (MCP transport).
   */
  countJsonRpcBatch?: boolean;
}

/** Most messages counted for one request: past it the request is refused anyway. */
const MAX_COUNTED_MESSAGES = 1000;

/**
 * How many JSON-RPC messages a request carries: the length of a batch
 * (array body), else 1. A body that is not JSON counts as 1 (the handler
 * answers the parse error).
 */
export async function jsonRpcMessageCount(request: Request): Promise<number> {
  if (request.method !== "POST") return 1;
  try {
    const body: unknown = JSON.parse(await request.clone().text());
    return jsonRpcMessageCountOf(body);
  } catch {
    return 1;
  }
}

/** Same count, from a body already parsed. */
export function jsonRpcMessageCountOf(body: unknown): number {
  return Array.isArray(body) ? Math.min(Math.max(1, body.length), MAX_COUNTED_MESSAGES) : 1;
}

/**
 * Spend `cost` units of one bucket (one check per unit, stopping at the
 * first refusal). Returns the refusal, or null when every unit fit.
 */
async function spend(
  identifier: string,
  cost: number,
  opts: Parameters<typeof checkRateLimit>[1]
): Promise<{ resetAt: number } | null> {
  const limit = opts?.limit;
  const units = limit !== undefined ? Math.min(cost, limit + 1) : cost;
  for (let i = 0; i < units; i++) {
    const result = await checkRateLimit(identifier, opts);
    if (!result.allowed) return { resetAt: result.resetAt };
  }
  return null;
}

function deriveKey(keyFrom: RateLimitKeyFrom, request: Request, tokenId: string | null): string {
  switch (keyFrom) {
    case "token": {
      if (tokenId) return tokenId;
      return extractToken(request) ?? "unknown";
    }
    case "ip": {
      return getClientIP(request);
    }
    case "cronSecretTokenId": {
      const secret = getConfig("CRON_SECRET") ?? "";
      return createHash("sha256").update(secret).digest("hex").slice(0, 8);
    }
  }
}

function rateLimitedResponse(resetAt: number): Response {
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
 * AGT-06b (personal brain spec §7.4) — the per-request limit of an `assist`
 * device, applied by the transport once the level is resolved (this step
 * runs before it is known). When the instance limiter is on, the MCP step
 * already counted this request in the same bucket: nothing more to do.
 * Otherwise the same limit (`KEBAB_RATE_LIMIT_RPM`, default 60/min) applies
 * here, and a store error refuses (fail closed, §7.5 rule 1).
 */
export async function enforceAssistRateLimit(
  tokenId: string | null,
  cost = 1
): Promise<Response | null> {
  if (getConfig("MYMCP_RATE_LIMIT_ENABLED") === "true") return null;
  const refused = await spend(tokenId ?? "unknown", cost, { scope: "mcp", failClosed: true });
  return refused ? rateLimitedResponse(refused.resetAt) : null;
}

export function rateLimitStep(options: RateLimitStepOptions): Step {
  const envKey = options.enabledEnv ?? "MYMCP_RATE_LIMIT_ENABLED";
  return async (ctx, next) => {
    if (!options.alwaysOn && getConfig(envKey) !== "true") return next();

    const identifier = deriveKey(options.keyFrom, ctx.request, ctx.tokenId);
    const cost = options.countJsonRpcBatch ? await jsonRpcMessageCount(ctx.request) : 1;
    const refused = await spend(identifier, cost, {
      scope: options.scope,
      limit: options.limit,
      windowSeconds: options.windowSeconds,
    });
    if (refused) {
      return new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(Math.ceil((refused.resetAt - Date.now()) / 1000)),
          "X-RateLimit-Remaining": "0",
        },
      });
    }
    return next();
  };
}
