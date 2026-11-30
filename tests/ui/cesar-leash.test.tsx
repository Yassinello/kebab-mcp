/**
 * Redesign 2026-11 — César (six poses, decorative, themable) and the leash
 * icons of the four profile modes (longest = most freedom).
 */
/// <reference lib="dom" />
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { Cesar, CESAR_POSES } from "@/../app/components/cesar";
import { LeashIcon, LEASH_NAMES } from "@/../app/components/leash-icon";
import type { AccessLevel } from "@/core/access-levels";

afterEach(() => cleanup());

describe("<Cesar />", () => {
  it("draws every pose, decorative (aria-hidden), in currentColor, at the asked width", () => {
    for (const pose of CESAR_POSES) {
      const { container, unmount } = render(<Cesar pose={pose} size={90} />);
      const svg = container.querySelector("svg")!;
      expect(svg).toHaveAttribute("aria-hidden", "true");
      expect(svg).toHaveAttribute("data-cesar", pose);
      expect(svg).toHaveAttribute("stroke", "currentColor");
      expect(svg).toHaveAttribute("width", "90");
      expect(svg.querySelectorAll("path").length).toBeGreaterThan(3);
      // Body and collar follow the theme (CSS variables), never a fixed white.
      expect(svg.innerHTML).not.toContain("#fff");
      expect(svg.innerHTML).toContain("var(--color-accent)");
      unmount();
    }
  });

  it("only the walking poses move, and only when asked", () => {
    const still = render(<Cesar pose="walk" />);
    expect(still.container.querySelector(".cesar-leg-a")).toBeNull();
    still.unmount();
    const walking = render(<Cesar pose="walk" animated />);
    expect(walking.container.querySelector(".cesar-leg-a")).not.toBeNull();
    expect(walking.container.querySelector("svg")!.getAttribute("class")).toContain("cesar-motion");
  });
});

describe("<LeashIcon />", () => {
  const order: AccessLevel[] = ["full", "assist", "memory", "read"];
  const tagX = (mode: AccessLevel) => {
    const { container, unmount } = render(<LeashIcon mode={mode} />);
    const circles = container.querySelectorAll("circle");
    const x = Number(circles[circles.length - 1]!.getAttribute("cx"));
    unmount();
    return x;
  };

  it("four lengths: Lead dog the longest … Watchdog the shortest", () => {
    const xs = order.map(tagX);
    expect([...xs].sort((a, b) => b - a)).toEqual(xs);
    expect(new Set(xs).size).toBe(4);
  });

  it("is decorative and names each mode's leash", () => {
    const { container } = render(<LeashIcon mode="assist" size={26} />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("data-leash", "assist");
    expect(svg).toHaveAttribute("width", "26");
    expect(LEASH_NAMES).toEqual({
      full: "Lead dog",
      assist: "Short leash",
      memory: "Retriever",
      read: "Watchdog",
    });
  });
});
