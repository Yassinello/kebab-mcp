/**
 * The Doggybrain mark: César's face on a doggy bag, the brain peeking out
 * of the top. Single source of the geometry and colors, shared by the
 * React logo (app/components/doggybrain-logo.tsx, used by the public site
 * header and the dashboard), the Edge sign-in page (proxy.ts) and the OG
 * image. `app/icon.svg` is a static copy of `faviconSvg()`, pinned by
 * tests/core/brand-mark.test.ts.
 *
 * ViewBox 0 0 100 100. Colors: the brain and the tongue are orange, the bag
 * is paper; the bag's outline and the ears follow `outline` (default
 * `currentColor`, so ink on light chrome and light on dark chrome, where
 * the bag and ears read as one light silhouette); the eyes and the smile
 * are always ink, because they sit on the paper bag.
 */
export const MARK = {
  viewBox: "0 0 100 100",
  /** Width / height of the viewBox. */
  aspect: 1,
  /** The drawing's bounding box, for places that want it edge to edge (the favicon). */
  tightViewBox: "12 16 76 76",
  orange: "#FF6B2C",
  ink: "#17171C",
  paper: "#FAF9F7",
  brain: "M30 36a11 11 0 0 1 14-13 11 11 0 0 1 18-2 9 9 0 0 1 9 15z",
  bag: "M26 34h48l-5 52H31z",
  bagStroke: 5,
  ears: ["M28 34q-16 2-12 24 10-2 14-15z", "M72 34q16 2 12 24-10-2-14-15z"],
  eyes: [
    { cx: 43, cy: 54, r: 3.6 },
    { cx: 57, cy: 54, r: 3.6 },
  ],
  smile: "M45 63q5 3.5 10 0",
  smileStroke: 3,
  tongue: "M46.5 65h7v5a3.5 3.5 0 0 1-7 0z",
  /**
   * The favicon's simplified variant (same drawing, legible at 16 px):
   * a thicker outline, bigger eyes, no smile line, a bigger tongue.
   */
  small: {
    bagStroke: 7,
    eyes: [
      { cx: 41, cy: 53, r: 5.5 },
      { cx: 59, cy: 53, r: 5.5 },
    ],
    tongue: "M45 62h10v6a5 5 0 0 1-10 0z",
  },
} as const;

/**
 * The mark's shapes as SVG markup (no outer <svg>), for places without
 * React. `outline` is the bag outline and ears color (CSS color).
 */
function markShapes(outline: string, small = false): string {
  const m = MARK;
  const v = small ? m.small : m;
  return (
    `<path d="${m.brain}" fill="${m.orange}"/>` +
    `<path d="${m.bag}" fill="${m.paper}" stroke="${outline}" stroke-width="${v.bagStroke}" stroke-linejoin="round"/>` +
    m.ears.map((d) => `<path d="${d}" fill="${outline}"/>`).join("") +
    v.eyes.map((e) => `<circle cx="${e.cx}" cy="${e.cy}" r="${e.r}" fill="${m.ink}"/>`).join("") +
    (small
      ? ""
      : `<path d="${m.smile}" fill="none" stroke="${m.ink}" stroke-width="${m.smileStroke}" stroke-linecap="round"/>`) +
    `<path d="${v.tongue}" fill="${m.orange}"/>`
  );
}

/**
 * The mark as an SVG string (the Edge sign-in page, the OG image).
 * `outline` is the bag outline and ears color (default `currentColor`).
 */
export function markSvg(opts: { width: number; height: number; outline?: string }): string {
  const { width, height, outline = "currentColor" } = opts;
  return (
    `<svg width="${width}" height="${height}" viewBox="${MARK.viewBox}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
    markShapes(outline) +
    `</svg>`
  );
}

/**
 * The favicon (`app/icon.svg` is a static copy of this string): the
 * simplified variant (`MARK.small`, the full face blurs at 16 px) cropped
 * to its bounding box, the outline ink in a light browser and paper in a
 * dark one.
 */
export function faviconSvg(): string {
  return (
    `<svg width="32" height="32" viewBox="${MARK.tightViewBox}" xmlns="http://www.w3.org/2000/svg">\n` +
    `<!-- Doggybrain mark: static copy of faviconSvg() in src/core/constants/brand-mark.ts. -->\n` +
    `<style>svg{color:${MARK.ink}}@media (prefers-color-scheme: dark){svg{color:${MARK.paper}}}</style>\n` +
    markShapes("currentColor", true) +
    `\n</svg>\n`
  );
}
