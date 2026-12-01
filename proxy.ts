import { NextResponse } from "next/server";
import { adminMisconfiguredResponse } from "@/core/admin-misconfigured";
import { themeCssVars } from "@/core/constants/theme-tokens";
import { THEME_INIT_SCRIPT } from "./app/components/theme-script";
import { PRODUCT } from "@/core/constants/brand";
import { markSvg } from "@/core/constants/brand-mark";
import type { NextRequest } from "next/server";
import {
  ensureBootstrapRehydratedFromUpstash,
  getEdgeBootstrapAuthToken,
  isTokenRevokedEdge,
} from "@/core/first-run-edge";

/**
 * Build the per-request Content-Security-Policy header.
 *
 * Nonce-based: Next 16 inlines a small runtime bootstrap in every HTML
 * document, so `script-src` must allow either `'unsafe-inline'` or a
 * nonce that Next echoes back into those `<script>` tags. We pick the
 * nonce here in middleware, propagate it via the `x-nonce` request
 * header into the React tree (root layout reads it with `headers()`
 * and passes it to `<Script nonce=…>` where applicable), and set the
 * response header in one shot.
 *
 * In dev we keep `'unsafe-inline'` because Next's Fast Refresh runtime
 * injects scripts without the nonce; stripping it would brick HMR. In
 * prod we drop it entirely.
 */
function buildCsp(nonce: string): string {
  const upstashOrigin = (() => {
    try {
      const url = process.env.UPSTASH_REDIS_REST_URL;
      if (!url) return "";
      return new URL(url).origin;
    } catch {
      return "";
    }
  })();
  const connectSrc = ["'self'", upstashOrigin].filter(Boolean).join(" ");
  const isDev = process.env.NODE_ENV === "development";
  // Tailwind v4 injects runtime styles — 'unsafe-inline' stays on styles.
  const scriptSrc = isDev
    ? `'self' 'unsafe-inline' 'nonce-${nonce}'`
    : `'self' 'nonce-${nonce}' 'strict-dynamic'`;
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    `connect-src ${connectSrc}`,
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

/**
 * Generate a base64 nonce. Edge Runtime doesn't expose Node's `crypto`
 * module reliably, so we use Web Crypto's getRandomValues which is
 * available in both Node and Edge.
 */
function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  // Base64 encode without relying on Buffer (Edge-safe).
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * Constant-time string comparison without an early length side-channel.
 *
 * v0.6 LOW: the previous implementation returned early on length
 * mismatch, which leaks the length of the expected admin token through
 * response timing. We now always walk the full length of the LONGER
 * input, XOR-accumulating into the same accumulator and mixing in the
 * length delta so unequal lengths still produce a non-zero result.
 * `crypto.timingSafeEqual` isn't available on the Edge runtime, so we
 * stay with the manual loop. A sha256-digest-based variant was
 * considered but adds an async barrier the middleware can't tolerate
 * on its synchronous auth path.
 */
function safeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let result = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    result |= ca ^ cb;
  }
  return result === 0;
}

/**
 * HTML-escape a string for safe interpolation inside the sign-in page.
 * Keep tiny — only the characters we might render (no full sanitizer).
 */
function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * UX audit 2026-11 (U26): the sidebar's logo mark (app/components/doggybrain-logo.tsx),
 * as static SVG for the Edge-rendered sign-in page.
 */
const SIGN_IN_LOGO_SVG = markSvg({ width: 40, height: 40 });

/**
 * Render a self-contained sign-in page when an unauthenticated browser
 * lands on /config or /config/*. Replaces the prior text/plain 401 that
 * left users stranded with no recoverable action.
 *
 * Keeps the response status at 401 so clients (curl, fetch) still see
 * the auth gate, but humans get a usable form. Style is inline so we
 * stay edge-runtime-friendly (no asset pipeline, no React).
 *
 * The form GETs back to the same path with `?token=...` — the existing
 * auth handler downstream picks it up, sets the cookie, redirects to a
 * clean URL.
 */
function renderSignInPage(returnPath: string, nonce: string): string {
  // A GET form replaces the action's query string, so carry the return
  // path's parameters as hidden fields (OAuth authorize requests and
  // /config?tab=… links keep them after sign-in).
  const parsed = new URL(returnPath, "http://local");
  const safeReturn = escHtml(parsed.pathname);
  const hiddenFields = Array.from(parsed.searchParams.entries())
    .filter(([k]) => k !== "token")
    .map(([k, v]) => `<input type="hidden" name="${escHtml(k)}" value="${escHtml(v)}">`)
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in — ${PRODUCT.name}</title>
<script nonce="${escHtml(nonce)}">${THEME_INIT_SCRIPT}</script>
<style>
  /* UX audit 2026-11 (U26): the dashboard's tokens, logo mark and type scale. */
  :root { color-scheme: light; ${themeCssVars("light")} }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) { color-scheme: dark; ${themeCssVars("dark")} }
  }
  :root[data-theme="dark"] { color-scheme: dark; ${themeCssVars("dark")} }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 14.5px/1.5 "Wix Madefor Text", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;
    background: var(--color-bg-app);
    color: var(--color-text);
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    width: 100%;
    max-width: 420px;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 14px;
    padding: 32px;
  }
  .brand { display: flex; align-items: center; gap: 4px; margin-bottom: 24px; }
  .mark {
    width: 40px; height: 40px;
    display: flex; align-items: center; justify-content: center;
    color: var(--color-text);
  }
  .brand-name { font: 800 21px/1 "Wix Madefor Display", "Helvetica Neue", Arial, sans-serif; letter-spacing: -0.03em; }
  h1 { font: 800 30px/1.1 "Wix Madefor Display", "Helvetica Neue", Arial, sans-serif; letter-spacing: -0.035em; margin: 0 0 6px; }
  p { margin: 0 0 20px; color: var(--color-text-dim); font-size: 14px; }
  label { display: block; font-size: 14px; font-weight: 500; margin-bottom: 6px; }
  input[type="password"] {
    width: 100%;
    padding: 9px 12px;
    border: 1px solid var(--color-control);
    border-radius: 10px;
    background: var(--color-bg);
    color: var(--color-text);
    font-family: "SF Mono", "Fira Code", "JetBrains Mono", "Consolas", monospace;
    font-size: 13px;
  }
  input[type="password"]::placeholder { color: var(--color-text-muted); opacity: 1; }
  input[type="password"]:focus-visible, button:focus-visible, a:focus-visible, summary:focus-visible {
    outline: 3px solid var(--color-accent);
    outline-offset: 2px;
  }
  button {
    margin-top: 16px;
    width: 100%;
    padding: 9px 16px;
    background: var(--color-accent);
    color: var(--color-on-accent);
    border: 2px solid #17171c;
    box-shadow: 4px 4px 0 var(--color-sig-shadow);
    border-radius: 10px;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  button:hover { opacity: 0.9; }
  details { margin-top: 24px; font-size: 13px; color: var(--color-text-dim); }
  summary { cursor: pointer; font-weight: 500; color: var(--color-text); border-radius: 4px; }
  details ul { padding-left: 20px; margin: 8px 0 0; }
  details li { margin-bottom: 4px; }
  details a { color: var(--color-accent-ink); text-decoration: underline; text-underline-offset: 2px; }
  code {
    font-family: "SF Mono", "Fira Code", "JetBrains Mono", "Consolas", monospace;
    font-size: 12px;
    background: var(--color-bg-muted);
    border: 1px solid var(--color-border);
    padding: 0 4px;
    border-radius: 4px;
  }
</style>
</head>
<body>
<main class="card">
  <div class="brand">
    <span class="mark" aria-hidden="true">${SIGN_IN_LOGO_SVG}</span>
    <span class="brand-name">${PRODUCT.name}</span>
  </div>
  <h1>Sign in</h1>
  <p>Paste your admin token to open your dashboard.</p>
  <form method="get" action="${safeReturn}" autocomplete="off">${hiddenFields}
    <label for="token">Admin token</label>
    <input
      id="token"
      name="token"
      type="password"
      placeholder="Paste your admin token"
      required
      autofocus
      spellcheck="false"
      autocapitalize="none"
    >
    <button type="submit">Sign in</button>
  </form>
  <details>
    <summary>Lost your token?</summary>
    <ul>
      <li>Check your Vercel project → <em>Settings → Environment Variables</em> for <code>ADMIN_AUTH_TOKEN</code> or <code>MCP_AUTH_TOKEN</code>.</li>
      <li>If this is a fresh install, go to <a href="/welcome">/welcome</a> to mint a new token.</li>
      <li>If you set up Upstash KV, your token is also stored there under <code>bootstrap:auth-token</code>.</li>
    </ul>
  </details>
</main>
</body>
</html>`;
}

/**
 * TRU-04: tiny same-origin hop for approval links opened from another site.
 * A meta refresh (no script, so no CSP nonce needed) re-navigates from our
 * own origin, which makes the browser attach the SameSite=Strict admin
 * cookie. The visible link is a fallback for browsers that ignore it.
 */
function renderSameSiteBounce(returnPath: string): string {
  const safe = escHtml(returnPath);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="0;url=${safe}">
<title>Continuing — ${PRODUCT.name}</title>
</head>
<body style="font:15px system-ui,sans-serif;padding:24px">
<p><a href="${safe}">Continue</a></p>
</body>
</html>`;
}

/**
 * Split a comma-separated token env value into individual tokens.
 * Mirrors `parseTokens()` in src/core/auth.ts — duplicated here because
 * the Edge runtime cannot import the Node auth module's dependency graph.
 */
function parseTokensEdge(envValue: string): string[] {
  return envValue
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

/**
 * The admin token the request presents and that matches one of `tokens`
 * (Bearer, `?token=`, then the admin cookies), or null. Returns the
 * listed token itself, never the whole list.
 */
function matchedAdminToken(request: NextRequest, tokens: string[]): string | null {
  if (tokens.length === 0) return null;
  const queryToken = request.nextUrl.searchParams.get("token")?.trim() || "";
  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.replace(/^Bearer\s+/i, "").trim() || "";
  // Phase 50 / BRAND-02: kebab_admin_token is the modern cookie name;
  // mymcp_admin_token remains accepted during the 2-release transition.
  const kebabCookie = request.cookies.get("kebab_admin_token")?.value || "";
  const legacyCookie = request.cookies.get("mymcp_admin_token")?.value || "";
  for (const candidate of [bearer, queryToken, kebabCookie, legacyCookie]) {
    if (candidate === "") continue;
    let hit: string | null = null;
    for (const t of tokens) if (safeEqual(candidate, t)) hit = t;
    if (hit) return hit;
  }
  return null;
}

/**
 * A-01 (2026-11 audit) — the tokens that open the dashboard. Mirrors
 * `resolveAdminTokens()` in src/core/auth.ts (this module cannot import it):
 * ADMIN_AUTH_TOKEN when set; otherwise the MAIN KEY only — the first legacy
 * (not `kbm_`) token of MCP_AUTH_TOKEN, else the bootstrap token. The other
 * tokens of MCP_AUTH_TOKEN are device keys and never open the dashboard.
 */
function adminTokenSet(edgeBootstrapToken: string | null): {
  tokens: string[];
  source: "admin" | "main" | "none";
} {
  const admin = parseTokensEdge(process.env.ADMIN_AUTH_TOKEN ?? "");
  if (admin.length > 0) return { tokens: admin, source: "admin" };
  const mcp = parseTokensEdge(process.env.MCP_AUTH_TOKEN ?? "");
  if (mcp.length > 0) {
    const main = mcp.find((t) => !t.startsWith("kbm_"));
    return main ? { tokens: [main], source: "main" } : { tokens: [], source: "none" };
  }
  return edgeBootstrapToken
    ? { tokens: [edgeBootstrapToken], source: "main" }
    : { tokens: [], source: "none" };
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Rehydrate MCP_AUTH_TOKEN from Upstash when the current lambda doesn't
  // have it in process.env yet. Without this, a cold lambda that hasn't
  // served any welcome/handler traffic (which would have rehydrated via
  // first-run.ts) sees MCP_AUTH_TOKEN as undefined and incorrectly treats
  // /config as first-time-setup — redirecting to /welcome and locking the
  // user out of their own dashboard. The helper short-circuits when the
  // env var is already present, so warm lambdas pay no cost.
  await ensureBootstrapRehydratedFromUpstash();

  // ── CSP nonce + header setup ───────────────────────────────────────
  // Done first so every return path below inherits the nonce/CSP via
  // the `finalize` helper. The nonce is propagated to the React tree
  // through the `x-nonce` request header (read server-side by the root
  // layout and passed to <Script nonce=…>).
  const nonce = generateNonce();
  const csp = buildCsp(nonce);
  // SEC-12: only reflect a client-supplied request id when it is a short,
  // log-safe token; anything else is replaced.
  const incomingRequestId = request.headers.get("x-request-id");
  const requestId =
    incomingRequestId && /^[A-Za-z0-9._:-]{1,128}$/.test(incomingRequestId)
      ? incomingRequestId
      : crypto.randomUUID();

  // Build a request-headers delta so the app can read `x-nonce` and `x-request-id`.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("x-request-id", requestId);

  const finalize = (res: NextResponse): NextResponse => {
    res.headers.set("Content-Security-Policy", csp);
    res.headers.set("x-request-id", requestId);
    return res;
  };
  const passthrough = () => finalize(NextResponse.next({ request: { headers: requestHeaders } }));

  // SEC-02: the Edge rehydrate helper populates a module-scope cache
  // (edgeBootstrapAuthTokenCache) instead of mutating process.env. Derive
  // the effective token by consulting the cache as a fallback for the
  // KV-only persistence path (no auto-magic Vercel env write). Without
  // this, isFirstTimeSetup is always true on cold lambdas whose
  // process.env.MCP_AUTH_TOKEN wasn't injected as a real platform env var.
  const edgeBootstrapToken = getEdgeBootstrapAuthToken();
  const effectiveAuthToken =
    process.env.ADMIN_AUTH_TOKEN?.trim() ||
    process.env.MCP_AUTH_TOKEN?.trim() ||
    edgeBootstrapToken ||
    "";
  const adminSet = adminTokenSet(edgeBootstrapToken);
  const isShowcase = process.env.INSTANCE_MODE === "showcase";
  const isFirstTimeSetup = !effectiveAuthToken && !isShowcase;

  // ── Showcase: public template deploy, no MCP endpoint, no admin. ─────
  // / serves the landing page; /welcome and /config are meaningless here
  // (no token to configure, no instance to admin) so we send them home.
  if (isShowcase) {
    if (pathname === "/welcome" || pathname === "/config" || pathname.startsWith("/config/")) {
      return finalize(NextResponse.redirect(new URL("/", request.url)));
    }
    return passthrough();
  }

  // ── First-run: /welcome is the entry point, everything else redirects ─
  if (isFirstTimeSetup) {
    if (pathname === "/setup" || pathname.startsWith("/api/setup")) {
      return passthrough();
    }
    if (pathname === "/" || pathname === "/config" || pathname.startsWith("/config/")) {
      return finalize(NextResponse.redirect(new URL("/welcome", request.url)));
    }
    return passthrough();
  }

  // ── Post first-run: /setup always redirects to /config ──────────────
  if (pathname === "/setup") {
    return finalize(NextResponse.redirect(new URL("/config?tab=connectors", request.url)));
  }
  if (pathname === "/" && process.env.INSTANCE_MODE === "personal") {
    return finalize(NextResponse.redirect(new URL("/config", request.url)));
  }

  // ── Auth-gated areas ────────────────────────────────────────────────
  const adminGated =
    pathname === "/config" ||
    pathname.startsWith("/config/") ||
    // Kebab House phase 1: OAuth consent page and send approvals are owner-only.
    pathname === "/oauth/authorize" ||
    pathname.startsWith("/approve/") ||
    pathname.startsWith("/api/config/") ||
    pathname === "/setup"; // legacy: still gate it in case someone hits it before redirect

  // SEC-12 (2026-11 audit): mirror the Node-side SEC-A-03 guard
  // (src/core/auth.ts checkAdminAuth). In production, a platform-set
  // MCP_AUTH_TOKEN is NOT an admin credential unless the operator opts in
  // with KEBAB_ADMIN_TOKEN_FALLBACK=1 — otherwise any device/agent token
  // could open the dashboard (server-rendered logs, config). The KV-only
  // bootstrap token (zero-config installs) remains a valid admin fallback.
  const fallbackOptIn =
    process.env.KEBAB_ADMIN_TOKEN_FALLBACK === "1" ||
    process.env.KEBAB_ADMIN_TOKEN_FALLBACK === "true";
  const isProd = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
  if (
    adminGated &&
    isProd &&
    !process.env.ADMIN_AUTH_TOKEN?.trim() &&
    process.env.MCP_AUTH_TOKEN?.trim() &&
    !fallbackOptIn
  ) {
    const res = adminMisconfiguredResponse(request);
    return finalize(new NextResponse(res.body, { status: res.status, headers: res.headers }));
  }

  if (adminGated && adminSet.tokens.length === 0) {
    // Misconfiguration: admin surface exists but no admin token (e.g. an
    // MCP_AUTH_TOKEN that only lists device keys). Never fall through to
    // serving the page unauthenticated.
    return finalize(
      new NextResponse(
        JSON.stringify({
          error: "Admin auth not configured. Set ADMIN_AUTH_TOKEN.",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      )
    );
  }

  if (adminGated) {
    let matched = matchedAdminToken(request, adminSet.tokens);
    // A-01: a revoked main key (rotated, revoked) no longer opens the dashboard.
    if (matched && adminSet.source === "main" && (await isTokenRevokedEdge(matched))) {
      matched = null;
    }
    if (!matched) {
      // For browser-facing dashboard paths, render an HTML sign-in page so
      // the user has a recoverable action instead of a dead-end 401. JSON
      // API consumers (curl, fetch, MCP clients hitting /api/config/*)
      // still get a machine-friendly text response so they fail loudly.
      const isApiPath = pathname.startsWith("/api/");
      if (isApiPath) {
        return finalize(
          new NextResponse(
            "Unauthorized — use Authorization header or ?token= to access the dashboard",
            { status: 401, headers: { "Content-Type": "text/plain" } }
          )
        );
      }
      // Strip any existing `?token=` from the return path — the form
      // submits a fresh value and we don't want to leak the bad one back.
      const returnUrl = new URL(request.url);
      returnUrl.searchParams.delete("token");
      const returnPath = returnUrl.pathname + returnUrl.search;
      // TRU-04: approval links are opened from the AI client (claude.ai,
      // ChatGPT…), a cross-site navigation on which browsers withhold the
      // SameSite=Strict admin cookie. Re-request the same URL once from our
      // own origin (a same-site navigation carries the cookie); a second
      // miss falls through to the sign-in page below.
      // Same for the OAuth consent page, reached from the MCP client's site.
      if (
        (pathname.startsWith("/approve/") || pathname === "/oauth/authorize") &&
        request.method === "GET" &&
        request.headers.get("sec-fetch-site") === "cross-site"
      ) {
        return finalize(
          new NextResponse(renderSameSiteBounce(returnPath), {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "Referrer-Policy": "no-referrer",
            },
          })
        );
      }
      return finalize(
        new NextResponse(renderSignInPage(returnPath, nonce), {
          status: 401,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        })
      );
    }

    // If authorized via query token, set the cookie AND redirect to the
    // same path with `?token=` stripped. Two wins: (1) the token doesn't
    // linger in browser history / Referer headers / shared URLs, (2) the
    // URL bar is clean for the user who just finished /welcome and
    // clicked "Open dashboard". Browser follows the redirect with the
    // freshly-set cookie, second hit passes the auth check without the
    // query param.
    // SEC-12: multi-token lists — compare against each listed token and
    // store only the token that matched (never the whole list).
    const queryToken = request.nextUrl.searchParams.get("token")?.trim();
    if (queryToken && safeEqual(queryToken, matched)) {
      const cleanUrl = new URL(request.url);
      cleanUrl.searchParams.delete("token");
      const res = finalize(NextResponse.redirect(cleanUrl));
      // Phase 50 / BRAND-02: dual-write the admin cookie under both the
      // modern `kebab_admin_token` and legacy `mymcp_admin_token` names.
      // Existing sessions with only the legacy cookie keep working during
      // the 2-release transition; new sessions are recognized by either.
      // Strict: the dashboard is never legitimately loaded by following a
      // link from another site. Blocks the CSRF vector on PUT /api/config/env
      // even without a CSRF token.
      // Cookie lifetime: defaults to 7 days, overridable via
      // KEBAB_COOKIE_MAX_AGE_DAYS for personal instances that don't want to
      // re-paste the token every week. Clamped to [1, 365] to avoid foot-guns
      // (negative = session cookie surprise; >1y = browsers cap silently).
      const cookieDaysRaw = Number(process.env.KEBAB_COOKIE_MAX_AGE_DAYS);
      const cookieDays =
        Number.isFinite(cookieDaysRaw) && cookieDaysRaw > 0
          ? Math.min(Math.max(Math.floor(cookieDaysRaw), 1), 365)
          : 7;
      const cookieOpts = {
        httpOnly: true,
        sameSite: "strict" as const,
        secure: true,
        path: "/",
        maxAge: 60 * 60 * 24 * cookieDays,
      };
      res.cookies.set("kebab_admin_token", matched, cookieOpts);
      res.cookies.set("mymcp_admin_token", matched, cookieOpts);
      return res;
    }
  }

  return passthrough();
}

/**
 * Matcher: we need CSP on every HTML response (so the nonce reaches the
 * React tree) AND we need the original auth logic to keep firing on
 * /config and /setup. Exclude Next internals and static assets so the
 * middleware doesn't fire for every JS chunk.
 */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/|.*\\..*).*)", "/api/config/:path*"],
};
