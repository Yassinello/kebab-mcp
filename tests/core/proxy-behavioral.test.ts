/**
 * Phase 50 / COV-03 — proxy.ts middleware behavioral test.
 *
 * Replaces the Phase 40 grep-contract coverage of proxy.ts (TEST-04)
 * with a true behavioral test that exercises the three documented
 * branches in the middleware:
 *
 *   1. Rehydrate path — first cold-lambda request with no MCP_AUTH_TOKEN
 *      in process.env. Middleware calls ensureBootstrapRehydratedFromUpstash,
 *      which populates process.env from KV if present.
 *   2. KV-alias path — admin-gated request with a cookie matching the
 *      rehydrated admin token. Middleware authorizes and lets the
 *      request through.
 *   3. Early-return path — request carries a ?token= query param that
 *      matches; middleware returns a redirect + Set-Cookie without
 *      touching KV.
 *
 * Negative coverage: unauthorized request on /config returns 401.
 *
 * Uses vi.mock at the module boundary so we directly control what the
 * rehydrate helper + request.cookies see. No HTTP server startup.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";

type RehydrateMock = ReturnType<typeof vi.fn>;
/** Token ids (raw tokens here) the mocked KV says are revoked. */
const revokedTokens = new Set<string>();

describe("Phase 50 / COV-03 — proxy.ts middleware behavioral coverage", () => {
  const savedEnv = { ...process.env };
  let rehydrateMock: RehydrateMock;

  beforeEach(async () => {
    // Reset module graph so the vi.mock() below takes effect on
    // proxy's ensureBootstrapRehydratedFromUpstash import.
    vi.resetModules();
    rehydrateMock = vi.fn(async () => undefined);
    vi.doMock("@/core/first-run-edge", () => ({
      ensureBootstrapRehydratedFromUpstash: rehydrateMock,
      getEdgeBootstrapAuthToken: (): string | null => null,
      isTokenRevokedEdge: async (t: string) => revokedTokens.has(t),
    }));
    revokedTokens.clear();

    // Clean process.env for each test — each test sets its own shape.
    for (const k of [
      "MCP_AUTH_TOKEN",
      "ADMIN_AUTH_TOKEN",
      "INSTANCE_MODE",
      "VERCEL",
      "NODE_ENV",
      "UPSTASH_REDIS_REST_URL",
    ]) {
      delete process.env[k];
    }
  });

  afterEach(() => {
    vi.doUnmock("@/core/first-run-edge");
    process.env = { ...savedEnv };
  });

  function makeReq(
    url: string,
    opts: { headers?: Record<string, string>; cookies?: Record<string, string> } = {}
  ): NextRequest {
    const headers = new Headers(opts.headers ?? {});
    if (opts.cookies) {
      const cookieHeader = Object.entries(opts.cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("; ");
      headers.set("cookie", cookieHeader);
    }
    // Mimic NextRequest shape enough for proxy.ts to read nextUrl,
    // headers, cookies.
    const u = new URL(url);
    return {
      nextUrl: u,
      url: u.toString(),
      headers,
      cookies: {
        get: (name: string) => {
          const match = (headers.get("cookie") || "").match(
            new RegExp(`(?:^|;\\s*)${name}=([^;]+)`)
          );
          return match?.[1] ? { name, value: decodeURIComponent(match[1]) } : undefined;
        },
      },
    } as unknown as NextRequest;
  }

  it("rehydrate branch — every request hits ensureBootstrapRehydratedFromUpstash exactly once", async () => {
    process.env.MCP_AUTH_TOKEN = "admin-token";
    const { proxy } = await import("@/../proxy");

    const req = makeReq("https://example.test/config", {
      cookies: { kebab_admin_token: "admin-token" },
    });
    await proxy(req);

    expect(rehydrateMock).toHaveBeenCalledTimes(1);
  });

  it("kv-alias / cookie-auth branch — admin cookie allows /config access", async () => {
    process.env.MCP_AUTH_TOKEN = "admin-token";
    const { proxy } = await import("@/../proxy");

    const req = makeReq("https://example.test/config", {
      cookies: { kebab_admin_token: "admin-token" },
    });
    const res = await proxy(req);

    // Authorized → passthrough (status unset → 200 chain). The response
    // carries the CSP + x-request-id headers (finalize()).
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toMatch(/default-src 'self'/);
  });

  it("early-return branch — ?token= query param sets cookie + redirects (token stripped)", async () => {
    process.env.MCP_AUTH_TOKEN = "admin-token";
    const { proxy } = await import("@/../proxy");

    const req = makeReq("https://example.test/config?token=admin-token");
    const res = await proxy(req);

    // 307/308 redirect with token-stripped location.
    expect([307, 308]).toContain(res.status);
    const loc = res.headers.get("location") || "";
    expect(loc).toMatch(/\/config/);
    expect(loc).not.toMatch(/token=/);

    // Set-Cookie emits BOTH modern + legacy (Phase 50 / BRAND-02).
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith("kebab_admin_token=admin-token"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("mymcp_admin_token=admin-token"))).toBe(true);
  });

  it("unauthorized branch — /config with no token returns 401", async () => {
    process.env.MCP_AUTH_TOKEN = "admin-token";
    const { proxy } = await import("@/../proxy");

    const req = makeReq("https://example.test/config");
    const res = await proxy(req);

    expect(res.status).toBe(401);
    // Sanitized body — no token leak.
    const body = await res.text();
    expect(body).not.toContain("admin-token");
  });

  it("legacy cookie (mymcp_admin_token) still accepted during BRAND-02 transition", async () => {
    process.env.MCP_AUTH_TOKEN = "admin-token";
    const { proxy } = await import("@/../proxy");

    const req = makeReq("https://example.test/config", {
      cookies: { mymcp_admin_token: "admin-token" },
    });
    const res = await proxy(req);

    expect(res.status).toBe(200);
  });

  it("A-01 — of a multi-token MCP_AUTH_TOKEN, only the main key opens the dashboard", async () => {
    // Comma-separated multi-device deploy: the first legacy token is the
    // main key; the others are device keys (they work on /api/mcp only).
    process.env.MCP_AUTH_TOKEN = "kbm_managed-device, main-token, device-b-token";
    const { proxy } = await import("@/../proxy");

    const main = makeReq("https://example.test/config", {
      cookies: { kebab_admin_token: "main-token" },
    });
    expect((await proxy(main)).status).toBe(200);

    for (const device of ["device-b-token", "kbm_managed-device", "device-c-token"]) {
      const req = makeReq("https://example.test/config", {
        cookies: { kebab_admin_token: device },
      });
      expect((await proxy(req)).status).toBe(401);
    }
  });

  it("A-01 — even with KEBAB_ADMIN_TOKEN_FALLBACK=1 in production, a device key is refused", async () => {
    process.env.MCP_AUTH_TOKEN = "main-token,device-b-token";
    process.env.VERCEL = "1";
    process.env.KEBAB_ADMIN_TOKEN_FALLBACK = "1";
    const { proxy } = await import("@/../proxy");
    const viaHeader = makeReq("https://example.test/api/config/env", {
      headers: { authorization: "Bearer device-b-token" },
    });
    expect((await proxy(viaHeader)).status).toBe(401);
    const viaQuery = await proxy(makeReq("https://example.test/config?token=device-b-token"));
    expect(viaQuery.status).toBe(401);
    expect(viaQuery.headers.get("set-cookie")).toBeNull();
    delete process.env.KEBAB_ADMIN_TOKEN_FALLBACK;
  });

  it("A-01 — a revoked (tombstoned) main key stops opening the dashboard at once", async () => {
    process.env.MCP_AUTH_TOKEN = "main-token";
    revokedTokens.add("main-token");
    const { proxy } = await import("@/../proxy");
    const res = await proxy(
      makeReq("https://example.test/config", { cookies: { kebab_admin_token: "main-token" } })
    );
    expect(res.status).toBe(401);
  });

  it("first-time setup — missing MCP_AUTH_TOKEN redirects /config → /welcome", async () => {
    // No MCP_AUTH_TOKEN and no INSTANCE_MODE — first-run path.
    const { proxy } = await import("@/../proxy");

    const req = makeReq("https://example.test/config");
    const res = await proxy(req);

    expect([307, 308]).toContain(res.status);
    const loc = res.headers.get("location") || "";
    expect(loc).toMatch(/\/welcome/);
  });

  it("showcase mode — /welcome redirects to / (public template deploys)", async () => {
    process.env.INSTANCE_MODE = "showcase";
    const { proxy } = await import("@/../proxy");

    const req = makeReq("https://example.test/welcome");
    const res = await proxy(req);

    expect([307, 308]).toContain(res.status);
    const loc = res.headers.get("location") || "";
    expect(loc).toMatch(/https:\/\/example\.test\/?$/);
  });

  // ── SEC-12 (2026-11 audit) ─────────────────────────────────────────
  it("SEC-12: in production, MCP_AUTH_TOKEN alone does not open the dashboard", async () => {
    process.env.MCP_AUTH_TOKEN = "device-token";
    process.env.VERCEL = "1";
    const { proxy } = await import("@/../proxy");
    const res = await proxy(
      makeReq("https://example.test/config", { cookies: { kebab_admin_token: "device-token" } })
    );
    expect(res.status).toBe(503);
  });

  it("SEC-12: ADMIN_AUTH_TOKEN set → MCP token is not an admin credential, admin token is", async () => {
    process.env.MCP_AUTH_TOKEN = "device-token";
    process.env.ADMIN_AUTH_TOKEN = "admin-token";
    process.env.VERCEL = "1";
    const { proxy } = await import("@/../proxy");
    const denied = await proxy(
      makeReq("https://example.test/config", { cookies: { kebab_admin_token: "device-token" } })
    );
    expect(denied.status).toBe(401);
    const ok = await proxy(
      makeReq("https://example.test/config", { cookies: { kebab_admin_token: "admin-token" } })
    );
    expect(ok.status).toBe(200);
  });

  it("SEC-12: explicit KEBAB_ADMIN_TOKEN_FALLBACK=1 keeps the shared-token setup working", async () => {
    process.env.MCP_AUTH_TOKEN = "device-token";
    process.env.VERCEL = "1";
    process.env.KEBAB_ADMIN_TOKEN_FALLBACK = "1";
    const { proxy } = await import("@/../proxy");
    const res = await proxy(
      makeReq("https://example.test/config", { cookies: { kebab_admin_token: "device-token" } })
    );
    expect(res.status).toBe(200);
    delete process.env.KEBAB_ADMIN_TOKEN_FALLBACK;
  });

  it("SEC-12: ?token= with a multi-token list stores only the matched token", async () => {
    process.env.ADMIN_AUTH_TOKEN = "tok-one,tok-two";
    const { proxy } = await import("@/../proxy");
    const res = await proxy(makeReq("https://example.test/config?token=tok-two"));
    expect([307, 308]).toContain(res.status);
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith("kebab_admin_token=tok-two;"))).toBe(true);
    expect(cookies.some((c) => c.includes("tok-one"))).toBe(false);
  });

  it("SEC-12: an unsafe x-request-id is replaced, a safe one is reflected", async () => {
    process.env.MCP_AUTH_TOKEN = "admin-token";
    const { proxy } = await import("@/../proxy");
    const bad = await proxy(
      makeReq("https://example.test/", { headers: { "x-request-id": "<script>alert(1)</script>" } })
    );
    expect(bad.headers.get("x-request-id")).not.toContain("<script>");
    const good = await proxy(
      makeReq("https://example.test/", { headers: { "x-request-id": "req-123.abc" } })
    );
    expect(good.headers.get("x-request-id")).toBe("req-123.abc");
  });
});
