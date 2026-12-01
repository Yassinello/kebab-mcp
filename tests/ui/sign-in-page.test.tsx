/**
 * @vitest-environment jsdom
 */
/**
 * UX audit 2026-11 (U26, U27, U18) — the sign-in page served by proxy.ts
 * shares the dashboard's identity: the sidebar's logo mark (no emoji), the
 * orange primary token (redesign 2026-11: signature button), the
 * dashboard's type scale, both themes and the owner's Appearance choice;
 * the token field says "Paste your admin token".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { NextRequest } from "next/server";
import { THEME_TOKENS } from "@/core/constants/theme-tokens";
import { MARK } from "@/core/constants/brand-mark";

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
      isTokenRevokedEdge: async () => false,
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
    expect(mark?.getAttribute("viewBox")).toBe(MARK.viewBox);
    expect(doc.querySelector(".brand-name")?.textContent).toBe("Doggybrain");
  });

  it("uses the dashboard's tokens in both themes (orange signature primary, ink links)", async () => {
    const doc = await page();
    const css = doc.querySelector("style")?.textContent ?? "";
    expect(css).toContain(`--color-accent: ${THEME_TOKENS.light.accent}`);
    expect(css).toContain(`--color-accent: ${THEME_TOKENS.dark.accent}`);
    expect(css).toContain("prefers-color-scheme: dark");
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toMatch(/button\s*{[^}]*background: var\(--color-accent\)/);
    expect(css).toMatch(/body\s*{[^}]*background: var\(--color-bg-app\)/);
    expect(css).toMatch(/button\s*{[^}]*box-shadow: 4px 4px 0 var\(--color-sig-shadow\)/);
    // Orange as text is accent-ink (AA), never the accent fill.
    expect(css).toMatch(/details a\s*{[^}]*color: var\(--color-accent-ink\)/);
    // The dashboard's page-title face and size.
    expect(css).toMatch(/h1\s*{[^}]*800 30px\/1.1 "Wix Madefor Display"/);
    // The owner's Appearance choice applies before paint (with the CSP nonce).
    const script = doc.querySelector("head script");
    expect(script?.textContent).toContain("doggybrain-theme");
    expect(script?.getAttribute("nonce")).toBeTruthy();
    // César never appears in security wording.
    expect(doc.querySelector("[data-cesar]")).toBeNull();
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
