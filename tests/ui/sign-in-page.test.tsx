/**
 * @vitest-environment jsdom
 */
/**
 * UX audit 2026-11 (U26, U27, U18) — the sign-in page served by proxy.ts
 * shares the dashboard's identity: the sidebar's logo mark (no emoji), the
 * blue primary token, the dashboard's type scale, both themes; the token
 * field says "Paste your admin token".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";
import { THEME_TOKENS } from "@/core/constants/theme-tokens";

function makeReq(url: string): NextRequest {
  const u = new URL(url);
  return {
    nextUrl: u,
    url: u.toString(),
    method: "GET",
    headers: new Headers({ accept: "text/html" }),
    cookies: { get: () => undefined },
  } as unknown as NextRequest;
}

describe("sign-in page", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    vi.resetModules();
    vi.doMock("@/core/first-run-edge", () => ({
      ensureBootstrapRehydratedFromUpstash: vi.fn(async () => undefined),
      getEdgeBootstrapAuthToken: (): string | null => null,
    }));
    process.env.MCP_AUTH_TOKEN = "admin-token";
  });
  afterEach(() => {
    vi.doUnmock("@/core/first-run-edge");
    process.env = { ...saved };
  });

  async function page(): Promise<Document> {
    const { proxy } = await import("@/../proxy");
    const res = await proxy(makeReq("https://example.test/config?tab=health"));
    expect(res.status).toBe(401);
    const html = await res.text();
    expect(html).not.toContain("admin-token");
    return new DOMParser().parseFromString(html, "text/html");
  }

  it("uses the dashboard's logo mark, not the emoji", async () => {
    const doc = await page();
    expect(doc.body.textContent).not.toContain("🥙");
    const mark = doc.querySelector(".mark svg");
    expect(mark).not.toBeNull();
    expect(mark?.getAttribute("viewBox")).toBe("0 0 100 112");
    expect(doc.querySelector(".brand-name")?.textContent).toBe("Doggybrain");
  });

  it("uses the dashboard's tokens in both themes (blue primary, no orange)", async () => {
    const doc = await page();
    const css = doc.querySelector("style")?.textContent ?? "";
    expect(css).toContain(`--color-accent: ${THEME_TOKENS.light.accent}`);
    expect(css).toContain(`--color-accent: ${THEME_TOKENS.dark.accent}`);
    expect(css).toContain("prefers-color-scheme: dark");
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toMatch(/button\s*{[^}]*background: var\(--color-accent\)/);
    expect(css).toMatch(/body\s*{[^}]*background: var\(--color-bg-app\)/);
    expect(css).not.toMatch(/#d97706|#b45309/i);
    // The dashboard's page-title size.
    expect(css).toMatch(/h1\s*{[^}]*font-size: 26px/);
  });

  it("the token field says what to paste, and keeps the return path", async () => {
    const doc = await page();
    const input = doc.querySelector("input#token");
    expect(input?.getAttribute("placeholder")).toBe("Paste your admin token");
    expect(doc.querySelector('label[for="token"]')?.textContent).toBe("Admin token");
    expect(doc.querySelector("form")?.getAttribute("action")).toBe("/config");
    expect(doc.querySelector('input[type="hidden"][name="tab"]')?.getAttribute("value")).toBe(
      "health"
    );
    expect(doc.body.innerHTML).not.toContain("kebab-mcp_");
  });
});
