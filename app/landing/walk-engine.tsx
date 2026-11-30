"use client";

import { useEffect, useRef } from "react";
import s from "./walk.module.css";
import { LEASHES, type LeashValue } from "./leashes";

/**
 * The walk engine: progressive enhancement over the server-rendered page.
 *
 * Always: the César tooltip button toggles its note.
 * When motion is allowed: the page becomes one long street. Scrolling walks
 * César down it on a physics leash (a verlet rope drawn on a canvas held by
 * the header's "Adopt him, free" button), the leash length sets how far
 * ahead he goes, plates swing when he passes under them, he comments on
 * each stop, turns the "Pack your brain" tabs, drafts the 9:00 invites and
 * jumps when poked. The walk ends at home, at night.
 */

const BAG_SAYS: Record<string, string> = {
  identity: "John likes short emails. Noted.",
  memory: "I remember everything. Even the Q3 thing.",
  skills: "Sit. Fetch. Weekly review.",
  connectors: "I have the keys to the whole house.",
};

const JOKES = [
  "Again.",
  "That tickles.",
  "I was told there would be treats.",
  "Not the ears.",
  "This is not in my job description.",
  "Good boy? Say it.",
  "I can do this all day. You cannot.",
  "Boop received.",
  "Unlike some chatbots, I will remember this.",
  "Careful. I bite deadlines.",
  "Sit? I am sitting.",
  "Woof. That means approved.",
];

const JUMPS: [Keyframe[], number][] = [
  [[{ translate: "0 0" }, { translate: "0 -90px" }, { translate: "0 0" }], 520],
  [
    [
      { translate: "0 0", rotate: "0deg" },
      { translate: "0 -110px", rotate: "-180deg" },
      { translate: "0 0", rotate: "-360deg" },
    ],
    700,
  ],
  [
    [
      { scale: "1 1" },
      { scale: "1.15 .8" },
      { scale: ".9 1.15", translate: "0 -40px" },
      { scale: "1 1", translate: "0 0" },
    ],
    480,
  ],
  [
    [
      { translate: "0 0" },
      { translate: "0 -40px" },
      { translate: "0 0" },
      { translate: "0 -60px" },
      { translate: "0 0" },
    ],
    640,
  ],
  [
    [
      { rotate: "0deg" },
      { rotate: "-16deg" },
      { rotate: "14deg" },
      { rotate: "-8deg" },
      { rotate: "0deg" },
    ],
    600,
  ],
];

const PEN = "#17171C";
const ORANGE = "#FF6B2C";
/** Hashed class names this engine toggles. */
const C = {
  live: s.live ?? "",
  night: s.night ?? "",
  kick: s.kick ?? "",
  w: s.w ?? "",
  shown: s.shown ?? "",
  walking: s.walking ?? "",
  bagged: s.bagged ?? "",
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

function start(root: HTMLElement, cv: HTMLCanvasElement): () => void {
  const cleanups: (() => void)[] = [];
  function on<T extends EventTarget>(
    target: T,
    type: string,
    fn: (e: Event) => void,
    opts?: AddEventListenerOptions
  ) {
    target.addEventListener(type, fn, opts);
    cleanups.push(() => target.removeEventListener(type, fn, opts));
  }
  const $ = <E extends Element = HTMLElement>(name: string) =>
    root.querySelector<E>(`[data-w="${name}"]`);
  const $$ = <E extends Element = HTMLElement>(sel: string, r: ParentNode = root) => [
    ...r.querySelectorAll<E>(sel),
  ];

  // The César tooltip: a button that toggles the note (hover shows it too).
  const tip = $<HTMLButtonElement>("tip");
  if (tip) {
    const set = (open: boolean) => tip.setAttribute("aria-expanded", String(open));
    on(tip, "click", () => set(tip.getAttribute("aria-expanded") !== "true"));
    on(tip, "blur", () => set(false));
    on(tip, "keydown", (e) => {
      if ((e as KeyboardEvent).key === "Escape") set(false);
    });
  }
  const done = () => cleanups.forEach((f) => f());

  // no matchMedia (old browsers, tests): stay on the vertical page
  if (typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    root.classList.remove(C.live);
    return done;
  }
  root.classList.add(C.live);
  cleanups.push(() => root.classList.remove(C.live, C.night));

  const walk = $("walk")!;
  const world = $("world")!;
  const far = $("far")!;
  const hud = $("hud")!;
  const dog = $("dog")!;
  const flip = $("flip")!;
  const say = $("say")!;
  const hand = $("hand")!;
  const ground = $("ground")!;
  const ctx = cv.getContext("2d");
  if (!ctx) return done;

  const LEASH = Object.fromEntries(LEASHES.map((l) => [l.value, l])) as Record<
    LeashValue,
    (typeof LEASHES)[number]
  >;
  const checked = $$<HTMLInputElement>('input[name="leash"]').find((r) => r.checked);
  let leash: LeashValue = (checked?.value as LeashValue) ?? "retriever";
  let W = 0;
  let H = 0;
  let facing = 1;
  let slack = LEASH[leash].slack;
  let primed = false;

  function size() {
    const d = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth;
    H = innerHeight;
    cv.width = Math.round(W * d);
    cv.height = Math.round(H * d);
    ctx!.setTransform(d, 0, 0, d, 0, 0);
  }

  // The leash: a verlet rope from the header button to César's collar.
  const N = 22;
  const pts = Array.from({ length: N }, () => ({ x: 0, y: 0, px: 0, py: 0 }));
  const pt = (i: number) => pts[i]!;
  function rope() {
    const h = hand.getBoundingClientRect();
    const t = flip.getBoundingClientRect();
    const a = { x: h.left + h.width / 2, y: h.bottom + 3 };
    const b = { x: t.left + t.width * (facing > 0 ? 0.585 : 0.415), y: t.top + t.height * 0.6 };
    if (!primed) {
      pts.forEach((p, i) => {
        const k = i / (N - 1);
        p.x = p.px = a.x + (b.x - a.x) * k;
        p.y = p.py = a.y + (b.y - a.y) * k;
      });
      primed = true;
    }
    slack += (LEASH[leash].slack - slack) * 0.07;
    const seg = (Math.hypot(b.x - a.x, b.y - a.y) * slack + 6) / (N - 1);
    const floor = ground.getBoundingClientRect().top - 3;
    for (let i = 1; i < N - 1; i++) {
      const p = pt(i);
      const vx = (p.x - p.px) * 0.96;
      const vy = (p.y - p.py) * 0.96;
      p.px = p.x;
      p.py = p.y;
      p.x += vx;
      p.y += vy + 0.7;
    }
    for (let k = 0; k < 10; k++) {
      pt(0).x = a.x;
      pt(0).y = a.y;
      pt(N - 1).x = b.x;
      pt(N - 1).y = b.y;
      for (let i = 0; i < N - 1; i++) {
        const p = pt(i);
        const q = pt(i + 1);
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const f = (d - seg) / d / 2;
        if (i > 0) {
          p.x += dx * f;
          p.y += dy * f;
        }
        if (i < N - 2) {
          q.x -= dx * f;
          q.y -= dy * f;
        }
      }
      // the slack lies on the ground
      for (let i = 1; i < N - 1; i++) if (pt(i).y > floor) pt(i).y = floor;
    }
    const c = ctx!;
    c.clearRect(0, 0, W, H);
    c.lineCap = "round";
    c.lineJoin = "round";
    const strokes: [number, string][] =
      W < 820
        ? [
            [5, PEN],
            [2.5, ORANGE],
          ]
        : [
            [8, PEN],
            [4, ORANGE],
          ];
    for (const [w, col] of strokes) {
      c.beginPath();
      c.moveTo(pt(0).x, pt(0).y);
      for (let i = 1; i < N - 1; i++)
        c.quadraticCurveTo(
          pt(i).x,
          pt(i).y,
          (pt(i).x + pt(i + 1).x) / 2,
          (pt(i).y + pt(i + 1).y) / 2
        );
      c.lineTo(pt(N - 1).x, pt(N - 1).y);
      c.lineWidth = w;
      c.strokeStyle = col;
      c.stroke();
    }
  }

  function kick(h: HTMLElement, amp: number) {
    h.style.setProperty("--amp", `${amp}deg`);
    h.classList.remove(C.kick);
    void h.offsetWidth;
    h.classList.add(C.kick);
  }

  // The page is one long street. Scrolling walks César down it.
  const sts = $$<HTMLElement>("section", world);
  const dots = $$<HTMLButtonElement>("button[data-stop]", hud);
  let total = 0;
  let walkTop = 0;
  let sx = 0;
  let target = 0;
  let amp = 0;
  let tx = 0;
  let hangs: { el: HTMLElement; x: number; t: number }[] = [];
  let curSt: HTMLElement | null = null;
  let stop = 0;

  const scrollToStop = (st: HTMLElement, behavior: ScrollBehavior) =>
    scrollTo({ top: walkTop + clamp(st.offsetLeft - W * 0.06, 0, total), behavior });
  dots.forEach((b, i) => on(b, "click", () => scrollToStop(sts[i]!, "smooth")));

  function skyline(len: number, gy: number) {
    let x = 0;
    let seed = 7;
    let out = "";
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    while (x < len) {
      const w = 60 + rnd() * 110;
      const h = 50 + rnd() * 210;
      out += `<rect x="${x.toFixed(0)}" y="${(gy - h).toFixed(0)}" width="${w.toFixed(0)}" height="${h.toFixed(0)}"/>`;
      for (let k = 0; k < 3; k++)
        if (rnd() > 0.45)
          out += `<rect class="${C.w}" x="${(x + 12 + rnd() * (w - 30)).toFixed(0)}" y="${(gy - h + 14 + rnd() * (h - 40)).toFixed(0)}" width="10" height="14"/>`;
      x += w + 14 + rnd() * 60;
    }
    far.innerHTML = `<svg width="${len}" height="${gy + 4}" aria-hidden="true">${out}</svg>`;
  }

  function onScroll() {
    target = clamp(scrollY - walkTop, 0, total);
  }

  function measure() {
    size();
    total = Math.max(0, world.offsetWidth - W);
    walk.style.height = `${total + innerHeight}px`;
    walkTop = walk.getBoundingClientRect().top + scrollY;
    skyline(Math.ceil(total * 0.35 + W + 200), ground.offsetTop);
    hangs = $$<HTMLElement>("[data-hang]", world).map((el) => {
      const r = el.getBoundingClientRect();
      return { el, x: r.left + sx + r.width / 2, t: 0 };
    });
    onScroll();
  }

  // He comments as he walks: the bag tabs, the day's tasks, the leash.
  const tabs = $$<HTMLInputElement>('input[name="bag"]');
  const packp = $("pack")!;
  const plugp = $("plug")!;
  let manual = false;
  let tabIdx = -1;
  tabs.forEach((r) =>
    on(r, "change", () => {
      manual = true;
      say.textContent = BAG_SAYS[r.value] ?? "";
    })
  );
  $$<HTMLInputElement>('input[name="leash"]').forEach((r) =>
    on(r, "change", () => {
      if (!r.checked) return;
      leash = r.value as LeashValue;
      say.textContent = LEASH[leash].say;
    })
  );

  let poke = 0;
  on(dog, "click", () => {
    const [k, d] = JUMPS[poke % JUMPS.length]!;
    flip.animate(k, { duration: d, easing: "ease-out" });
    say.textContent = JOKES[poke % JOKES.length] ?? "";
    poke++;
  });

  const cards = $$<HTMLElement>("#day [data-hang]");
  const items = $$<HTMLLIElement>("#day li");
  const ok = $("bookOk")!;
  const bd = $("bookD")!;
  let last: HTMLElement | null = null;
  let played = false;
  const timers: number[] = [];
  cleanups.push(() => timers.forEach(clearTimeout));
  function play() {
    items.forEach((li, i) =>
      timers.push(
        window.setTimeout(
          () => {
            li.classList.add(C.shown);
            measure();
            if (i === items.length - 1) {
              ok.hidden = false;
              bd.textContent = "Three invites, ready. Nothing is sent yet.";
              if (last === cards[0]) say.textContent = "Three invites drafted. Your call.";
            }
          },
          500 + i * 600
        )
      )
    );
  }
  $$<HTMLButtonElement>("[data-book]").forEach((b) =>
    on(b, "click", () => {
      const yes = b.dataset.book === "1";
      ok.hidden = true;
      bd.textContent = yes ? "Sent, with your OK." : "Nothing sent. He kept the drafts.";
      say.textContent = yes ? "Booked. Good boy?" : "Still sitting.";
      // the buttons are gone: keep focus on the outcome
      bd.focus();
    })
  );

  function chatter() {
    const id = sts[stop]?.id;
    if (id === "day") {
      const t = dog.getBoundingClientRect();
      const cx = t.left + t.width / 2;
      let best: HTMLElement | null = null;
      let d0 = 1e9;
      cards.forEach((c) => {
        const r = c.getBoundingClientRect();
        const d = Math.abs(r.left + r.width / 2 - cx);
        if (d < d0) {
          d0 = d;
          best = c;
        }
      });
      const b = best as HTMLElement | null;
      if (b && d0 < 230 && b !== last) {
        last = b;
        say.textContent = b.dataset.say ?? "";
        if (b.dataset.live && !played) {
          played = true;
          play();
        }
      }
    } else last = null;
    if (id === "how-it-works") {
      // walking under the first plate turns its pages
      const t = dog.getBoundingClientRect();
      const cx = t.left + t.width / 2;
      const r = packp.getBoundingClientRect();
      const q = plugp.getBoundingClientRect();
      const i = clamp(Math.floor(((cx - r.left) / r.width) * 4), 0, 3);
      if (!manual && i !== tabIdx && cx < q.left) {
        tabIdx = i;
        tabs[i]!.checked = true;
        if (cx > r.left) say.textContent = BAG_SAYS[tabs[i]!.value] ?? "";
      }
      if (cx > q.left && tabIdx !== 9) {
        tabIdx = 9;
        say.textContent = "I get along with everyone.\nExcept the Grok dog.";
      }
    } else {
      manual = false;
      tabIdx = -1;
    }
  }

  let raf = 0;
  function tick(now: number) {
    const prev = sx;
    sx += (target - sx) * 0.14;
    const v = sx - prev;
    if (Math.abs(v) > 0.08) facing = v > 0 ? 1 : -1;
    amp += (Math.min(1, Math.abs(v) / 2.5) - amp) * 0.16;
    tx += (LEASH[leash].lead * W - dog.offsetWidth / 2 - tx) * 0.07;
    world.style.transform = `translate3d(${(-sx).toFixed(1)}px,0,0)`;
    far.style.transform = `translate3d(${(-sx * 0.35).toFixed(1)}px,0,0)`;
    const y = -Math.abs(Math.sin((sx / 60) * Math.PI)) * 7 * amp;
    dog.classList.toggle(C.walking, amp > 0.12);
    dog.style.transform = `translate3d(${tx.toFixed(1)}px,${y.toFixed(1)}px,0)`;
    flip.style.transform = `scaleX(${facing}) rotate(${clamp(-v * 0.5, -9, 9).toFixed(1)}deg)`;
    const wx = sx + tx + dog.offsetWidth / 2;
    let st = sts[0]!;
    for (const x of sts) if (wx >= x.offsetLeft) st = x;
    if (st !== curSt) {
      curSt = st;
      stop = sts.indexOf(st);
      say.textContent = st.dataset.say ?? "";
      dots.forEach((d, i) => d.setAttribute("aria-current", String(i === stop)));
      root.classList.toggle(C.night, st.id === "adopt");
      // he walks into the restaurant empty-handed and carries the bag from then on
      dog.classList.toggle(C.bagged, stop >= 2);
    }
    if (amp > 0.2)
      for (const h of hangs)
        if (Math.abs(h.x - wx) < 34 && now - h.t > 1700) {
          h.t = now;
          kick(h.el, 3.4);
        }
    rope();
    chatter();
    raf = requestAnimationFrame(tick);
  }

  on(window, "scroll", onScroll, { passive: true });
  on(window, "resize", measure);
  // keyboard: tabbing into a stop off screen walks there
  on(world, "focusin", (e) => {
    const st = (e.target as Element).closest<HTMLElement>("section");
    if (st && Math.abs(st.offsetLeft - sx) > W * 0.5) scrollToStop(st, "auto");
  });

  measure();
  tx = LEASH[leash].lead * W - dog.offsetWidth / 2;
  sx = target;
  let alive = true;
  document.fonts?.ready.then(() => alive && measure());
  raf = requestAnimationFrame(tick);
  cleanups.push(() => {
    alive = false;
    cancelAnimationFrame(raf);
    walk.style.height = "";
    world.style.transform = "";
    far.style.transform = "";
    far.innerHTML = "";
  });
  return done;
}

export default function WalkEngine() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const root = cv?.closest<HTMLElement>("[data-walk]");
    if (!cv || !root) return;
    return start(root, cv);
  }, []);
  return <canvas ref={ref} className={s.rope} aria-hidden="true" />;
}
