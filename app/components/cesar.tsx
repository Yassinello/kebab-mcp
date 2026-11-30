/**
 * César, the Doggybrain dog (redesign 2026-11), in six poses. Drawn with
 * the homepage's shapes (app/landing/art.tsx; copied, not imported, so the
 * landing can change on its own).
 *
 * Themable: the outline is `currentColor` (set a text colour), the body is
 * `--cesar-paper` (default: the card surface), the collar the accent.
 * Always decorative (aria-hidden): the words next to him carry the meaning.
 * Never used in security or permission wording.
 */
import type { ReactNode } from "react";

export type CesarPose = "sit" | "walk" | "fetch" | "sleep" | "puzzled" | "happy";

export const CESAR_POSES: readonly CesarPose[] = [
  "sit",
  "walk",
  "fetch",
  "sleep",
  "puzzled",
  "happy",
];

const INK = "currentColor";
const PAPER = "var(--cesar-paper, var(--color-bg-card))";
const ORANGE = "var(--color-accent)";

const SIT_BODY =
  "M226 168 C232 168 232 160 224 158 L214 156 C210 136 206 118 204 100 C214 98 226 94 232 86 C244 88 258 84 260 74 C262 66 252 62 244 62 C238 50 226 38 208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C176 60 166 76 162 92 C140 104 126 126 126 150 C126 160 132 166 142 168 Z";
const WALK_BODY =
  "M204 100 C214 98 226 94 232 86 C244 88 258 84 260 74 C262 66 252 62 244 62 C238 50 226 38 208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C176 60 166 76 162 92 C150 96 130 94 116 100 C108 104 106 114 108 124 C110 134 120 138 132 138 L190 138 C202 136 208 120 204 100 Z";
const EAR =
  "M208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C196 46 202 41 208 38 Z";

function Collar() {
  return (
    <>
      <path d="M170 84L213 99" stroke={ORANGE} strokeWidth="9" />
      <circle cx="197" cy="108" r="8" fill={ORANGE} strokeWidth="3.5" />
    </>
  );
}

function Ear() {
  return <path fill={INK} d={EAR} />;
}

/** One leg: a thick outline with the body colour inside. */
function Leg({
  d,
  w = 16,
  inner = 7,
  cls,
}: {
  d: string;
  w?: number;
  inner?: number;
  cls?: string | undefined;
}) {
  return (
    <g className={cls}>
      <path d={d} strokeWidth={w} />
      <path d={d} strokeWidth={inner} stroke={PAPER} />
    </g>
  );
}

function Nose() {
  return <circle cx="257" cy="69" r="4.5" fill={INK} stroke="none" />;
}

function Eye({ r = 3.8 }: { r?: number }) {
  return <circle cx="226" cy="58" r={r} fill={INK} stroke="none" />;
}

function Walking({ animated, children }: { animated: boolean; children?: ReactNode }) {
  return (
    <>
      <Leg d="M128 130L124 160" cls={animated ? "cesar-leg-a" : undefined} />
      <Leg d="M188 130L192 160" cls={animated ? "cesar-leg-b" : undefined} />
      <path d="M112 102 C98 96 92 82 100 70" />
      <path fill={PAPER} d={WALK_BODY} />
      <Leg d="M138 130L142 160" cls={animated ? "cesar-leg-b" : undefined} />
      <Leg d="M196 130L194 160" cls={animated ? "cesar-leg-a" : undefined} />
      <Ear />
      <Collar />
      <Eye />
      <Nose />
      {children}
    </>
  );
}

const POSES: Record<CesarPose, { viewBox: string; draw: (animated: boolean) => ReactNode }> = {
  sit: {
    viewBox: "80 0 200 180",
    draw: () => (
      <>
        <path d="M126 150 C108 150 92 138 96 120 C98 110 110 110 110 120" />
        <path fill={PAPER} d={SIT_BODY} />
        <Ear />
        <Collar />
        <Eye />
        <Nose />
      </>
    ),
  },
  walk: {
    viewBox: "80 0 200 180",
    draw: (animated) => <Walking animated={animated} />,
  },
  fetch: {
    viewBox: "80 0 220 180",
    draw: (animated) => (
      <Walking animated={animated}>
        <g transform="rotate(-8 262 86)">
          <path fill={PAPER} strokeWidth="4" d="M246 70h34v36h-34z" />
          <path strokeWidth="3" d="M252 80h22M252 88h22M252 96h14" />
        </g>
      </Walking>
    ),
  },
  sleep: {
    viewBox: "80 0 200 180",
    draw: () => (
      <>
        <g transform="translate(0 22)">
          <path d="M112 118 C92 122 88 140 104 140" />
          <path fill={PAPER} d={WALK_BODY} />
          <Leg d="M128 138L156 138" w={14} inner={5} />
          <Leg d="M196 138L240 138" w={14} inner={5} />
          <Ear />
          <Collar />
          <path d="M219 58q6 5 13 0" strokeWidth="3.5" />
          <Nose />
        </g>
        <path strokeWidth="3.5" d="M246 18h12l-12 12h12M264 4h8l-8 8h8" />
      </>
    ),
  },
  puzzled: {
    viewBox: "70 -10 210 190",
    draw: () => (
      <>
        <g transform="rotate(-7 180 168)">
          <path d="M126 150 C108 150 92 138 96 120 C98 110 110 110 110 120" />
          <path fill={PAPER} d={SIT_BODY} />
          <Ear />
          <Collar />
          <Eye r={5} />
          <Nose />
          <path d="M218 46q8 -6 16 -2" strokeWidth="3.5" />
        </g>
        <path stroke={ORANGE} strokeWidth="6" d="M250 14q0-12 12-12t12 11q0 8-12 12v8" />
        <circle cx="262" cy="44" r="3.5" fill={ORANGE} stroke="none" />
      </>
    ),
  },
  happy: {
    viewBox: "70 -10 210 190",
    draw: () => (
      <>
        <path d="M126 150 C104 146 92 126 100 108 C104 100 114 102 112 112" />
        <path strokeWidth="3.5" d="M84 104l-10-4M86 120l-11 2M92 90l-8-8" />
        <path fill={PAPER} d={SIT_BODY} />
        <Ear />
        <Collar />
        <path d="M220 58q6 -6 13 0" strokeWidth="3.5" />
        <Nose />
        <path fill={ORANGE} strokeWidth="3" d="M236 86q6 10 14 2" />
        <path fill={ORANGE} strokeWidth="3" d="M246 14l4 9 9 4-9 4-4 9-4-9-9-4 9-4z" />
        <path
          fill={ORANGE}
          strokeWidth="2.5"
          d="M270 34l2.5 5 5 2.5-5 2.5-2.5 5-2.5-5-5-2.5 5-2.5z"
        />
      </>
    ),
  },
};

export function Cesar({
  pose,
  size = 120,
  animated = false,
  className = "",
}: {
  pose: CesarPose;
  /** Rendered width in px; the height follows the pose's proportions. */
  size?: number;
  /** Walking poses: swing the legs (off under prefers-reduced-motion). */
  animated?: boolean;
  className?: string;
}) {
  const p = POSES[pose];
  const [, , w, h] = p.viewBox.split(" ").map(Number) as [number, number, number, number];
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={p.viewBox}
      width={size}
      height={Math.round((size * h) / w)}
      fill="none"
      stroke={INK}
      strokeWidth="5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-cesar={pose}
      className={`shrink-0 overflow-visible text-text ${animated ? "cesar-motion" : ""} ${className}`}
    >
      {p.draw(animated)}
    </svg>
  );
}
