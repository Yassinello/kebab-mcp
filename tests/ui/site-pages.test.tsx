/**
 * @vitest-environment jsdom
 *
 * The public site's secondary pages: /how-it-works (a docs page: sections
 * with anchors, a sidebar, the Vercel button first in Set up, the cockpit
 * screenshots) and /manifesto (the text, the signature). Showcase-only
 * behaviour is in site-showcase-only.test.tsx.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render, within } from "@testing-library/react";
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
import { SECTIONS } from "@/../app/how-it-works/sections";
import { COCKPIT_SHOTS } from "@/../app/how-it-works/cockpit-shots";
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

  it("renders every section with its anchor, in order, and the sidebar links them", async () => {
    const { container } = render(await HowItWorksPage());
    expect(SECTIONS.map((s) => s.id)).toEqual([
      "in-one-minute",
      "architecture",
      "the-cockpit",
      "profiles-and-the-leash",
      "memory-and-search",
      "set-up",
      "privacy-and-security",
      "faq",
    ]);
    const ids = [...container.querySelectorAll("article section[id]")].map((s) => s.id);
    expect(ids).toEqual(SECTIONS.map((s) => s.id));
    const toc = within(container).getByRole("navigation", { name: "On this page" });
    expect([...toc.querySelectorAll("ol a")].map((a) => a.getAttribute("href"))).toEqual(
      SECTIONS.map((s) => `#${s.id}`)
    );
    // Each section heading is labelled and links to itself.
    for (const s of SECTIONS) {
      const h2 = container.querySelector(`#${s.id} h2`)!;
      expect(h2.querySelector("a")?.getAttribute("href")).toBe(`#${s.id}`);
      expect(h2.textContent).toBe(s.label);
    }
  });

  it("puts the Vercel Deploy button first in Set up", async () => {
    const { container } = render(await HowItWorksPage());
    const setUp = container.querySelector<HTMLElement>("#set-up")!;
    const deploy = within(setUp).getByRole("link", { name: "Deploy with Vercel" });
    expect(deploy.getAttribute("href")).toBe(VERCEL_DEPLOY_BUTTON_URL);
    const firstLink = setUp.querySelector("a:not([href^='#'])");
    expect(firstLink).toBe(deploy);
    const steps = [...setUp.querySelectorAll("ol > li h3")].map((h) => h.textContent);
    expect(steps).toEqual([
      "Deploy",
      "Open /welcome",
      "Name your assistant",
      "Connect Claude",
      "Connect ChatGPT",
      "Say the phrase",
    ]);
    expect(setUp.textContent).toContain("Coming soon");
    expect(setUp.textContent).toContain("Railway");
  });

  it("draws the architecture and shows four annotated cockpit screenshots, lazy past the first", async () => {
    const { container } = render(await HowItWorksPage());
    expect(
      within(container).getByRole("img", { name: /^How Doggybrain fits together/ })
    ).toBeInTheDocument();
    const imgs = [...container.querySelectorAll<HTMLImageElement>("#the-cockpit img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(
      ["overview", "inbox", "profiles", "memory"].map((n) => `/how-it-works/${n}.webp`)
    );
    for (const [i, img] of imgs.entries()) {
      expect(img.alt.length).toBeGreaterThan(60);
      expect(img.getAttribute("loading")).toBe(i === 0 ? "eager" : "lazy");
      expect(img.getAttribute("width")).toBe("1600");
    }
    for (const shot of COCKPIT_SHOTS) {
      expect(readFileSync(path.join(ROOT, "public", shot.src)).length).toBeGreaterThan(1000);
      for (const n of shot.notes) {
        expect(n.x).toBeGreaterThanOrEqual(0);
        expect(n.x).toBeLessThanOrEqual(100);
      }
    }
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

  it("is 600 to 900 words, and docs/manifesto.md carries the same text", () => {
    const words = MANIFESTO.map((b) => b.text)
      .join(" ")
      .split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(600);
    expect(words).toBeLessThanOrEqual(900);
    const md = readFileSync(path.join(ROOT, "docs/manifesto.md"), "utf8");
    for (const b of MANIFESTO) expect(md).toContain(b.text);
    expect(md).toContain(SIGNATURE.name);
  });
});
