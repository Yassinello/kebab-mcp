import { MARK } from "@/core/constants/brand-mark";

interface DoggybrainLogoProps {
  /** Rendered size in px (the mark is square). */
  size?: number;
  /**
   * Classes on the <svg>. The bag's outline and the ears are drawn in
   * `currentColor`, so a text color class sets them (ink on light chrome,
   * light on dark chrome). The brain, the bag, the eyes and the tongue
   * keep their own colors.
   */
  className?: string;
}

/**
 * Doggybrain logo: César's face on a doggy bag, the brain peeking out.
 * Geometry and colors live in src/core/constants/brand-mark.ts. Used by
 * the public site header, the dashboard and the other app pages.
 */
export function DoggybrainLogo({ size = 24, className }: DoggybrainLogoProps) {
  return (
    <svg
      width={Math.round(size * MARK.aspect)}
      height={size}
      viewBox={MARK.viewBox}
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path d={MARK.brain} fill={MARK.orange} />
      <path
        d={MARK.bag}
        fill={MARK.paper}
        stroke="currentColor"
        strokeWidth={MARK.bagStroke}
        strokeLinejoin="round"
      />
      {MARK.ears.map((d) => (
        <path key={d} d={d} fill="currentColor" />
      ))}
      {MARK.eyes.map((e) => (
        <circle key={e.cx} cx={e.cx} cy={e.cy} r={e.r} fill={MARK.ink} />
      ))}
      <path
        d={MARK.smile}
        fill="none"
        stroke={MARK.ink}
        strokeWidth={MARK.smileStroke}
        strokeLinecap="round"
      />
      <path d={MARK.tongue} fill={MARK.orange} />
    </svg>
  );
}
