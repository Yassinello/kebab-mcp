/**
 * UX audit 2026-11 (U26) — the dashboard colour tokens that pages rendered
 * outside the React app need: the sign-in page served by proxy.ts (Edge,
 * plain HTML, no access to the app stylesheet).
 *
 * A copy of app/globals.css for these names only; the contract test
 * tests/core/theme-contrast.test.ts fails if the two drift apart.
 */
export const SIGN_IN_TOKEN_NAMES = [
  "bg-app",
  "bg",
  "bg-muted",
  "border",
  "text",
  "text-dim",
  "text-muted",
  "accent",
  "on-accent",
  "red",
  "logo-bg",
  "logo-fg",
] as const;

type TokenName = (typeof SIGN_IN_TOKEN_NAMES)[number];

export const THEME_TOKENS: Record<"light" | "dark", Record<TokenName, string>> = {
  light: {
    "bg-app": "#f6f4f0",
    bg: "#ffffff",
    "bg-muted": "#f9fafb",
    border: "#e5e7eb",
    text: "#111827",
    "text-dim": "#4b5563",
    "text-muted": "#5f6673",
    accent: "#1d4ed8",
    "on-accent": "#ffffff",
    red: "#b91c1c",
    "logo-bg": "#111827",
    "logo-fg": "#fbbf24",
  },
  dark: {
    "bg-app": "#101214",
    bg: "#16181c",
    "bg-muted": "#1f2228",
    border: "#343943",
    text: "#f3f4f6",
    "text-dim": "#c7ccd4",
    "text-muted": "#a6adb8",
    accent: "#7fb0ff",
    "on-accent": "#0b1220",
    red: "#fca5a5",
    "logo-bg": "#0b0c0e",
    "logo-fg": "#fbbf24",
  },
};

/** `--color-x: #…;` declarations for one theme, for an inline <style>. */
export function themeCssVars(theme: "light" | "dark"): string {
  return SIGN_IN_TOKEN_NAMES.map((n) => `--color-${n}: ${THEME_TOKENS[theme][n]};`).join(" ");
}
