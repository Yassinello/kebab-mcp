/**
 * @vitest-environment jsdom
 *
 * The public site's secondary pages: /how-it-works (a docs page: sections
 * with anchors, a sidebar, the Vercel button first in Set up, the cockpit
 * screenshots) and /manifesto (the text, the signature). Showcase-only
 * behaviour is in site-showcase-only.test.tsx.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("@/../app/landing/fonts", () => ({
  wix: { variable: "font-wix" },
  signatureFont: { variable: "font-signature" },
}));
vi.mock("@/../app/landing/showcase-gate", () => ({ showcaseOnly: vi.fn(async () => {}) }));
vi.mock("@/../app/landing/github-stars", async (orig) => ({
  ...(await orig<typeof import("@/../app/landing/github-stars")>()),
  getGitHubStars: vi.fn(async () => 42),
}));

import HowItWorksPage, { metadata as hiwMeta } from "@/../app/how-it-works/page";
import ManifestoPage, { metadata as manifestoMeta } from "@/../app/manifesto/page";
import { GROUPS, SECTIONS } from "@/../app/how-it-works/sections";
import { SHOTS, type Shot } from "@/../app/how-it-works/shots";
import { MANIFESTO, SIGNATURE } from "@/../app/manifesto/manifesto-text";
import { VERCEL_DEPLOY_BUTTON_URL } from "@/../app/landing/deploy-url";

afterEach(cleanup);

const ROOT = path.resolve(__dirname, "../..");

describe("/how-it-works", () => {
  it("has its title and the shared header and footer", async () => {
    expect(hiwMeta.title).toBe("How it works — Doggybrain");
    const { container } = render(await HowItWorksPage());
    expect(container.querySelector("h1")?.textContent).toBe(
      "One brain. Every AI client. On your leash."
    );
    expect(container.querySelector('nav[aria-label="Main"]')).not.toBeNull();
    expect(container.querySelector('nav[aria-label="Footer"]')).not.toBeNull();
    expect(
      container.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.textContent
    ).toBe("How it works");
  });

  it("is a guide in four parts, each section with its anchor, in order, linked from the sidebar", async () => {
    const { container } = render(await HowItWorksPage());
    expect(GROUPS.map((g) => g.label)).toEqual(["Understand", "Set up", "Use it", "Trust"]);
    // The user guide covers every page of the dashboard.
    for (const id of [
      "in-one-minute",
      "architecture",
      "a-requests-journey",
      "what-leaves-your-account",
      "set-up",
      "deploy",
      "claim-your-instance",
      "connect-claude",
      "connect-chatgpt",
      "connect-other-clients",
      "first-prompt",
      "updating",
      "troubleshooting",
      "overview",
      "inbox",
      "about-you",
      "skills",
      "memory",
      "connectors",
      "profiles",
      "ai-clients",
      "activity",
      "settings",
      "move-your-brain",
      "privacy-and-security",
      "faq",
      "glossary",
    ])
      expect(SECTIONS.map((s) => s.id)).toContain(id);
    const ids = [...container.querySelectorAll("article section[id]")].map((s) => s.id);
    expect(ids).toEqual(SECTIONS.map((s) => s.id));
    const toc = within(container).getByRole("navigation", { name: "On this page" });
    expect([...toc.querySelectorAll("ul a")].map((a) => a.getAttribute("href"))).toEqual(
      SECTIONS.map((s) => `#${s.id}`)
    );
    // Grouped: one labelled list per part.
    for (const g of GROUPS) expect(within(toc).getByRole("list", { name: g.label })).toBeTruthy();
    // Each section heading is labelled and links to itself; ids are unique.
    for (const s of SECTIONS) {
      const h2 = container.querySelector(`#${s.id} h2`)!;
      expect(h2.querySelector("a")?.getAttribute("href")).toBe(`#${s.id}`);
      expect(h2.textContent).toBe(s.label);
    }
    const allIds = [...container.querySelectorAll("[id]")].map((e) => e.id);
    expect(new Set(allIds).size).toBe(allIds.length);
    // Every in-page link points at an anchor that exists.
    for (const a of container.querySelectorAll<HTMLAnchorElement>('article a[href^="#"]'))
      expect(container.querySelector(a.getAttribute("href")!)).not.toBeNull();
    // Sub-headings deep-link too.
    for (const h3 of container.querySelectorAll("h3[id]"))
      expect(h3.querySelector("a")?.getAttribute("href")).toBe(`#${h3.id}`);
  });

  it("puts the Vercel Deploy button first in Set up, then the steps and the Coming soon box", async () => {
    const { container } = render(await HowItWorksPage());
    const setUp = container.querySelector<HTMLElement>("#set-up")!;
    const deploy = within(setUp).getByRole("link", { name: "Deploy with Vercel" });
    expect(deploy.getAttribute("href")).toBe(VERCEL_DEPLOY_BUTTON_URL);
    const firstLink = setUp.querySelector("a:not([href^='#'])");
    expect(firstLink).toBe(deploy);
    expect(setUp.textContent).toContain("Coming soon");
    expect(setUp.textContent).toContain("Railway");
    expect(within(setUp).getByRole("table", { name: "What it costs" })).toBeTruthy();
    const steps = (id: string) =>
      [...container.querySelectorAll(`#${id} ol > li > h3`)].map((h) => h.textContent);
    expect(steps("deploy")).toEqual([
      "Click Deploy with Vercel",
      "Name the repository",
      "Create the Upstash database",
      "Deploy",
    ]);
    expect(steps("claim-your-instance")).toEqual(["Create your admin key", "Name your assistant"]);
    expect(steps("connect-claude")).toEqual([
      "Add the connector",
      "Authorise",
      "Choose its profile",
    ]);
    expect(container.querySelector("#first-prompt")?.textContent).toContain("Set up my Doggybrain");
  });

  it("gives copyable code blocks for the connector URL and the client commands", async () => {
    const { container } = render(await HowItWorksPage());
    const codes = [...container.querySelectorAll("pre code")].map((c) => c.textContent ?? "");
    expect(codes).toContain("https://your-doggybrain.vercel.app/api/mcp");
    expect(codes.some((c) => c.startsWith("claude mcp add --transport http doggybrain"))).toBe(
      true
    );
    expect(codes.some((c) => c.includes("bearer_token_env_var"))).toBe(true);
    for (const pre of container.querySelectorAll("pre"))
      expect(pre.getAttribute("aria-label")?.length).toBeGreaterThan(5);
  });

  it("draws the architecture and shows the dashboard screenshots: lazy, sized, described, on disk", async () => {
    const { container } = render(await HowItWorksPage());
    expect(
      within(container).getByRole("img", { name: /^How Doggybrain fits together/ })
    ).toBeInTheDocument();
    const imgs = [...container.querySelectorAll<HTMLImageElement>("article img")];
    expect(imgs.length).toBe(Object.keys(SHOTS).length);
    const srcs = imgs.map((i) => i.getAttribute("src"));
    expect(new Set(srcs).size).toBe(srcs.length);
    for (const img of imgs) {
      expect(img.alt.length).toBeGreaterThan(60);
      expect(img.getAttribute("loading")).toBe("lazy");
      expect(Number(img.getAttribute("width"))).toBeGreaterThan(0);
      expect(Number(img.getAttribute("height"))).toBeGreaterThan(0);
      expect(
        img.closest("figure")?.querySelector("figcaption")?.textContent?.length
      ).toBeGreaterThan(10);
    }
    // Each guide page shows its screen.
    for (const [section, src] of [
      ["overview", "overview"],
      ["inbox", "inbox"],
      ["about-you", "about-you"],
      ["skills", "skills"],
      ["memory", "memory-storage"],
      ["connectors", "connectors"],
      ["profiles", "profile-permissions"],
      ["ai-clients", "connect-client"],
      ["activity", "activity"],
      ["settings", "settings"],
      ["claim-your-instance", "welcome-key"],
      ["connect-claude", "consent"],
    ])
      expect(
        container.querySelector(`#${section} img[src="/how-it-works/${src}.webp"]`)
      ).not.toBeNull();
    const files = readdirSync(path.join(ROOT, "public/how-it-works"));
    for (const shot of Object.values(SHOTS) as Shot[]) {
      expect(readFileSync(path.join(ROOT, "public", shot.src)).length).toBeGreaterThan(1000);
      for (const n of shot.notes ?? []) {
        expect(n.x).toBeGreaterThanOrEqual(0);
        expect(n.x).toBeLessThanOrEqual(100);
        expect(n.y).toBeGreaterThanOrEqual(0);
        expect(n.y).toBeLessThanOrEqual(100);
      }
    }
    // No stale picture left in the folder.
    expect(files.sort()).toEqual(
      (Object.values(SHOTS) as Shot[]).map((s) => s.src.replace("/how-it-works/", "")).sort()
    );
  });

  it("has a mobile table of contents: a toggle that names the current section", async () => {
    const { container } = render(await HowItWorksPage());
    const toc = within(container).getByRole("navigation", { name: "On this page" });
    const toggle = within(toc).getByRole("button");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "toc-list");
    // It names the section being read (jsdom has no layout: whichever one it picked).
    expect(SECTIONS.some((x) => toggle.textContent?.endsWith(x.label))).toBe(true);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toc.getAttribute("data-open")).toBe("true");
    fireEvent.click(within(toc).getByRole("link", { name: "Inbox and approvals" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});

describe("/manifesto", () => {
  it("has its title, the text and the signature", async () => {
    expect(manifestoMeta.title).toBe("Manifesto — Doggybrain");
    const { container } = render(await ManifestoPage());
    const text = container.querySelector("article")?.textContent ?? "";
    for (const b of MANIFESTO) expect(text).toContain(b.text);
    expect(container.querySelector("blockquote")?.textContent).toBe(
      "The runtime is a guest. The brain is home."
    );
    const sig = within(container).getByTestId("signature");
    expect(sig.textContent).toBe("Yassine Hamou Tahra");
    expect(SIGNATURE.role).toBe("Founder of Doggybrain");
    expect(sig.parentElement?.textContent).toContain("Founder of Doggybrain");
    expect(
      container.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.textContent
    ).toBe("Manifesto");
  });

  it("is 350 to 600 words, and docs/manifesto.md carries the same text", () => {
    const words = MANIFESTO.map((b) => b.text)
      .join(" ")
      .split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(350);
    expect(words).toBeLessThanOrEqual(600);
    const md = readFileSync(path.join(ROOT, "docs/manifesto.md"), "utf8");
    for (const b of MANIFESTO) expect(md).toContain(b.text);
    expect(md).toContain(SIGNATURE.name);
  });
});
