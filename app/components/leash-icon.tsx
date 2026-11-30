/**
 * The leash of a profile mode (redesign 2026-11): four lengths, the
 * longest for the most freedom. The hand loop is top left, the orange tag
 * is César's collar. Same drawing as the homepage's Control section.
 *
 *   full   Lead dog     Acts directly   longest
 *   assist Short leash  Asks first
 *   memory Retriever    Notes only
 *   read   Watchdog     Read only       shortest
 *
 * Decorative (aria-hidden): the mode's words always sit next to it.
 */
import type { AccessLevel } from "@/core/access-levels";

export const LEASH_NAMES: Record<AccessLevel, string> = {
  full: "Lead dog",
  assist: "Short leash",
  memory: "Retriever",
  read: "Watchdog",
};

/** The leash line and where the collar tag hangs, per mode. */
const LEASH_PATHS: Record<AccessLevel, { d: string; tag: number }> = {
  full: { d: "M8 9 C18 40 34 34 47 24", tag: 47 },
  assist: { d: "M8 9 C14 32 28 30 37 24", tag: 37 },
  memory: { d: "M8 9 C11 24 20 26 27 24", tag: 27 },
  read: { d: "M8 10 L15 22", tag: 17 },
};

export function LeashIcon({
  mode,
  size = 52,
  className = "",
}: {
  mode: AccessLevel;
  /** Rendered width in px (the drawing is 52 × 34). */
  size?: number;
  className?: string;
}) {
  const l = LEASH_PATHS[mode] ?? LEASH_PATHS.read;
  return (
    <svg
      viewBox="0 0 52 34"
      width={size}
      height={Math.round((size * 34) / 52)}
      aria-hidden="true"
      focusable="false"
      data-leash={mode}
      className={`shrink-0 overflow-visible text-text ${className}`}
    >
      <path d={l.d} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      <circle
        cx="6"
        cy="7"
        r="4.2"
        fill="var(--color-bg-card)"
        stroke="currentColor"
        strokeWidth="2.6"
      />
      <circle
        cx={l.tag}
        cy="25"
        r="4.6"
        fill="var(--color-accent)"
        stroke="#17171C"
        strokeWidth="2"
      />
    </svg>
  );
}
