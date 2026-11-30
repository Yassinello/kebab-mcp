/**
 * @vitest-environment jsdom
 *
 * The public site's top navigation and footer (every public page): the
 * links, the "Adopt him, free" CTA (to the set-up guide, holding César's
 * leash on the home), the GitHub star count shown only from 100 stars, and
 * the phone menu (an accessible disclosure).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { SiteHeader } from "@/../app/landing/site-header";
import { SiteFooter } from "@/../app/landing/site-footer";
import { formatStars, getGitHubStars } from "@/../app/landing/github-stars";
import { ADOPT_HREF, LICENSE_URL } from "@/../app/landing/site-links";
import { PRODUCT } from "@/core/constants/brand";

afterEach(cleanup);

const links = (root: HTMLElement) =>
  [...root.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);

describe("site header", () => {
  it("links home, How it works, Manifesto and GitHub, and the CTA goes to the set-up guide", () => {
    const { container } = render(<SiteHeader page="how-it-works" stars={null} />);
    const header = container.querySelector("header")!;
    const main = within(header).getByRole("navigation", { name: "Main" });
    expect(links(main)).toEqual([
      ["How it works", "/how-it-works"],
      ["Manifesto", "/manifesto"],
      ["GitHub", PRODUCT.repoUrl],
    ]);
    expect(header.querySelector('a[href="/"]')?.textContent).toBe("Doggybrain");
    const cta = within(header).getByRole("link", { name: "Adopt him, free" });
    expect(ADOPT_HREF).toBe("/how-it-works#set-up");
    expect(cta.getAttribute("href")).toBe("/how-it-works#set-up");
    // On the home, the walk engine hangs César's leash from this button.
    expect(cta.getAttribute("data-w")).toBe("hand");
    expect(cta.getAttribute("href")).not.toMatch(/vercel\.com/);
    // The current page is marked.
    expect(within(main).getByRole("link", { name: "How it works" })).toHaveAttribute(
      "aria-current",
      "page"
    );
  });

  it("shows no star count under 100 stars, and the count from 100", () => {
    const { container, rerender } = render(<SiteHeader page="home" stars={99} />);
    const gh = () =>
      container.querySelector<HTMLAnchorElement>(
        `nav[aria-label="Main"] a[href="${PRODUCT.repoUrl}"]`
      )!;
    expect(gh().textContent).toBe("GitHub");
    rerender(<SiteHeader page="home" stars={null} />);
    expect(gh().textContent).toBe("GitHub");
    rerender(<SiteHeader page="home" stars={1234} />);
    expect(gh().textContent).toBe("GitHub★ 1.2k stars");
  });

  it("folds the links into a phone menu that opens, closes on Escape and gives focus back", () => {
    const { container } = render(<SiteHeader page="manifesto" stars={null} />);
    const button = container.querySelector<HTMLButtonElement>('button[aria-controls="site-menu"]')!;
    const panel = container.querySelector<HTMLElement>("#site-menu")!;
    expect(button).toHaveAccessibleName("Menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    expect(links(panel).map(([t]) => t)).toEqual(["How it works", "Manifesto", "GitHub"]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
    // The CTA is outside the menu: always visible.
    expect(panel.textContent).not.toContain("Adopt him");
  });
});

describe("site footer", () => {
  it("links How it works, Manifesto, GitHub and the license", () => {
    const { container } = render(<SiteFooter />);
    expect(links(container.querySelector('nav[aria-label="Footer"]')!)).toEqual([
      ["How it works", "/how-it-works"],
      ["Manifesto", "/manifesto"],
      ["GitHub", PRODUCT.repoUrl],
      ["License (AGPL-3.0)", LICENSE_URL],
    ]);
    expect(LICENSE_URL).toBe(`${PRODUCT.repoUrl}/blob/main/LICENSE`);
  });
});

describe("GitHub stars", () => {
  it("formats from 100 stars only", () => {
    expect(formatStars(null)).toBeNull();
    expect(formatStars(0)).toBeNull();
    expect(formatStars(99)).toBeNull();
    expect(formatStars(100)).toBe("100");
    expect(formatStars(999)).toBe("999");
    expect(formatStars(1050)).toBe("1k");
    expect(formatStars(12_345)).toBe("12k");
  });

  it("reads the count from the GitHub API, cached, and falls back to null", async () => {
    const fetchMock = vi.fn(async () => Response.json({ stargazers_count: 321 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await getGitHubStars()).toBe(321);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit & { next?: { revalidate?: number } },
    ];
    expect(url).toBe("https://api.github.com/repos/Yassinello/doggybrain");
    expect(init.next?.revalidate).toBeGreaterThan(0);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("rate limited", { status: 403 }))
    );
    expect(await getGitHubStars()).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ stargazers_count: "many" }))
    );
    expect(await getGitHubStars()).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("offline")))
    );
    expect(await getGitHubStars()).toBeNull();
  });
});
