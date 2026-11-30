/**
 * Audit 2026-11 (A2, contract 2) — notice when an AI client talks to the MCP
 * endpoint with the instance's admin key.
 *
 * When `ADMIN_AUTH_TOKEN` is not set separately, the dashboard accepts the
 * MCP token (or the welcome-minted bootstrap token). A client holding that
 * token can open the dashboard and change devices. We do not refuse such
 * calls (that would break existing setups); we record the last time it
 * happened so the dashboard can warn the owner:
 *
 *   KV `security:admin-token-mcp-last` → ISO timestamp (throttled, 1/hour)
 *
 * The token set mirrors `checkAdminAuth` in auth.ts (which this module must
 * not change): `ADMIN_AUTH_TOKEN || MCP_AUTH_TOKEN || bootstrap token`, with
 * the production refusal of the MCP fallback unless explicitly opted in.
 */

import { getConfig } from "./config-facade";
import { getContextKVStore } from "./request-context";
import { runAfterResponse } from "./after-response";

export const ADMIN_TOKEN_MCP_LAST_KEY = "security:admin-token-mcp-last";

const THROTTLE_MS = 60 * 60 * 1000;

let lastRecordedAt = 0;

/** Test-only: reset the in-process throttle. */
export function __resetAdminTokenUseForTests(): void {
  lastRecordedAt = 0;
}

/**
 * checkAdminAuth answers 503 in this configuration (production, no
 * ADMIN_AUTH_TOKEN, no explicit fallback): no MCP token opens the dashboard.
 */
function mcpFallbackRefused(): boolean {
  const adminEnv = getConfig("ADMIN_AUTH_TOKEN");
  const mcpEnv = getConfig("MCP_AUTH_TOKEN");
  const fallback = getConfig("KEBAB_ADMIN_TOKEN_FALLBACK");
  const fallbackOptIn = fallback === "1" || fallback === "true";
  const isProd = getConfig("NODE_ENV") === "production" || getConfig("VERCEL") === "1";
  return Boolean(isProd && !adminEnv && mcpEnv && !fallbackOptIn);
}

/**
 * AGT-05 — true when EVERY token of `MCP_AUTH_TOKEN` also opens the
 * dashboard (no separate `ADMIN_AUTH_TOKEN`, fallback active): a device key
 * created now would be an admin key too.
 */
export function mcpTokensOpenDashboard(): boolean {
  if (getConfig("ADMIN_AUTH_TOKEN")) return false;
  return !mcpFallbackRefused();
}

/** Token ids that also open the dashboard (same resolution as checkAdminAuth). */
export async function adminTokenIds(): Promise<Set<string>> {
  const adminEnv = getConfig("ADMIN_AUTH_TOKEN");
  const mcpEnv = getConfig("MCP_AUTH_TOKEN");
  // checkAdminAuth answers 503 in this configuration: the MCP token does
  // not open the dashboard.
  if (mcpFallbackRefused()) return new Set();
  // Loaded lazily: auth/first-run pull logging and bootstrap state that the
  // transport module must not load eagerly.
  const [{ parseTokens, tokenId }, { getBootstrapAuthToken }] = await Promise.all([
    import("./auth"),
    import("./first-run"),
  ]);
  const raw = adminEnv || mcpEnv || getBootstrapAuthToken() || "";
  return new Set(parseTokens(raw).map(tokenId));
}

/** True when this MCP caller authenticated with a token that also opens the dashboard. */
export async function isAdminTokenId(callerTokenId: string | null | undefined): Promise<boolean> {
  if (!callerTokenId) return false;
  try {
    return (await adminTokenIds()).has(callerTokenId);
  } catch {
    return false;
  }
}

/**
 * Record, after the response, that an MCP request used the admin key — at
 * most once per hour (in-process and in KV). Never throws, never delays
 * the response.
 */
export function noteAdminTokenMcpUse(callerTokenId: string | null | undefined): void {
  if (!callerTokenId) return;
  if (Date.now() - lastRecordedAt < THROTTLE_MS) return;
  let kv: ReturnType<typeof getContextKVStore>;
  try {
    kv = getContextKVStore();
  } catch {
    return;
  }
  // fire-and-forget OK: observational marker for the dashboard warning; runAfterResponse logs failures
  runAfterResponse(async () => {
    if (!(await isAdminTokenId(callerTokenId))) return;
    const now = Date.now();
    if (now - lastRecordedAt < THROTTLE_MS) return;
    lastRecordedAt = now;
    const prev = await kv.get(ADMIN_TOKEN_MCP_LAST_KEY);
    const prevAt = prev ? Date.parse(prev) : NaN;
    if (Number.isFinite(prevAt) && now - prevAt < THROTTLE_MS) return;
    await kv.set(ADMIN_TOKEN_MCP_LAST_KEY, new Date(now).toISOString());
  }, "security.adminTokenMcpUse");
}

/**
 * AGT-05 (degraded case) — a key that opens the dashboard must never be an
 * `assist` device: setting it is refused (devices.ts). If an entry says so
 * anyway (written by hand, or the admin key was later reused for an agent),
 * the dashboard session that carries this key cannot decide an approval or a
 * proposal: the agent holding it would be approving its own actions.
 *
 * Returns the refusal for such a session, `null` otherwise. The decision
 * routes only accept the cookie session (browserSessionStep), so the cookie
 * is the token to look at.
 */
export async function assistSessionRefusal(request: Request): Promise<Response | null> {
  const [{ readAdminCookie, tokenId }, { accessLevelOf, readDeviceState }] = await Promise.all([
    import("./auth"),
    import("./devices"),
  ]);
  const sessionToken = readAdminCookie(request.headers.get("cookie"));
  if (!sessionToken) return null;
  const state = await readDeviceState(tokenId(sessionToken), getContextKVStore());
  if (state.kind !== "ok" || accessLevelOf(state.entry) !== "assist") return null;
  return new Response(
    JSON.stringify({
      ok: false,
      error: "assist_session",
      message:
        "This dashboard session uses a key that belongs to a client whose profile is Asks first, so it cannot approve or reject anything. Set a separate ADMIN_AUTH_TOKEN for the dashboard and sign in again.",
    }),
    { status: 403, headers: { "content-type": "application/json" } }
  );
}
