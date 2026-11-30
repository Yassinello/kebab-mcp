import s from "./walk.module.css";

/** César's silhouette, shared by the logo mark and the sitting pose. */
const SIT_BODY =
  "M226 168 C232 168 232 160 224 158 L214 156 C210 136 206 118 204 100 C214 98 226 94 232 86 C244 88 258 84 260 74 C262 66 252 62 244 62 C238 50 226 38 208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C176 60 166 76 162 92 C140 104 126 126 126 150 C126 160 132 166 142 168 Z";
const EAR =
  "M208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C196 46 202 41 208 38 Z";
const WALK_BODY =
  "M204 100 C214 98 226 94 232 86 C244 88 258 84 260 74 C262 66 252 62 244 62 C238 50 226 38 208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C176 60 166 76 162 92 C150 96 130 94 116 100 C108 104 106 114 108 124 C110 134 120 138 132 138 L190 138 C202 136 208 120 204 100 Z";

/** The Doggybrain mark: César's head in an orange tag on a ring. */
export function Mark() {
  return (
    <svg viewBox="0 0 100 112" aria-hidden="true">
      <defs>
        <clipPath id="db-mark-clip">
          <circle cx="50" cy="62" r="44.5" />
        </clipPath>
      </defs>
      <circle cx="50" cy="11" r="7.5" fill="none" stroke="currentColor" strokeWidth="4" />
      <circle cx="50" cy="62" r="47" fill="#FF6B2C" />
      <circle cx="50" cy="23" r="4.5" fill="#FAF9F7" />
      <g clipPath="url(#db-mark-clip)">
        <svg
          x="5"
          y="28"
          width="96"
          height="67"
          viewBox="150 22 124 86"
          fill="none"
          stroke="#17171C"
          strokeWidth="6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path fill="#fff" d={SIT_BODY} />
          <path fill="#17171C" d={EAR} />
          <circle cx="226" cy="58" r="4.4" fill="#17171C" stroke="none" />
          <circle cx="257" cy="69" r="5" fill="#17171C" stroke="none" />
        </svg>
      </g>
    </svg>
  );
}

function Collar() {
  return (
    <>
      <path className={s.tInk} d={EAR} />
      <path d="M170 84L213 99" stroke="#FF6B2C" strokeWidth="9" />
      <circle cx="197" cy="108" r="8" fill="#FF6B2C" strokeWidth="3.5" />
      <circle className={s.tInk} cx="226" cy="58" r="3.8" stroke="none" />
      <circle className={s.tInk} cx="257" cy="69" r="4.5" stroke="none" />
    </>
  );
}

function Leg({
  cls,
  x1,
  x2,
  origin,
}: {
  cls: string | undefined;
  x1: number;
  x2: number;
  origin: string;
}) {
  const d = `M${x1} 130L${x2} 160`;
  return (
    <g className={cls} style={{ transformOrigin: origin }}>
      <path d={d} strokeWidth="16" />
      <path d={d} strokeWidth="7" style={{ stroke: "var(--paper)" }} />
    </g>
  );
}

/** César, sitting and walking, plus the doggy bag he carries after the restaurant. */
export function Dog() {
  return (
    <>
      <svg
        className={`${s.togo} ${s.sitpose}`}
        viewBox="80 0 200 180"
        fill="none"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path className={s.tail} d="M126 150 C108 150 92 138 96 120 C98 110 110 110 110 120" />
        <path className={s.tBody} d={SIT_BODY} />
        <Collar />
      </svg>
      <svg
        className={`${s.togo} ${s.walkpose}`}
        viewBox="80 0 200 180"
        fill="none"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <Leg cls={s.lgA} x1={128} x2={124} origin="128px 130px" />
        <Leg cls={s.lgB} x1={188} x2={192} origin="188px 130px" />
        <path
          className={s.tail}
          style={{ transformOrigin: "112px 102px" }}
          d="M112 102 C98 96 92 82 100 70"
        />
        <path className={s.tBody} d={WALK_BODY} />
        <Leg cls={s.lgB} x1={138} x2={142} origin="138px 130px" />
        <Leg cls={s.lgA} x1={196} x2={194} origin="196px 130px" />
        <Collar />
      </svg>
      <svg className={s.carry} viewBox="2 8 60 54" aria-hidden="true">
        <path d="M20 20a7 7 0 0 1 11-5 8 8 0 0 1 13 1 6 6 0 0 1 2 6z" fill="#FF6B2C" />
        <path className={s.tBody} d="M13 22h38l-4 34q-15 4-30 0z" />
      </svg>
    </>
  );
}

/** A street tree (Meet, A day). */
export function Tree({ left }: { left: string }) {
  return (
    <svg
      className={s.prop}
      viewBox="0 0 120 220"
      style={{ width: 120, height: 220, left }}
      aria-hidden="true"
    >
      <path d="M60 220V120" />
      <circle cx="60" cy="74" r="50" />
      <path d="M60 150l22-24M60 172l-18-20" />
    </svg>
  );
}

/** Gepetto's, the lovely AI lab restaurant. */
export function Restaurant() {
  return (
    <svg
      className={s.prop}
      viewBox="0 0 300 236"
      style={{ width: "100%", height: "auto", left: 0 }}
      aria-hidden="true"
    >
      <text
        x="150"
        y="50"
        textAnchor="middle"
        fontSize="30"
        fontWeight="800"
        style={{ fill: "var(--pen)", stroke: "none" }}
      >
        Gepetto&apos;s
      </text>
      <path className={s.tBody} d="M20 234V70h260v164z" />
      <path d="M10 70h280l-14 34H24z" fill="#FF6B2C" />
      <path d="M24 104q16 18 32 0 16 18 31 0 16 18 32 0 16 18 31 0 16 18 32 0 16 18 31 0 16 18 32 0 16 18 31 0" />
      <path d="M120 234v-84h60v84" />
      <rect x="40" y="140" width="56" height="50" />
      <rect x="204" y="140" width="56" height="50" />
    </svg>
  );
}

/** A street lamp (How it works). */
export function Lamp() {
  return (
    <svg
      className={s.prop}
      viewBox="0 0 80 240"
      style={{ width: 80, height: 240, left: "3%" }}
      aria-hidden="true"
    >
      <path d="M40 240V30q0-22 24-22" />
      <circle className={s.glow} cx="64" cy="20" r="9" />
    </svg>
  );
}

/** A fire hydrant (Control). */
export function Hydrant() {
  return (
    <svg
      className={s.prop}
      viewBox="0 0 60 84"
      style={{ width: 60, height: 84, left: "8%" }}
      aria-hidden="true"
    >
      <path d="M18 84V32q12-22 24 0v52z" fill="#FF6B2C" />
      <path d="M12 32h36M8 54h10M42 54h10M24 16h12" />
    </svg>
  );
}

/** César's home (Adopt). */
export function House() {
  return (
    <svg
      className={s.prop}
      viewBox="0 0 320 262"
      style={{ width: "min(320px,70vw)", height: "auto", left: "auto", right: "6%" }}
      aria-hidden="true"
    >
      <path className={s.tBody} d="M30 260V120L160 30l130 90v140z" />
      <path d="M10 134L160 22l150 112" />
      <path d="M130 260v-90h60v90" />
      <rect className={s.glow} x="215" y="150" width="50" height="50" />
      <path d="M240 150v50M215 175h50" />
    </svg>
  );
}
