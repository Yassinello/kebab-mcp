/**
 * The Doggybrain mark: an orange disc hanging from a ring, with the dog's
 * head inside. Single source of the geometry, shared by the React logo
 * (app/components/doggybrain-logo.tsx), the Edge sign-in page (proxy.ts)
 * and the OG image. `app/icon.svg` is a static copy of the same drawing.
 *
 * Outer viewBox 0 0 100 112: the ring sits on top (cx 50, cy 11), the
 * disc below (cx 50, cy 62, r 47). The head is drawn in its own viewBox
 * (150 22 124 86) and clipped to the inside of the disc.
 */
export const MARK = {
  viewBox: "0 0 100 112",
  /** Width / height of the outer viewBox. */
  aspect: 100 / 112,
  orange: "#FF6B2C",
  ink: "#17171C",
  paper: "#FAF9F7",
  head: {
    x: 5,
    y: 28,
    width: 96,
    height: 67,
    viewBox: "150 22 124 86",
    face: "M226 168 C232 168 232 160 224 158 L214 156 C210 136 206 118 204 100 C214 98 226 94 232 86 C244 88 258 84 260 74 C262 66 252 62 244 62 C238 50 226 38 208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C176 60 166 76 162 92 C140 104 126 126 126 150 C126 160 132 166 142 168 Z",
    ear: "M208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C196 46 202 41 208 38 Z",
  },
} as const;

/**
 * The mark as an SVG string, for places without React (the Edge sign-in
 * page). `ring` is the ring's color (CSS color, default `currentColor`);
 * `clipId` must be unique in the page.
 */
export function markSvg(opts: {
  width: number;
  height: number;
  ring?: string;
  clipId?: string;
}): string {
  const { width, height, ring = "currentColor", clipId = "db-mark-clip" } = opts;
  const h = MARK.head;
  return (
    `<svg width="${width}" height="${height}" viewBox="${MARK.viewBox}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
    `<defs><clipPath id="${clipId}"><circle cx="50" cy="62" r="44.5"/></clipPath></defs>` +
    `<circle cx="50" cy="11" r="7.5" fill="none" stroke="${ring}" stroke-width="4"/>` +
    `<circle cx="50" cy="62" r="47" fill="${MARK.orange}"/>` +
    `<circle cx="50" cy="23" r="4.5" fill="${MARK.paper}"/>` +
    `<g clip-path="url(#${clipId})"><svg x="${h.x}" y="${h.y}" width="${h.width}" height="${h.height}" viewBox="${h.viewBox}" fill="none" stroke="${MARK.ink}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">` +
    `<path fill="#fff" d="${h.face}"/><path fill="${MARK.ink}" d="${h.ear}"/>` +
    `<circle cx="226" cy="58" r="4.4" fill="${MARK.ink}" stroke="none"/><circle cx="257" cy="69" r="5" fill="${MARK.ink}" stroke="none"/>` +
    `</svg></g></svg>`
  );
}
