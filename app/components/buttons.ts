/**
 * The dashboard's button styles (redesign 2026-11). One primary button per
 * screen — orange, in the signature style (2px ink border, hard offset
 * shadow); everything else is secondary (flat, hairline) or a link.
 * Visible 3px orange focus ring on every one (app/globals.css).
 */
const FOCUS = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent";

export const BUTTON = {
  primary: `sig-button inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md bg-accent px-4 py-2 font-display text-sm font-bold text-on-accent hover:bg-[#ff7d45] disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`,
  secondary: `inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md border border-control bg-bg px-4 py-2 text-sm font-semibold text-text hover:bg-bg-soft disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`,
  link: `rounded text-sm font-semibold text-accent-ink hover:underline underline-offset-2 ${FOCUS}`,
} as const;
