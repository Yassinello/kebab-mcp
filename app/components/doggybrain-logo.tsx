import { useId } from "react";
import { MARK } from "@/core/constants/brand-mark";

interface DoggybrainLogoProps {
  /** Rendered height in px; the width follows the mark's aspect ratio. */
  size?: number;
  /**
   * Classes on the <svg>. The ring the disc hangs from is drawn in
   * `currentColor`, so a text color class sets it (light on dark chrome,
   * dark on light chrome). The disc and the dog keep their own colors.
   */
  className?: string;
}

/**
 * Doggybrain logo: an orange disc hanging from a ring, the dog's head
 * inside. Geometry lives in src/core/constants/brand-mark.ts.
 */
export function DoggybrainLogo({ size = 24, className = "" }: DoggybrainLogoProps) {
  // Several logos can share a page (sidebar + mobile bar): unique clip ids.
  const clipId = `db-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const h = MARK.head;
  return (
    <svg
      width={Math.round(size * MARK.aspect)}
      height={size}
      viewBox={MARK.viewBox}
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx="50" cy="62" r="44.5" />
        </clipPath>
      </defs>
      <circle cx="50" cy="11" r="7.5" fill="none" stroke="currentColor" strokeWidth="4" />
      <circle cx="50" cy="62" r="47" fill={MARK.orange} />
      <circle cx="50" cy="23" r="4.5" fill={MARK.paper} />
      <g clipPath={`url(#${clipId})`}>
        <svg
          x={h.x}
          y={h.y}
          width={h.width}
          height={h.height}
          viewBox={h.viewBox}
          fill="none"
          stroke={MARK.ink}
          strokeWidth="6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path fill="#fff" d={h.face} />
          <path fill={MARK.ink} d={h.ear} />
          <circle cx="226" cy="58" r="4.4" fill={MARK.ink} stroke="none" />
          <circle cx="257" cy="69" r="5" fill={MARK.ink} stroke="none" />
        </svg>
      </g>
    </svg>
  );
}
