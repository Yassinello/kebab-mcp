/**
 * @vitest-environment jsdom
 *
 * The Doggybrain landing ("The Walk"): the six stops, the CTAs, the four
 * leash lengths and the vertical fallback (no JS / reduced motion), which is
 * what renders here: jsdom has no matchMedia, so the engine never goes live.
 */
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Walk, ADOPT_URL, CODE_URL } from "@/../app/landing/walk";
import { LEASHES } from "@/../app/landing/leashes";

afterEach(cleanup);

describe("landing: The Walk", () => {
  it("renders every stop with its copy", () => {
    const { container } = render(<Walk />);
    for (const id of ["meet", "why", "how-it-works", "day", "control", "adopt"]) {
      expect(container.querySelector(`section#${id}`), id).not.toBeNull();
    }
    const text = container.textContent ?? "";
    expect(container.querySelector("h1")?.textContent).toBe("Who's a good brain?");
    expect(text).toContain("One identity, one memory, one skills library, one set of connectors.");
    expect(text).toContain("Let's try the newest AI lab restaurant.");
    expect(text).toContain("Good food. Dangerous kitchen.");
    expect(text).toContain("Better take your brain to go.");
    expect(text).toContain("Your brain deserves to stay close to you.");
    expect(text).toContain("A chief of staff you can reach from whichever AI is open.");
    expect(text).toContain("Planet of the Apes");
    expect(text).toContain("Your lead dog, on a typical day.");
    expect(text).toContain("You hold the leash.");
    expect(text).not.toMatch(/Kebab/);
  });

  it("packs the brain in four tabs, Identity first", () => {
    const { container } = render(<Walk />);
    const tabs = [...container.querySelectorAll<HTMLInputElement>('input[name="bag"]')];
    expect(tabs.map((t) => t.closest("label")?.textContent)).toEqual([
      "Identity",
      "Memory",
      "Skills",
      "Connectors",
    ]);
    expect(tabs[0]?.checked).toBe(true);
    expect(container.textContent).toContain("Who you are. Every AI reads the same page.");
    expect(container.textContent).not.toContain("Profile");
  });

  it("offers four leash lengths, one per product mode", () => {
    const { container } = render(<Walk />);
    const group = container.querySelector('[role="radiogroup"][aria-label="Leash length"]')!;
    const labels = [...group.querySelectorAll("label")].map((l) => l.textContent);
    expect(labels).toEqual([
      "Lead dogActs directly",
      "Short leashAsks first",
      "RetrieverNotes only",
      "WatchdogRead only",
    ]);
    expect(LEASHES.map((l) => l.slack)).toEqual([...LEASHES.map((l) => l.slack)].sort().reverse());
    const control = container.querySelector("#control")!.textContent ?? "";
    expect(control).toContain("Emails and messages still wait for your OK");
    expect(control).toContain("asks you before changing or sending anything");
    expect(control).toContain("Reads, saves notes and facts, can't act in your apps.");
    expect(control).toContain("Reads, changes nothing.");
    expect(control).toContain(
      "One leash per AI: Claude on Lead dog, ChatGPT on Retriever, your Telegram bot on Short leash."
    );
    expect(container.querySelector("#askfirst")).toBeNull();
  });

  it("sends Adopt to the set-up guide and the code link to the repo", () => {
    const { container } = render(<Walk />);
    // Owner decision: "Adopt him, free" opens /how-it-works#set-up, whose
    // first step is the Vercel button (no longer straight to Vercel).
    expect(ADOPT_URL).toBe("/how-it-works#set-up");
    const adopt = [...container.querySelectorAll("a")].filter(
      (a) => a.textContent === "Adopt him, free"
    );
    // header, the big tag, and the game's end card
    expect(adopt).toHaveLength(3);
    for (const a of adopt) expect(a.getAttribute("href")).toBe("/how-it-works#set-up");
    // The header's CTA holds César's leash.
    expect(adopt[0]?.getAttribute("data-w")).toBe("hand");
    // The shared top navigation and footer are on the home too.
    expect(container.querySelector('nav[aria-label="Main"]')).not.toBeNull();
    expect(container.querySelector('nav[aria-label="Footer"]')).not.toBeNull();
    const code = [...container.querySelectorAll("a")].find(
      (a) => a.textContent === "Read the code first"
    );
    expect(code?.getAttribute("href")).toBe(CODE_URL);
    expect(CODE_URL).toBe("https://github.com/Yassinello/doggybrain");
  });

  it("falls back to a readable vertical page: no live layout, content in the DOM", () => {
    const { container } = render(<Walk />);
    const root = container.querySelector("[data-walk]")!;
    // The before-paint script only switches to the live street when motion is allowed.
    const script = root.querySelector("script")!.innerHTML;
    expect(script).toContain("prefers-reduced-motion: reduce");
    // The engine stayed off (no matchMedia here): no forced page height, no live class.
    expect((container.querySelector('[data-w="walk"]') as HTMLElement).style.height).toBe("");
    expect(root.className.split(" ").some((c) => /live/.test(c))).toBe(false);
    // Every plate's content is server-rendered, the restaurant's house rules included.
    expect(container.textContent).toContain("House rules");
    expect(container.textContent).toContain("No sharing with the restaurant next door.");
    expect(container.textContent).toContain("He finds the shortlist in your notes");
    // César and his speech bubble are decoration.
    expect(container.querySelector('[data-w="dog"]')?.getAttribute("aria-hidden")).toBe("true");
  });

  it("the tooltips (César, Every AI client) are buttons that toggle their note", () => {
    const { container } = render(<Walk />);
    const tips = [...container.querySelectorAll<HTMLButtonElement>("[data-tip]")];
    expect(tips.map((t) => t.getAttribute("aria-controls"))).toEqual(["cesar-tip", "clients-tip"]);
    expect(container.querySelector("#clients-tip")?.textContent).toContain(
      "Claude, ChatGPT, Claude Code, Codex, Hermes, OpenClaw."
    );
    for (const tip of tips) {
      expect(tip.tagName).toBe("BUTTON");
      fireEvent.click(tip);
      expect(tip.getAttribute("aria-expanded")).toBe("true");
      fireEvent.keyDown(tip, { key: "Escape" });
      expect(tip.getAttribute("aria-expanded")).toBe("false");
    }
  });

  it("ships the game hidden, started from the stops bar", () => {
    const { container } = render(<Walk />);
    const hud = container.querySelector('nav[aria-label="Stops on the walk"]')!;
    expect(hud.querySelector('[data-w="play"]')?.textContent).toContain("Play with César");
    const game = container.querySelector<HTMLElement>('[data-w="game"]')!;
    expect(game.hidden).toBe(true);
    expect(container.querySelector<HTMLElement>('[data-w="gend"]')?.hidden).toBe(true);
  });
});
