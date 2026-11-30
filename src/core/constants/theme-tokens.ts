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
  "accent-ink",
  "on-accent",
  "control",
  "sig-shadow",
  "red",
  "logo-bg",
  "logo-fg",
] as const;

type TokenName = (typeof SIGN_IN_TOKEN_NAMES)[number];

export const THEME_TOKENS: Record<"light" | "dark", Record<TokenName, string>> = {
  light: {
    "bg-app": "#faf9f7",
    bg: "#ffffff",
    "bg-muted": "#f6f4f0",
    border: "#e4e0d7",
    text: "#17171c",
    "text-dim": "#45474e",
    "text-muted": "#5c5e66",
    accent: "#ff6b2c",
    "accent-ink": "#b33a08",
    "on-accent": "#17171c",
    control: "#8d8a82",
    "sig-shadow": "#17171c",
    red: "#b42318",
    "logo-bg": "#17171c",
    "logo-fg": "#ff6b2c",
  },
  dark: {
    "bg-app": "#17171c",
    bg: "#202027",
    "bg-muted": "#26262d",
    border: "#33333c",
    text: "#f4f2ee",
    "text-dim": "#cfd0d5",
    "text-muted": "#a9abb2",
    accent: "#ff6b2c",
    "accent-ink": "#ff8e5e",
    "on-accent": "#17171c",
    control: "#74747f",
    "sig-shadow": "#000000",
    red: "#ff8f84",
    "logo-bg": "#000000",
    "logo-fg": "#ff6b2c",
  },
};

/** `--color-x: #…;` declarations for one theme, for an inline <style>. */
export function themeCssVars(theme: "light" | "dark"): string {
  return SIGN_IN_TOKEN_NAMES.map((n) => `--color-${n}: ${THEME_TOKENS[theme][n]};`).join(" ");
}
