/**
 * 2026-11 audit (C1.6): the dashboard's colour tokens (app/globals.css
 * @theme) meet WCAG AA — at least 4.5:1 for normal text — on the
 * backgrounds they are used on.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const css = readFileSync(path.join(__dirname, "../../app/globals.css"), "utf8");

function token(name: string): string {
  const m = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css);
  if (!m) throw new Error(`token --color-${name} not found`);
  return m[1]!.toLowerCase();
}

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** `fg` at `alpha` over `bg` — what Tailwind's `bg-x/10` renders. */
function over(fg: string, bg: string, alpha: number): string {
  const f = rgb(fg);
  const b = rgb(bg);
  return (
    "#" +
    f
      .map((v, i) =>
        Math.round(v * alpha + b[i]! * (1 - alpha))
          .toString(16)
          .padStart(2, "0")
      )
      .join("")
  );
}

function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const AA = 4.5;

describe("theme tokens — WCAG AA contrast", () => {
  it("computes the reference ratios correctly", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    // The audit's measurement of the old muted label colour.
    expect(contrast("#9ca3af", "#ffffff")).toBeCloseTo(2.54, 1);
  });

  const white = () => token("bg");
  const pairs: Array<[string, () => string, () => string]> = [
    ["text on white", () => token("text"), white],
    ["text-dim on white", () => token("text-dim"), white],
    ["text-dim on bg-muted", () => token("text-dim"), () => token("bg-muted")],
    ["text-dim on sidebar", () => token("text-dim"), () => token("bg-sidebar")],
    ["text-muted on white", () => token("text-muted"), white],
    ["text-muted on bg-muted", () => token("text-muted"), () => token("bg-muted")],
    ["text-muted on sidebar", () => token("text-muted"), () => token("bg-sidebar")],
    // Redesign 2026-11: the orange accent is a fill (buttons, focus ring,
    // active bar); orange as text is accent-ink.
    ["accent-ink on white (links, active tab)", () => token("accent-ink"), white],
    [
      "accent-ink on an accent/10 tint",
      () => token("accent-ink"),
      () => over(token("accent"), token("bg-sidebar"), 0.1),
    ],
    ["accent-ink on accent-soft", () => token("accent-ink"), () => token("accent-soft")],
    ["text on the active nav item (accent-soft)", () => token("text"), () => token("accent-soft")],
    ["text-muted on accent-soft", () => token("text-muted"), () => token("accent-soft")],
    ["text-muted on bg-soft", () => token("text-muted"), () => token("bg-soft")],
    // Redesign 2026-11: sidebar, top bar and section labels sit on the warm
    // app background; the current nav item is a beige pill.
    ["text on app background", () => token("text"), () => token("bg-app")],
    ["text-dim on app background", () => token("text-dim"), () => token("bg-app")],
    ["text-muted on app background", () => token("text-muted"), () => token("bg-app")],
    ["accent-ink on app background", () => token("accent-ink"), () => token("bg-app")],
    ["text on active nav pill", () => token("text"), () => token("bg-nav-active")],
    ["text-dim on active nav pill", () => token("text-dim"), () => token("bg-nav-active")],
    ["text-muted on active nav pill", () => token("text-muted"), () => token("bg-nav-active")],
    ["text-dim on nav hover", () => token("text-dim"), () => token("bg-nav-hover")],
    ["green on app background", () => token("green"), () => token("bg-app")],
    ["on-accent on accent (primary button)", () => token("on-accent"), () => token("accent")],
    ["on-status on green", () => token("on-status"), () => token("green")],
    ["on-status on red", () => token("on-status"), () => token("red")],
    ["on-status on orange", () => token("on-status"), () => token("orange")],
    ["green on white", () => token("green"), white],
    ["green pill (green on green-bg)", () => token("green"), () => token("green-bg")],
    ["orange on white", () => token("orange"), white],
    ["orange pill (orange on orange-bg)", () => token("orange"), () => token("orange-bg")],
    [
      "orange-dark on orange/5 banner",
      () => token("orange-dark"),
      () => over(token("orange"), white(), 0.05),
    ],
    ["red on white", () => token("red"), white],
    ["red pill (red on red-bg)", () => token("red"), () => token("red-bg")],
    ["red on red/5 banner", () => token("red"), () => over(token("red"), white(), 0.05)],
    ["white on red (danger button)", white, () => token("red")],
    ["orange (wait) on orange-bg", () => token("orange"), () => token("orange-bg")],
  ];

  for (const [label, fg, bg] of pairs) {
    it(`${label} ≥ ${AA}:1`, () => {
      expect(contrast(fg(), bg())).toBeGreaterThanOrEqual(AA);
    });
  }
});

/**
 * UX audit 2026-11 (U18): the dark theme redefines the same tokens. The
 * `prefers-color-scheme` block and the `data-theme="dark"` block must be
 * identical, and every pair above must also hold in dark — buttons use
 * `on-accent` (dark text on the light accent) instead of white.
 */
function block(selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`${selector} not found`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

function tokensOf(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    out[m[1]!] = m[2]!.toLowerCase();
  }
  return out;
}

describe("dark theme tokens — WCAG AA contrast", () => {
  const media = tokensOf(block(':root:not([data-theme="light"])'));
  const forced = tokensOf(block(':root[data-theme="dark"]'));
  const d = (name: string) => {
    const v = forced[name];
    if (!v) throw new Error(`dark token --color-${name} not found`);
    return v;
  };

  it("the media-query block and the data-theme block are the same", () => {
    expect(media).toEqual(forced);
  });

  it("redefines every colour token of the light theme", () => {
    const light = tokensOf(block("@theme"));
    expect(Object.keys(forced).sort()).toEqual(Object.keys(light).sort());
  });

  const pairs: Array<[string, string, string | (() => string)]> = [
    ["text", "bg", "bg"],
    ["text-dim", "bg", "bg"],
    ["text-muted", "bg", "bg"],
    ["text-dim", "bg-muted", "bg-muted"],
    ["text-muted", "bg-muted", "bg-muted"],
    ["text-muted", "bg-sidebar", "bg-sidebar"],
    ["text", "bg-app", "bg-app"],
    ["text-muted", "bg-app", "bg-app"],
    ["text-muted", "bg-card", "bg-card"],
    ["text-muted", "bg-soft", "bg-soft"],
    ["accent-ink", "bg", "bg"],
    ["accent-ink", "bg-app", "bg-app"],
    ["accent-ink", "bg-muted", "bg-muted"],
    ["accent-ink", "accent-soft", "accent-soft"],
    ["text", "accent-soft", "accent-soft"],
    ["text-muted", "accent-soft", "accent-soft"],
    ["text", "bg-nav-active", "bg-nav-active"],
    ["text-muted", "bg-nav-active", "bg-nav-active"],
    ["text-dim", "bg-nav-hover", "bg-nav-hover"],
    ["accent-ink", "accent/10 over bg-sidebar", () => over(d("accent"), d("bg-sidebar"), 0.1)],
    ["on-accent", "accent", "accent"],
    ["on-status", "green", "green"],
    ["on-status", "red", "red"],
    ["on-status", "orange", "orange"],
    ["green", "bg", "bg"],
    ["green", "green-bg", "green-bg"],
    ["orange", "bg", "bg"],
    ["orange", "orange-bg", "orange-bg"],
    ["orange-dark", "orange/5 over bg", () => over(d("orange"), d("bg"), 0.05)],
    ["red", "bg", "bg"],
    ["red", "red-bg", "red-bg"],
    ["red", "red/5 over bg", () => over(d("red"), d("bg"), 0.05)],
    ["diff-added-fg", "diff-added-bg", "diff-added-bg"],
    ["diff-removed-fg", "diff-removed-bg", "diff-removed-bg"],
  ];

  for (const [fg, label, bg] of pairs) {
    it(`${fg} on ${label} ≥ ${AA}:1`, () => {
      const back = typeof bg === "function" ? bg() : d(bg);
      expect(contrast(d(fg), back)).toBeGreaterThanOrEqual(AA);
    });
  }

  it("light diff tokens and on-accent hold too", () => {
    expect(contrast(token("diff-added-fg"), token("diff-added-bg"))).toBeGreaterThanOrEqual(AA);
    expect(contrast(token("diff-removed-fg"), token("diff-removed-bg"))).toBeGreaterThanOrEqual(AA);
    expect(contrast(token("on-accent"), token("accent"))).toBeGreaterThanOrEqual(AA);
  });
});

describe("sign-in page tokens (U26)", () => {
  it("are the dashboard's own tokens, in both themes", async () => {
    const { THEME_TOKENS, SIGN_IN_TOKEN_NAMES } = await import("@/core/constants/theme-tokens");
    const dark = tokensOf(block(':root[data-theme="dark"]'));
    for (const n of SIGN_IN_TOKEN_NAMES) {
      expect(THEME_TOKENS.light[n], `light ${n}`).toBe(token(n));
      expect(THEME_TOKENS.dark[n], `dark ${n}`).toBe(dark[n]);
    }
  });
});
