/**
 * AGT-05 (b) — tools that load a URL refuse this instance's own origins:
 * the request origin, the configured public origin, the Vercel URLs of the
 * deployment, and localhost on the current port — on the first URL and on
 * every redirect hop the SSRF guard re-validates.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Deterministic SSRF guard: only the sync classifier, no real DNS.
vi.mock("@/core/url-safety", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/core/url-safety")>();
  return {
    ...actual,
    isPublicUrl: async (url: string, opts: Parameters<typeof actual.isPublicUrlSync>[1]) =>
      actual.isPublicUrlSync(url, opts),
  };
});

import { isInstanceUrl, toolUrlSafety } from "@/core/instance-origins";
import { isPublicUrlSync } from "@/core/url-safety";
import { safeFetch } from "@/core/safe-fetch";
import { runWithRequestOrigin } from "@/core/request-context";
import { fetchHtmlWithCookie } from "@/connectors/paywall/lib/fetch-html";
import { validatePublicUrl } from "@/connectors/browser/lib/browserbase";
import { invokeApiTool } from "@/connectors/api/lib/invoke";
import { resolveLinkedinShortlink } from "@/connectors/apify/tools/linkedin-post";
import { handleSaveArticle } from "@/connectors/vault/tools/save-article";

const ENV_KEYS = [
  "KEBAB_PUBLIC_URL",
  "VERCEL_URL",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_BRANCH_URL",
  "VERCEL_ENV",
  "PORT",
];

beforeEach(() => {
  for (const k of ENV_KEYS) vi.stubEnv(k, "");
});

/** Each origin of the instance, and how it is configured. */
const ORIGINS: [string, () => void, string][] = [
  [
    "configured public origin",
    () => vi.stubEnv("KEBAB_PUBLIC_URL", "https://house.example.com"),
    "https://house.example.com/approve/abc?sig=1",
  ],
  [
    "Vercel deployment URL",
    () => vi.stubEnv("VERCEL_URL", "kebab-abc123.vercel.app"),
    "https://kebab-abc123.vercel.app/config",
  ],
  [
    "Vercel production URL",
    () => vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "kebab.vercel.app"),
    "https://kebab.vercel.app/api/approvals/x",
  ],
  [
    "Vercel branch URL",
    () => vi.stubEnv("VERCEL_BRANCH_URL", "kebab-git-main.vercel.app"),
    "https://kebab-git-main.vercel.app/",
  ],
  [
    "localhost on the current port",
    () => vi.stubEnv("PORT", "4321"),
    "http://localhost:4321/approve/abc",
  ],
];

describe("AGT-05 — isInstanceUrl", () => {
  it.each(ORIGINS)("AGT-05 — refuses the %s", (_name, configure, url) => {
    expect(isInstanceUrl(url)).toBe(false);
    configure();
    expect(isInstanceUrl(url)).toBe(true);
    expect(isPublicUrlSync(url, toolUrlSafety({ allowLoopback: true }))).toMatchObject({
      ok: false,
      error: { code: "own_origin" },
    });
  });

  it("AGT-05 — refuses the origin of the current request", () => {
    const url = "https://my-house.example.org/approve/abc?sig=1";
    expect(isInstanceUrl(url)).toBe(false);
    runWithRequestOrigin("https://my-house.example.org", () => {
      expect(isInstanceUrl(url)).toBe(true);
      expect(isInstanceUrl("https://elsewhere.example.org/")).toBe(false);
    });
  });

  it("AGT-05 — a public host of the instance is refused on any scheme, port, case or spelling", () => {
    vi.stubEnv("KEBAB_PUBLIC_URL", "https://house.example.com");
    for (const url of [
      "http://house.example.com/",
      "https://HOUSE.example.com/x",
      "https://house.example.com:8443/x",
      "https://house.example.com./x",
      "https://user:pw@house.example.com/x",
    ]) {
      expect(isInstanceUrl(url), url).toBe(true);
    }
    expect(isInstanceUrl("https://house.example.com.evil.net/")).toBe(false);
    expect(isInstanceUrl("https://nothouse.example.com/")).toBe(false);
  });

  it("AGT-05 — localhost is refused on the current port only, under every loopback name", () => {
    vi.stubEnv("PORT", "4321");
    for (const host of [
      "localhost",
      "127.0.0.1",
      "[::1]",
      "0.0.0.0",
      "app.localhost",
      "127.1.2.3",
    ]) {
      expect(isInstanceUrl(`http://${host}:4321/`), host).toBe(true);
      expect(isInstanceUrl(`http://${host}:9999/`), host).toBe(false);
    }
    // Default port when PORT is not set.
    vi.stubEnv("PORT", "");
    expect(isInstanceUrl("http://localhost:3000/config")).toBe(true);
    // A dev server reached on another local port: the request origin's port counts.
    runWithRequestOrigin("http://localhost:3001", () => {
      expect(isInstanceUrl("http://127.0.0.1:3001/approve/x")).toBe(true);
    });
  });

  it("AGT-05 — no allow option lifts it; a plain SSRF check without it is unchanged", () => {
    vi.stubEnv("PORT", "4321");
    const own = "http://localhost:4321/approve/abc";
    const opts = { allowLoopback: true, allowPrivateNetwork: true, allowCloudMetadata: true };
    expect(isPublicUrlSync(own, toolUrlSafety(opts)).ok).toBe(false);
    // The app's own server-side fetches do not pass `toolUrlSafety`.
    expect(isPublicUrlSync(own, opts).ok).toBe(true);
    expect(isPublicUrlSync("https://example.com/", toolUrlSafety()).ok).toBe(true);
  });
});

describe("AGT-05 — refused on every redirect hop", () => {
  const hops: string[] = [];
  let routes: Record<string, () => Response>;

  beforeEach(() => {
    hops.length = 0;
    routes = {};
    vi.stubEnv("KEBAB_PUBLIC_URL", "https://house.example.com");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const key = String(url);
        hops.push(key);
        const route = routes[key];
        return route ? route() : new Response("<html><body>ok</body></html>", { status: 200 });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const redirect = (location: string) => () =>
    new Response(null, { status: 302, headers: { location } });

  it.each(ORIGINS)(
    "AGT-05 — safeFetch refuses the %s as a first hop and as a redirect target",
    async (_n, configure, own) => {
      configure();
      const opts = { urlSafety: toolUrlSafety({ allowLoopback: true }) };
      await expect(safeFetch(own, {}, opts)).rejects.toThrow(
        /URL rejected: Access to this Kebab House/
      );
      expect(hops).toEqual([]);

      routes["https://public.example.net/a"] = redirect("https://public.example.net/b");
      routes["https://public.example.net/b"] = redirect(own);
      await expect(safeFetch("https://public.example.net/a", {}, opts)).rejects.toThrow(
        /Redirect target rejected: Access to this Kebab House/
      );
      // Both public hops were fetched; the instance never was.
      expect(hops).toEqual(["https://public.example.net/a", "https://public.example.net/b"]);
    }
  );

  it("AGT-05 — a relative redirect on a public host is still followed", async () => {
    routes["https://public.example.net/a"] = redirect("/b");
    const { finalUrl } = await safeFetch(
      "https://public.example.net/a",
      {},
      { urlSafety: toolUrlSafety() }
    );
    expect(finalUrl).toBe("https://public.example.net/b");
  });

  it("AGT-05 — the article reader refuses the instance directly and after a redirect", async () => {
    await expect(
      fetchHtmlWithCookie("https://house.example.com/approve/x", "sid=1")
    ).rejects.toThrow(/this Kebab House instance/);
    expect(hops).toEqual([]);
    routes["https://medium.example.net/post"] = redirect(
      "https://house.example.com/approve/x?sig=1"
    );
    await expect(fetchHtmlWithCookie("https://medium.example.net/post", "sid=1")).rejects.toThrow(
      /this Kebab House instance/
    );
    expect(hops).toEqual(["https://medium.example.net/post"]);
  });

  it("AGT-05 — the browser tools refuse the instance", async () => {
    await expect(validatePublicUrl("https://house.example.com/approve/x?sig=1")).rejects.toThrow(
      /this Kebab House instance/
    );
    await expect(validatePublicUrl("https://example.com/")).resolves.toBeUndefined();
  });

  it("AGT-05 — an API tool refuses the instance, directly and after a redirect, even with local access on", async () => {
    vi.stubEnv("KEBAB_API_CONN_ALLOW_LOCAL", "1");
    vi.stubEnv("PORT", "4321");
    const tool = {
      id: "t",
      connectionId: "c",
      name: "probe",
      description: "",
      method: "GET" as const,
      pathTemplate: "/approve/x",
      arguments: [],
      queryTemplate: {},
      bodyTemplate: "",
      readOrWrite: "read" as const,
      destructive: false,
      timeoutMs: 5000,
      createdAt: "",
      updatedAt: "",
    };
    const conn = (baseUrl: string) => ({
      id: "c",
      name: "c",
      baseUrl,
      auth: { type: "none" as const },
      headers: {},
      timeoutMs: 5000,
      createdAt: "",
      updatedAt: "",
    });
    for (const base of [
      "https://house.example.com",
      "http://localhost:4321",
      "http://127.0.0.1:4321",
    ]) {
      await expect(invokeApiTool(conn(base), tool, {}), base).rejects.toThrow(
        /this Kebab House instance/
      );
    }
    expect(hops).toEqual([]);
    routes["https://api.example.net/approve/x"] = redirect("http://localhost:4321/approve/x");
    await expect(invokeApiTool(conn("https://api.example.net"), tool, {})).rejects.toThrow(
      /Redirect target rejected: Access to this Kebab House/
    );
    expect(hops).toEqual(["https://api.example.net/approve/x"]);
  });

  it("AGT-05 — the LinkedIn short-link resolver never lands on the instance", async () => {
    routes["https://lnkd.in/abc"] = redirect("https://house.example.com/approve/x");
    // A refused hop falls back to the original URL: the instance is not fetched.
    expect(await resolveLinkedinShortlink("https://lnkd.in/abc")).toBe("https://lnkd.in/abc");
    expect(hops).toEqual(["https://lnkd.in/abc"]);
  });

  it("AGT-05 — save_article refuses the instance before calling the reader", async () => {
    await expect(
      handleSaveArticle({ url: "https://house.example.com/approve/x?sig=1" })
    ).rejects.toThrow(/this Kebab House instance/);
    expect(hops).toEqual([]);
  });
});
