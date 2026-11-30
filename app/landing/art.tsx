import s from "./walk.module.css";

/** César's sitting silhouette. */
const SIT_BODY =
  "M226 168 C232 168 232 160 224 158 L214 156 C210 136 206 118 204 100 C214 98 226 94 232 86 C244 88 258 84 260 74 C262 66 252 62 244 62 C238 50 226 38 208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C176 60 166 76 162 92 C140 104 126 126 126 150 C126 160 132 166 142 168 Z";
const EAR =
  "M208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C196 46 202 41 208 38 Z";
const WALK_BODY =
  "M204 100 C214 98 226 94 232 86 C244 88 258 84 260 74 C262 66 252 62 244 62 C238 50 226 38 208 38 C196 30 180 36 180 52 C180 70 190 84 198 78 C202 70 198 58 192 54 C176 60 166 76 162 92 C150 96 130 94 116 100 C108 104 106 114 108 124 C110 134 120 138 132 138 L190 138 C202 136 208 120 204 100 Z";

/** The Doggybrain mark: César's face on a doggy bag, the brain peeking out. */
export function Mark() {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <path d="M30 36a11 11 0 0 1 14-13 11 11 0 0 1 18-2 9 9 0 0 1 9 15z" fill="#FF6B2C" />
      <path
        d="M26 34h48l-5 52H31z"
        fill="#FAF9F7"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinejoin="round"
      />
      <path d="M28 34q-16 2-12 24 10-2 14-15z" fill="currentColor" />
      <path d="M72 34q16 2 12 24-10-2-14-15z" fill="currentColor" />
      <circle cx="43" cy="54" r="3.6" fill="currentColor" />
      <circle cx="57" cy="54" r="3.6" fill="currentColor" />
      <path
        d="M45 63q5 3.5 10 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path d="M46.5 65h7v5a3.5 3.5 0 0 1-7 0z" fill="#FF6B2C" />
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

/** The Eiffel tower (Meet): César clears it in one jump. */
export function Tower() {
  return (
    <svg
      className={s.prop}
      viewBox="0 0 120 224"
      style={{ width: 120, height: 224, left: "82%" }}
      aria-hidden="true"
      data-w="tower"
    >
      <path d="M8 222Q48 150 55 12M112 222Q72 150 65 12M53 12h14M60 12V2M36 150h48M45 100h30M24 196Q60 160 96 196" />
    </svg>
  );
}

/** A street lamp (How it works, A day). */
export function Lamp({ left }: { left: string }) {
  return (
    <svg
      className={s.prop}
      viewBox="0 0 80 240"
      style={{ width: 80, height: 240, left }}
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
