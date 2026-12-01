/**
 * authStep — PIPE-02 + PIPE-03.
 *
 * Factory returning a step that runs one of three auth strategies:
 *   - 'mcp'    — `checkMcpAuth(request)` (token + `x-mymcp-tenant` header)
 *   - 'admin'  — `checkAdminAuth(request)` (ADMIN_AUTH_TOKEN + CSRF)
 *   - 'cron'   — CRON_SECRET Bearer match, loopback fallback, and (no
 *                secret, on Vercel) Vercel Cron's own call — D-07
 *
 * On success:
 *   - writes `ctx.tokenId` (sha256 first-8 of the matched token)
 *   - writes `ctx.tenantId` from `checkMcpAuth` (MCP path) — admin/cron
 *     leave tenantId untouched (null = default tenant)
 *   - sets `ctx.authKind`
 *   - **RE-ENTERS `requestContext.run({ tenantId, credentials })` for
 *     its own `next()` call** so every downstream step + the terminal
 *     handler observes the resolved tenantId via `getCurrentTenantId()`.
 *     This is the central fix for POST-V0.10-AUDIT §B.2: pre-Phase-41,
 *     `checkRateLimit` ran outside requestContext.run and always keyed
 *     rate-limit buckets under `"global"` regardless of the real tenant.
 *
 * On failure: returns the 401/403/503 Response directly (no `next()`).
 */

import { createHash } from "node:crypto";
import type { Step, PipelineContext } from "./types";
import { checkMcpAuth, checkAdminAuth, extractToken, safeCompare } from "../auth";
import { isManagedToken } from "../managed-token";
import { getTenantId } from "../tenant";
import { publicOrigin, resolveAccessToken, wwwAuthenticate } from "../oauth";
import { isLoopbackRequest } from "../request-utils";
import { requestContext } from "../request-context";
import { getConfig } from "../config-facade";
import { resolveTokenStanding } from "../token-scope";
import { toMsg } from "../error-utils";
import {
  claimUnsignedCronSlot,
  cronJobForPath,
  looksLikeVercelCron,
  recordCronRun,
} from "../cron-status";

/** Outcomes of a cron job that are not failures (see recordCronRun). */
const NORMAL_CRON_REASONS = new Set(["no-token", "not-a-fork", "locked"]);

export type AuthKind = "mcp" | "admin" | "cron";

function cronTokenIdFromSecret(): string {
  const secret = getConfig("CRON_SECRET") ?? "";
  return createHash("sha256").update(secret).digest("hex").slice(0, 8);
}

/**
 * Re-enter requestContext.run with the resolved tenantId + credentials so
 * downstream steps and the handler see the correct ambient state via
 * `getCurrentTenantId()` / `getCredential()`. Called from every success
 * branch of authStep.
 */
function runWithResolvedContext(
  ctx: PipelineContext,
  next: () => Promise<Response>
): Promise<Response> {
  return requestContext.run(
    {
      tenantId: ctx.tenantId,
      credentials: ctx.credentials,
    },
    next
  );
}

/**
 * AGT-04 / AGT-06a — after a token authenticated, decide whether it may be
 * served at all. Lives in the MCP auth step so EVERY route that accepts an
 * MCP token (transport, skills bundle, future projections) refuses a
 * revoked, suspended or expired device, a managed token without a readable
 * entry (401), and an `assist` or managed token sent with a tenant header
 * (403). Legacy tokens without an entry are served as before.
 *
 * Must run inside `runWithResolvedContext` (the standing is read from the
 * root namespace and, with a tenant header, from the tenant's).
 */
async function standingRefusal(ctx: PipelineContext): Promise<Response | null> {
  if (!ctx.tokenId) return null;
  let standing;
  try {
    standing = await resolveTokenStanding(ctx.tokenId, { managed: ctx.tokenManaged === true });
  } catch (err) {
    // Fail closed: a token whose device state cannot be read is not served.
    console.error(`[Doggybrain] device state unreadable for ${ctx.tokenId}: ${toMsg(err)}`);
    return new Response("Service unavailable: this token's device state could not be read", {
      status: 503,
    });
  }
  return standing.ok ? null : new Response(standing.message, { status: standing.status });
}

/**
 * A managed key held in KV (src/core/devices.ts createManagedDevice): its
 * token id, and the tenant header it came with (the standing then refuses
 * it with 403: managed keys are root-only). Null for anything else.
 */
async function managedKvKey(
  request: Request
): Promise<{ tokenId: string; tenantId: string | null } | null> {
  const provided = extractToken(request);
  if (!provided || !isManagedToken(provided)) return null;
  let tenantId: string | null;
  try {
    tenantId = getTenantId(request);
  } catch {
    return null;
  }
  try {
    const { resolveManagedKvToken } = await import("../devices");
    const id = await resolveManagedKvToken(provided);
    return id ? { tokenId: id, tenantId } : null;
  } catch (err) {
    console.error(`[Doggybrain] managed key lookup failed: ${toMsg(err)}`);
    return null;
  }
}

/** Never fails the request: the env list keeps authenticating the key meanwhile. */
async function migrateEnvManagedKeysOnce(): Promise<void> {
  try {
    const { migrateEnvManagedKeys } = await import("../devices");
    await migrateEnvManagedKeys();
  } catch (err) {
    console.warn(`[Doggybrain] env managed-key migration skipped: ${toMsg(err)}`);
  }
}

export function authStep(kind: AuthKind): Step {
  if (kind === "mcp") {
    /** Serve the request unless the token's standing refuses it. */
    const serve = (ctx: PipelineContext, next: () => Promise<Response>) =>
      runWithResolvedContext(ctx, async () => (await standingRefusal(ctx)) ?? next());
    return async (ctx, next) => {
      const { error, tokenId, tenantId, managed } = checkMcpAuth(ctx.request);
      if (error) {
        // Managed keys created by the dashboard live in KV only (not in
        // MCP_AUTH_TOKEN): accepted when their entry holds the key's hash.
        const kvKey = await managedKvKey(ctx.request);
        if (kvKey) {
          ctx.tokenId = kvKey.tokenId;
          ctx.tenantId = kvKey.tenantId;
          ctx.tokenManaged = true;
          ctx.authKind = "mcp";
          return serve(ctx, next);
        }
        // Kebab House phase 1 (OAU-08): an OAuth access token resolves to
        // its device id; every per-token feature then applies unchanged.
        const bearer = ctx.request.headers
          .get("authorization")
          ?.replace(/^Bearer\s+/i, "")
          .trim();
        const deviceId = bearer ? await resolveAccessToken(bearer).catch(() => null) : null;
        if (deviceId) {
          ctx.tokenId = deviceId;
          ctx.tenantId = null;
          ctx.tokenManaged = false;
          ctx.authKind = "mcp";
          return serve(ctx, next);
        }
        // OAU-03: point MCP clients at the protected resource metadata.
        if (error.status === 401) {
          const headers = new Headers(error.headers);
          headers.set("WWW-Authenticate", wwwAuthenticate(publicOrigin(ctx.request)));
          return new Response(await error.text(), { status: 401, headers });
        }
        return error;
      }
      ctx.tokenId = tokenId;
      ctx.tenantId = tenantId;
      ctx.tokenManaged = managed === true;
      ctx.authKind = "mcp";
      // A-01: a managed key still listed in MCP_AUTH_TOKEN gets its KV entry
      // (key hash) on first use — once per env value per process.
      if (managed === true) await migrateEnvManagedKeysOnce();
      return serve(ctx, next);
    };
  }

  if (kind === "admin") {
    return async (ctx, next) => {
      const err = await checkAdminAuth(ctx.request);
      if (err) return err;
      // checkAdminAuth doesn't surface a tokenId. Derive one from the
      // bearer / cookie / query token so logging + request-scoped ids stay
      // consistent. Doesn't affect auth decisions (those already happened).
      // We avoid duplicating `extractToken` in this import graph; admin
      // routes rarely need tokenId, and when they do they read it from
      // the request directly.
      ctx.authKind = "admin";
      return runWithResolvedContext(ctx, next);
    };
  }

  // kind === 'cron'
  // D-07 (audit v0.1.32): see src/core/cron-status.ts for the unsigned
  // Vercel Cron path and the run records shown in Settings → Health.
  return async (ctx, next) => {
    const authHeader = ctx.request.headers.get("authorization");
    const cronSecret = getConfig("CRON_SECRET");
    const job = cronJobForPath(new URL(ctx.request.url).pathname);
    const fromVercelCron = looksLikeVercelCron(ctx.request);

    const refuse = async (status: number, reason: string, body: string): Promise<Response> => {
      if (job && fromVercelCron) {
        await recordCronRun(job, { ok: false, status, reason, auth: "refused" });
      }
      return new Response(body, { status });
    };

    let auth: "secret" | "loopback" | "vercel-unsigned";
    if (cronSecret) {
      // SEC-15: constant-time comparison (was `!==`).
      if (!authHeader || !safeCompare(authHeader, `Bearer ${cronSecret}`)) {
        return refuse(401, "unauthorized", "Unauthorized");
      }
      auth = "secret";
    } else if (isLoopbackRequest(ctx.request)) {
      auth = "loopback";
    } else if (job && fromVercelCron && getConfig("VERCEL") === "1") {
      // No CRON_SECRET (the Deploy button does not ask for one): accept
      // Vercel Cron's call, at most once per slot, with an empty response.
      if (!(await claimUnsignedCronSlot(job))) {
        return new Response("Already ran — set CRON_SECRET to run scheduled jobs on demand", {
          status: 429,
        });
      }
      auth = "vercel-unsigned";
      ctx.cronUnsigned = true;
    } else {
      return refuse(
        503,
        "no-secret",
        "CRON_SECRET not configured — cron endpoint is locked to loopback"
      );
    }
    ctx.tokenId = cronSecret ? cronTokenIdFromSecret() : null;
    ctx.authKind = "cron";

    const res = await runWithResolvedContext(ctx, next);
    if (job) {
      // The handlers answer `{ ok, reason? }`; read it from a clone.
      let reason = res.ok ? "ok" : `http-${res.status}`;
      let ok = res.ok;
      try {
        const body = (await res.clone().json()) as { ok?: unknown; reason?: unknown };
        if (typeof body.reason === "string") reason = body.reason;
        // "no-token" / "not-a-fork" / "locked" are normal outcomes of the
        // update check, not failures.
        if (body.ok === false && !NORMAL_CRON_REASONS.has(reason)) ok = false;
      } catch {
        // silent-swallow-ok: a non-JSON body keeps the status-based outcome
      }
      await recordCronRun(job, { ok, status: res.status, reason, auth });
    }
    return res;
  };
}
