import { timingSafeEqual, createHash } from "crypto";
import { isLoopbackRequest } from "./request-utils";
import { isClaimer, getBootstrapAuthToken, isInstancePopulated } from "./first-run";
import { getTenantKVStore } from "./kv-store";
import { toMsg } from "./error-utils";
import { getTenantId } from "./tenant";
import { withSpan, withSpanSync } from "./tracing";
import { getConfig } from "./config-facade";
import { BRAND, LEGACY_BRAND } from "./constants/brand";
import { isManagedToken } from "./managed-token";

/**
 * Auth utilities for Doggybrain.
 *
 * Two auth scopes:
 * - MCP auth: protects the /api/mcp endpoint (MCP_AUTH_TOKEN)
 *   Supports comma-separated list of tokens for multi-client deployments.
 * - Admin auth: protects the dashboard/welcome UI (ADMIN_AUTH_TOKEN; without it,
 *   the main key only — never the device keys of MCP_AUTH_TOKEN, see
 *   resolveAdminTokens).
 */

let adminTokenWarned = false;

function warnAdminTokenFallback() {
  if (adminTokenWarned) return;
  const hasMcp = Boolean(getConfig("MCP_AUTH_TOKEN") || getBootstrapAuthToken());
  if (!getConfig("ADMIN_AUTH_TOKEN") && !hasMcp) {
    console.warn(
      "[Doggybrain Security] No auth tokens configured. Admin dashboard is publicly accessible."
    );
    adminTokenWarned = true;
  } else if (!getConfig("ADMIN_AUTH_TOKEN") && hasMcp) {
    console.warn(
      "[Doggybrain Security] ADMIN_AUTH_TOKEN is not set. Falling back to MCP_AUTH_TOKEN for admin access. " +
        "Set a separate ADMIN_AUTH_TOKEN for better security isolation."
    );
    adminTokenWarned = true;
  }
}

export function safeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
  } catch {
    return false;
  }
}

/**
 * Split a comma-separated token env value into individual tokens.
 * Trims whitespace and drops empty segments — safe to call with undefined.
 */
export function parseTokens(envValue: string | undefined): string[] {
  if (!envValue) return [];
  return envValue
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

/**
 * Returns the first 8 hex chars of a token's SHA-256 hash.
 * Used for safe, non-reversible token identification in logs.
 */
export function tokenId(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 8);
}

/**
 * Phase 50 / BRAND-02 — once-per-process dedupe for legacy-cookie reads.
 *
 * Separate from the brand-env-var dedupe set in config-facade.ts
 * (different concerns: env vs cookie, different keys). Reset via
 * `__resetAuthCookieWarnings()` in tests.
 */
const authCookieWarned = new Set<string>();

function warnLegacyCookieReadOnce(): void {
  if (authCookieWarned.has(LEGACY_BRAND.cookieName)) return;
  authCookieWarned.add(LEGACY_BRAND.cookieName);
  console.warn(
    `[deprecated] ${LEGACY_BRAND.cookieName} cookie is deprecated; new Set-Cookie writes use ${BRAND.cookieName}. Support removed in 2 releases.`
  );
}

/** Test-only: reset the legacy-cookie warning dedupe set. */
export function __resetAuthCookieWarnings(): void {
  authCookieWarned.clear();
}

/**
 * Read the admin cookie from a Cookie header, preferring the modern
 * `kebab_admin_token` name over the legacy `mymcp_admin_token`. When the
 * caller hits the legacy fallback, a single once-per-process deprecation
 * warning is emitted.
 *
 * Returns the URI-decoded, trimmed raw value, or null when neither cookie
 * is present / parseable.
 */
export function readAdminCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;

  const kebabRe = new RegExp(`(?:^|;\\s*)${BRAND.cookieName.replace(/[-_]/g, "[-_]")}=([^;]+)`);
  const legacyRe = new RegExp(
    `(?:^|;\\s*)${LEGACY_BRAND.cookieName.replace(/[-_]/g, "[-_]")}=([^;]+)`
  );

  const kebabMatch = cookieHeader.match(kebabRe);
  if (kebabMatch?.[1]) return decodeURIComponent(kebabMatch[1]).trim();

  const legacyMatch = cookieHeader.match(legacyRe);
  if (legacyMatch?.[1]) {
    warnLegacyCookieReadOnce();
    return decodeURIComponent(legacyMatch[1]).trim();
  }
  return null;
}

/**
 * Emit Set-Cookie headers for BOTH `kebab_admin_token` and
 * `mymcp_admin_token` with identical security attributes. Append via
 * `Headers.append` so the caller doesn't clobber any other pre-existing
 * Set-Cookie entries (e.g. session cookies set upstream).
 *
 * Default maxAge: 7 days. Caller may override.
 */
export function setAdminCookies(
  headers: Headers,
  token: string,
  opts?: { maxAge?: number; secure?: boolean; sameSite?: "Strict" | "Lax" | "None" }
): void {
  const maxAge = opts?.maxAge ?? 60 * 60 * 24 * 7;
  const secure = opts?.secure ?? true;
  const sameSite = opts?.sameSite ?? "Strict";
  const attrs = [
    "HttpOnly",
    `SameSite=${sameSite}`,
    ...(secure ? ["Secure"] : []),
    "Path=/",
    `Max-Age=${maxAge}`,
  ].join("; ");

  headers.append("Set-Cookie", `${BRAND.cookieName}=${token}; ${attrs}`);
  headers.append("Set-Cookie", `${LEGACY_BRAND.cookieName}=${token}; ${attrs}`);
}

/**
 * Emit Set-Cookie headers with `Max-Age=0` for BOTH cookie names, so a
 * logout / admin-rotation invalidates both the modern and the legacy
 * cookie in one write.
 */
export function clearAdminCookies(headers: Headers): void {
  const attrs = "HttpOnly; SameSite=Strict; Secure; Path=/; Max-Age=0";
  headers.append("Set-Cookie", `${BRAND.cookieName}=; ${attrs}`);
  headers.append("Set-Cookie", `${LEGACY_BRAND.cookieName}=; ${attrs}`);
}

export function extractToken(request: Request): string | null {
  // Check Authorization header
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    return authHeader.replace(/^Bearer\s+/i, "").trim();
  }

  // Fallback: query string token (needed for Claude Desktop)
  const url = new URL(request.url);
  const queryToken = url.searchParams.get("token")?.trim();
  if (queryToken) return queryToken;

  // Fallback: admin cookie (set by middleware after ?token= auth).
  // Dashboard fetches from the browser rely on this. Phase 50 / BRAND-02:
  // prefer kebab_admin_token, fall back to mymcp_admin_token with one
  // deprecation warning per process.
  return readAdminCookie(request.headers.get("cookie"));
}

/**
 * Check MCP endpoint auth. Returns error Response or null if OK, plus the
 * matched tokenId.
 *
 * Fail-closed semantics:
 * - If MCP_AUTH_TOKEN is set → one of the tokens must match
 * - If MCP_AUTH_TOKEN is unset → only loopback requests are allowed
 *   (local dev convenience). Public deploys that forget to set the env
 *   var MUST NOT expose the tools endpoint — that would let the internet
 *   drive the operator's Gmail, GitHub, Calendar, Slack, etc. using the
 *   connector credentials the server already has.
 */
export function checkMcpAuth(request: Request): {
  error: Response | null;
  tokenId: string | null;
  tenantId: string | null;
  /** AGT-04: the matched token carries the managed prefix. */
  managed?: boolean;
} {
  // Phase 50 / BRAND-03: withSpan/withSpanSync normalize names via
  // brandSpanName() and brand-namespace attrs via brandSpanAttrs().
  // Callers pass unprefixed logical names and attribute keys.
  return withSpanSync("auth.check", () => _checkMcpAuthImpl(request), {
    "auth.kind": "mcp",
  });
}

function _checkMcpAuthImpl(request: Request): {
  error: Response | null;
  tokenId: string | null;
  tenantId: string | null;
  managed?: boolean;
} {
  // Extract tenant from header (null = default tenant, same as before).
  let tenantIdValue: string | null;
  try {
    tenantIdValue = getTenantId(request);
  } catch (err) {
    return {
      error: new Response(err instanceof Error ? err.message : "Bad tenant header", {
        status: 400,
      }),
      tokenId: null,
      tenantId: null,
    };
  }

  // Resolve token list: tenant-specific env var first, then global fallback.
  // SEC-02: default-tenant path also consults the in-memory bootstrap cache
  // so a welcome-minted token is recognized without mutating process.env.
  const tenantTokenEnv = tenantIdValue
    ? getConfig(`MCP_AUTH_TOKEN_${tenantIdValue.toUpperCase().replace(/-/g, "_")}`)
    : undefined;
  const bootstrapToken = tenantIdValue ? undefined : getBootstrapAuthToken();
  const tokens = parseTokens(
    tenantTokenEnv || getConfig("MCP_AUTH_TOKEN") || bootstrapToken || undefined
  );

  if (tokens.length === 0) {
    // First-run / dev: only loopback may skip auth.
    if (isLoopbackRequest(request)) return { error: null, tokenId: null, tenantId: tenantIdValue };
    return {
      error: new Response(
        "MCP_AUTH_TOKEN not configured on this server. Set it to enable the MCP endpoint.",
        { status: 503 }
      ),
      tokenId: null,
      tenantId: tenantIdValue,
    };
  }

  const provided = extractToken(request);
  if (provided) {
    for (const t of tokens) {
      if (safeCompare(provided, t)) {
        return {
          error: null,
          tokenId: tokenId(t),
          tenantId: tenantIdValue,
          // AGT-04: the raw token is only visible here.
          managed: isManagedToken(t),
        };
      }
    }
  }

  return { error: new Response("Unauthorized", { status: 401 }), tokenId: null, tenantId: null };
}

/**
 * Origin-header CSRF check for state-mutating admin routes.
 *
 * Defense-in-depth on top of SameSite=Strict — ensures that even if the
 * browser leaks the admin cookie cross-site (misconfigured proxy, buggy
 * future browser, etc.), the request's Origin header must still match
 * the server's host.
 *
 * Rules:
 * - GET/HEAD/OPTIONS are exempt (CSRF only matters for mutations)
 * - Missing Origin → allow (older clients, curl, server-to-server)
 * - Origin host must equal request host
 * - Returns null on success, 403 Response on mismatch.
 *
 * The Origin header is set by every browser on cross-site requests and
 * cannot be spoofed by JavaScript. curl/server-side requests don't set
 * it, which is why we allow the "missing" case.
 */
export function checkCsrf(request: Request): Response | null {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;

  const origin = request.headers.get("origin");
  if (!origin) return null; // non-browser caller

  const host = request.headers.get("host");
  if (!host) return null; // should not happen in practice

  try {
    const originHost = new URL(origin).host;
    if (originHost !== host) {
      return new Response(`CSRF check failed — Origin ${originHost} does not match host ${host}`, {
        status: 403,
      });
    }
  } catch {
    return new Response("CSRF check failed — malformed Origin", { status: 403 });
  }
  return null;
}

import { adminMisconfiguredResponse } from "./admin-misconfigured";
export { ADMIN_MISCONFIGURED_MESSAGE, adminMisconfiguredResponse } from "./admin-misconfigured";

/**
 * A-01 (2026-11 audit) — which tokens open the dashboard.
 *
 * - `ADMIN_AUTH_TOKEN` set → those tokens only (`source: "admin"`).
 * - In production with `MCP_AUTH_TOKEN` but no `ADMIN_AUTH_TOKEN` and no
 *   `KEBAB_ADMIN_TOKEN_FALLBACK=1` → `misconfigured` (503, SEC-A-03).
 * - Otherwise the MAIN KEY only (`source: "main"`): the first legacy (not
 *   managed) token of `MCP_AUTH_TOKEN`, else the bootstrap token minted by
 *   /welcome. The other tokens of the list are device keys: they work on
 *   /api/mcp and never open the dashboard, whatever the fallback flag says.
 *
 * `configured` is false only when no token exists anywhere (first run).
 * Shared by checkAdminAuth, admin-token-use.ts and /welcome; proxy.ts
 * mirrors it (it cannot import this module).
 */
export interface AdminTokenSet {
  tokens: string[];
  source: "admin" | "main" | "none";
  configured: boolean;
  misconfigured: boolean;
}

export function isAdminFallbackOptIn(): boolean {
  const v = getConfig("KEBAB_ADMIN_TOKEN_FALLBACK");
  return v === "1" || v === "true";
}

export function resolveAdminTokens(): AdminTokenSet {
  const adminTokens = parseTokens(getConfig("ADMIN_AUTH_TOKEN"));
  if (adminTokens.length > 0) {
    return { tokens: adminTokens, source: "admin", configured: true, misconfigured: false };
  }
  const mcpTokens = parseTokens(getConfig("MCP_AUTH_TOKEN"));
  const isProd = getConfig("NODE_ENV") === "production" || getConfig("VERCEL") === "1";
  if (isProd && mcpTokens.length > 0 && !isAdminFallbackOptIn()) {
    return { tokens: [], source: "none", configured: true, misconfigured: true };
  }
  if (mcpTokens.length > 0) {
    const main = mcpTokens.find((t) => !isManagedToken(t));
    return {
      tokens: main ? [main] : [],
      source: main ? "main" : "none",
      configured: true,
      misconfigured: false,
    };
  }
  const bootstrap = getBootstrapAuthToken();
  if (bootstrap)
    return { tokens: [bootstrap], source: "main", configured: true, misconfigured: false };
  return { tokens: [], source: "none", configured: false, misconfigured: false };
}

/**
 * A-01: a main key whose device entry was revoked (rotation, revocation)
 * stops opening the dashboard at once, on every instance — the env list or
 * a warm lambda's bootstrap cache may still hold it until the next deploy.
 * A KV read error does not lock the owner out (logged): the dashboard is
 * where a storage outage is diagnosed, and the tombstone lives in that
 * same storage.
 */
export async function isMainKeyRevoked(token: string): Promise<boolean> {
  try {
    const raw = await getTenantKVStore(null).get(`devices:${tokenId(token)}`);
    if (!raw) return false;
    const entry = JSON.parse(raw) as { revokedAt?: unknown } | null;
    return typeof entry?.revokedAt === "string" && entry.revokedAt.length > 0;
  } catch (err) {
    console.warn(
      `[Doggybrain Security] could not read the main key's revocation state: ${toMsg(err)}`
    );
    return false;
  }
}

/**
 * Check admin dashboard auth. Returns error Response or null if OK.
 *
 * Also runs the Origin-header CSRF check for mutating methods — cheaper
 * than requiring every individual route to call checkCsrf() separately,
 * and impossible to forget.
 *
 * Token resolution: see resolveAdminTokens (A-01).
 */
export async function checkAdminAuth(request: Request): Promise<Response | null> {
  return withSpan("auth.check", () => _checkAdminAuthImpl(request), {
    "auth.kind": "admin",
  });
}

async function _checkAdminAuthImpl(request: Request): Promise<Response | null> {
  // CSRF first — doesn't depend on token state, so no info leak.
  const csrfError = checkCsrf(request);
  if (csrfError) return csrfError;

  warnAdminTokenFallback();

  // SEC-A-03: refuse silent fallback in production. If MCP_AUTH_TOKEN is set
  // but ADMIN_AUTH_TOKEN is not, the dashboard would otherwise be reachable
  // with the same token every MCP client holds. That defeats the two-scope
  // model. To opt back into the legacy behavior (the main key opens the
  // dashboard too), set KEBAB_ADMIN_TOKEN_FALLBACK=1 explicitly.
  const admin = resolveAdminTokens();
  if (admin.misconfigured) return adminMisconfiguredResponse(request);

  if (!admin.configured) {
    // First-run mode (no token configured anywhere). We must NOT silently
    // grant admin access to the public internet — that would let anyone seize
    // a fresh Vercel deploy. Allow access only when:
    //   (a) the request is from loopback (local dev), or
    //   (b) the request carries a valid first-run claim cookie (the user who
    //       initialized this instance via /welcome) AND the instance holds
    //       no data yet (A-02: an instance put back in first-run mode by a
    //       recovery reset keeps its secrets; its claimer gets no admin
    //       until a new key is minted).
    if (isLoopbackRequest(request)) return null;
    try {
      if ((await isClaimer(request)) && !(await isInstancePopulated())) return null;
    } catch {
      // SigningSecretUnavailableError or any other failure → deny.
    }
    return new Response("Unauthorized", { status: 401 });
  }

  const provided = extractToken(request);
  if (provided) {
    for (const t of admin.tokens) {
      if (safeCompare(provided, t)) {
        if (admin.source === "main" && (await isMainKeyRevoked(t))) break;
        return null;
      }
    }
  }

  return new Response("Unauthorized", { status: 401 });
}
