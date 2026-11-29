/**
 * UX audit 2026-11 (design pass) — the dashboard's button styles. One
 * primary button per view; everything else is secondary or a link.
 * Visible focus ring on every one.
 */
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export const BUTTON = {
  primary: `inline-flex items-center justify-center gap-1.5 rounded-md bg-accent px-4 py-2 text-sm font-medium text-on-accent hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`,
  secondary: `inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-bg px-4 py-2 text-sm font-medium text-text hover:bg-bg-muted disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`,
  link: `rounded text-sm font-medium text-accent hover:underline ${FOCUS}`,
} as const;
