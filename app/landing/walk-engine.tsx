"use client";

import { useEffect, useRef } from "react";
import s from "./walk.module.css";
import { LEASHES, type LeashValue } from "./leashes";

/**
 * The walk engine: progressive enhancement over the server-rendered page.
 *
 * Always: the tooltip buttons (César, Every AI client) toggle their note.
 * When motion is allowed: the page becomes one long street. Scrolling walks
 * César down it on a physics leash (a verlet rope drawn on a canvas held by
 * the header's "Adopt him, free" button), the leash length sets how far
 * ahead he goes, plates swing when he passes under them, he comments on
 * each stop, clears the Eiffel tower, walks into ClaudiPT and comes out
 * with his brain in a doggy bag, turns the "Pack your brain" tabs, drafts
 * the 9:00 invites, begs when a call to action is hovered and jumps when
 * poked. The walk ends at home, at night. "Play with César" (in the stops
 * bar) starts a 45-second runner game over the street.
 */

const BAG_SAYS: Record<string, string> = {
  identity: "John hates meetings before 10.\nJohn and I agree.",
  memory: "I remember everything.\nYes. Even that.",
  skills: "Sit. Fetch. Weekly review.\nOnly one of these is fun.",
  connectors: "Keys to Slack, Notion, LinkedIn.\nI have not posted anything. Yet.",
};

/** What he says in front of ClaudiPT, inside, back out with the bag, under the mission. */
const RESTO_SAYS = [
  "Claude steak. Gemini pasta.\nI am starving.",
  "Table for one brain, please.",
  "Nearly left my brain in there.\nI would have come out dumb as a dog.",
  "My job: fetch your brain.\nI do not even chew it.",
];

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

/* The game's obstacles and brains: [width, height, svg]. Static markup. */
const SV = {
  hyd: [
    44,
    62,
    '<svg viewBox="0 0 60 84" fill="none" stroke="#17171C" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"><path d="M18 84V32q12-22 24 0v52z" fill="#FF6B2C"/><path d="M12 32h36M8 54h10M42 54h10M24 16h12"/></svg>',
  ],
  cone: [
    36,
    46,
    '<svg viewBox="0 0 40 50" fill="none" stroke="#17171C" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"><path d="M14 44L20 6l6 38z" fill="#FF6B2C"/><path d="M6 46h28M16.5 28h7"/></svg>',
  ],
  tow: [
    62,
    116,
    '<svg viewBox="0 0 120 224" fill="none" stroke="#17171C" stroke-width="7" stroke-linecap="round"><path d="M8 222Q48 150 55 12M112 222Q72 150 65 12M53 12h14M60 12V2M36 150h48M45 100h30M24 196Q60 160 96 196"/></svg>',
  ],
  kiosk: [
    86,
    66,
    '<svg viewBox="0 0 90 70" fill="none" stroke="#17171C" stroke-width="4" stroke-linejoin="round"><path d="M8 68V26h74v42z" fill="#fff"/><path d="M2 8h86l-6 18H8z" fill="#FF6B2C"/><path d="M36 68V44h18v24"/></svg>',
  ],
  cat: [
    58,
    48,
    '<svg viewBox="0 0 60 50"><path d="M52 48V28q0-10-10-10H27l-2-9-6 7-6-7-2 11q-6 4-6 12v6h8v-4h6v12h8V36h14v12z" fill="#17171C"/><circle cx="13" cy="25" r="2.4" fill="#FF6B2C"/><circle cx="21" cy="25" r="2.4" fill="#FF6B2C"/><path d="M52 30q8-4 5-16" fill="none" stroke="#17171C" stroke-width="4" stroke-linecap="round"/></svg>',
  ],
  bird: [
    54,
    32,
    '<svg viewBox="0 0 60 36" fill="none" stroke="#17171C" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 18q12-16 26 0 14-16 26 0"/><circle cx="30" cy="21" r="6" fill="#17171C" stroke="none"/></svg>',
  ],
  brain: [
    46,
    38,
    '<svg viewBox="0 0 50 40"><path d="M8 34a9 9 0 0 1 3-17 10 10 0 0 1 17-7 9 9 0 0 1 15 8 8 8 0 0 1-2 16z" fill="#FF6B2C" stroke="#17171C" stroke-width="4" stroke-linejoin="round"/><path d="M25 12v20M17 22h6M28 26h7" stroke="#17171C" stroke-width="3" stroke-linecap="round" fill="none"/></svg>',
  ],
} as const satisfies Record<string, readonly [number, number, string]>;
type Kind = keyof typeof SV;
/** The game lasts 45 s; every 9 s the street speeds up (five speeds). */
const DUR = 45;
const MULT = [1, 1.3, 1.65, 2.05, 2.5];
const POOL: Kind[][] = [
  ["hyd", "cone"],
  ["hyd", "cone", "tow", "bird"],
  ["hyd", "cone", "tow", "bird", "cat", "kiosk"],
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
  inside: s.inside ?? "",
  happy: s.happy ?? "",
  run: s.run ?? "",
  gaming: s.gaming ?? "",
  boost: s.boost ?? "",
  item: s.item ?? "",
  lost: s.lost ?? "",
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

  // The tooltips: buttons that toggle their note (hover shows it too).
  for (const tip of $$<HTMLButtonElement>("[data-tip]")) {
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
  let gaming = false;
  // Meet: the Eiffel tower he jumps; Why: the restaurant door and the mission plate.
  const tower = $("tower");
  const door = $("door");
  const mission = $("mission");
  let tz = false;
  let rz = -1;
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
              if (last === cards[0]) say.textContent = "Three invites drafted.\nYour call, boss.";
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
    if (gaming) return;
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
    if (id === "why" && door && mission) {
      // he walks into the restaurant hungry and comes out with his brain in a bag
      const t = dog.getBoundingClientRect();
      const cx = t.left + t.width / 2;
      const d = door.getBoundingClientRect();
      const dx = cx - (d.left + d.width / 2);
      const z = dx < -70 ? 0 : dx < 60 ? 1 : cx < mission.getBoundingClientRect().left ? 2 : 3;
      dog.classList.toggle(C.bagged, z >= 2);
      dog.classList.toggle(C.inside, z === 1);
      if (z !== rz) {
        rz = z;
        say.textContent = RESTO_SAYS[z] ?? "";
      }
    } else if (rz !== -1) {
      rz = -1;
      dog.classList.remove(C.inside);
    }
    if (id === "meet" && tower) {
      // he clears the Eiffel tower in one jump; the height follows the scroll
      const t = dog.getBoundingClientRect();
      const r = tower.getBoundingClientRect();
      const dx = t.left + t.width / 2 - (r.left + r.width / 2);
      const R = r.width / 2 + 80;
      const k = Math.abs(dx) < R ? 1 - (dx / R) * (dx / R) : 0;
      lift(-k * (r.height + 40));
      if (k > 0 !== tz) {
        tz = k > 0;
        say.textContent = tz ? "Oui, I am French.\nWatch this." : (sts[0]?.dataset.say ?? "");
      }
    } else if (tz || flip.style.translate) {
      lift(0);
      tz = false;
    }
  }

  /** Lifts César (and his speech bubble) off the ground; 0 puts him back. */
  function lift(y: number) {
    const v = y ? `0 ${y.toFixed(1)}px` : "";
    flip.style.translate = v;
    say.style.translate = v;
  }

  // Hovering a call to action: he begs.
  let beg: Animation | null = null;
  for (const a of [hand, ...$$<HTMLElement>("[data-beg]")]) {
    on(a, "pointerenter", () => {
      dog.classList.add(C.happy);
      say.textContent = "Yes. Yes. YES.";
      beg?.cancel();
      beg = flip.animate([{ translate: "0 0" }, { translate: "0 -34px" }, { translate: "0 0" }], {
        duration: 300,
        iterations: Infinity,
        easing: "ease-out",
      });
    });
    on(a, "pointerleave", () => {
      dog.classList.remove(C.happy);
      beg?.cancel();
      beg = null;
    });
  }

  // ---- Play with César: 45 seconds, three paws, five speeds.
  // Jump the obstacles, catch the brains.
  const game = $("game")!;
  const playBtn = $<HTMLButtonElement>("play")!;
  const gscoreEl = $("gscore")!;
  const gpaws = $("gpaws")!;
  const pawEls = $$<HTMLElement>(":scope > span", gpaws);
  const gtime = $("gtime")!;
  const gend = $("gend")!;
  const gh = $("gh")!;
  const gp = $("gp")!;
  type Thing = {
    el: HTMLElement;
    kind: Kind;
    w: number;
    h: number;
    alt: number;
    x: number;
    fast: number;
    done?: boolean;
  };
  let things: Thing[] = [];
  let gy = 0;
  let gvy = 0;
  let gt = 0;
  let gscore = 0;
  let gnext = 0;
  let glast = 0;
  let ghurt = 0;
  let best = 0;
  let over = false;
  let paws = 3;
  let level = 0;
  let graf = 0;
  const saved = (n: number) => `${n}${n === 1 ? " brain saved." : " brains saved."}`;

  function paint() {
    gscoreEl.textContent = String(gscore);
    pawEls.forEach((p, i) => p.classList.toggle(C.lost, i >= paws));
    gpaws.setAttribute("aria-label", `Paws left: ${paws}`);
    gtime.textContent = `${Math.max(0, Math.ceil(DUR - gt))} s`;
  }
  function spawn(kind: Kind, alt = 0) {
    const [w, h, svg] = SV[kind];
    const el = document.createElement("div");
    el.className = C.item;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    el.innerHTML = svg;
    game.appendChild(el);
    things.push({ el, kind, w, h, alt, x: innerWidth + 20, fast: kind === "cat" ? 1.45 : 1 });
  }
  function clearThings() {
    things.forEach((t) => t.el.remove());
    things = [];
  }
  function startGame() {
    gaming = true;
    over = false;
    clearThings();
    gy = gvy = gt = gscore = ghurt = level = 0;
    paws = 3;
    gnext = 0.8;
    glast = performance.now();
    game.hidden = false;
    gend.hidden = true;
    root.classList.add(C.gaming);
    document.documentElement.style.overflow = "hidden";
    dog.classList.add(C.run, C.bagged);
    dog.classList.remove(C.inside);
    say.textContent = "Space or tap to jump.";
    paint();
    // keys go to the game, not to the button that started it
    game.focus({ preventScroll: true });
    cancelAnimationFrame(graf);
    graf = requestAnimationFrame(step);
  }
  function stopGame() {
    gaming = false;
    cancelAnimationFrame(graf);
    clearThings();
    game.hidden = true;
    root.classList.remove(C.gaming);
    document.documentElement.style.overflow = "";
    dog.classList.remove(C.run);
    lift(0);
    rz = -1;
    tz = false;
    last = null;
  }
  function finish(out: boolean) {
    over = true;
    best = Math.max(best, gscore);
    gh.textContent = `${out ? "Out of paws. " : "Time. "}${saved(gscore)}`;
    gp.textContent = `Now save yours. Best this visit: ${best}.`;
    gend.hidden = false;
    // a late tap meant as a jump does not press a button
    gend.style.pointerEvents = "none";
    timers.push(window.setTimeout(() => (gend.style.pointerEvents = ""), 900));
    gh.focus({ preventScroll: true });
    dog.classList.remove(C.run);
    lift(0);
    say.textContent = out
      ? "I blame the leash."
      : gscore > 15
        ? "Good boy? Say it."
        : "Again. I was warming up.";
  }
  function jump() {
    if (gaming && !over && gy <= 0.5) gvy = 980;
  }
  function step(now: number) {
    if (!gaming || over) return;
    const real = (now - glast) / 1000;
    const dt = Math.min(0.04, real);
    glast = now;
    gt += Math.min(0.25, real);
    const lv = Math.min(4, Math.floor(gt / 9));
    if (lv !== level) {
      level = lv;
      say.textContent = lv === 4 ? "Full speed. Hold on." : "Faster.";
      game.classList.remove(C.boost);
      void game.offsetWidth;
      game.classList.add(C.boost);
    }
    const v = Math.max(300, Math.min(540, innerWidth * 0.38)) * MULT[level]!;
    gvy -= 2600 * dt;
    gy = Math.max(0, gy + gvy * dt);
    if (gy === 0) gvy = 0;
    lift(-gy);
    gnext -= dt;
    if (gnext <= 0) {
      if (Math.random() < 0.42 + level * 0.05) {
        const pool = POOL[Math.min(2, level)]!;
        const kind = pool[Math.floor(Math.random() * pool.length)]!;
        spawn(kind, kind === "bird" ? 128 : 0);
        if (kind !== "bird" && kind !== "tow" && Math.random() < 0.45) spawn("brain", 150);
      } else spawn("brain", Math.random() < 0.5 ? 18 : 140);
      gnext = (0.7 + Math.random() * 0.6) / (1 + 0.32 * level);
    }
    const G = ground.getBoundingClientRect().top;
    const d = dog.getBoundingClientRect();
    const dl = d.left + d.width * 0.36;
    const dr = d.left + d.width * 0.72;
    const db = G - gy;
    const dtop = db - d.height * 0.7;
    for (const it of things) {
      it.x -= v * it.fast * dt;
      const top = G - it.alt - it.h + (it.kind === "brain" || it.kind === "bird" ? 0 : 3);
      it.el.style.transform = `translate3d(${it.x.toFixed(1)}px,${top.toFixed(1)}px,0)`;
      if (!it.done && it.x < dr && it.x + it.w > dl && top < db && top + it.h > dtop) {
        if (it.kind === "brain") {
          it.done = true;
          it.el.remove();
          gscore++;
          say.textContent = saved(gscore);
        } else if (now > ghurt) {
          it.done = true;
          ghurt = now + 900;
          paws--;
          say.textContent =
            it.kind === "cat"
              ? "A cat. Of course."
              : it.kind === "bird"
                ? "Low bridge."
                : "Ouch. My paw.";
          flip.animate(
            [{ opacity: 1 }, { opacity: 0.2 }, { opacity: 1 }, { opacity: 0.2 }, { opacity: 1 }],
            {
              duration: 700,
            }
          );
          if (paws <= 0) {
            paint();
            finish(true);
            return;
          }
        }
      }
    }
    things = things.filter((it) => {
      if (it.x < -160) {
        it.el.remove();
        return false;
      }
      return true;
    });
    paint();
    if (gt >= DUR) {
      finish(false);
      return;
    }
    graf = requestAnimationFrame(step);
  }
  const quit = () => {
    stopGame();
    playBtn.focus({ preventScroll: true });
  };
  on(playBtn, "click", () => (gaming ? quit() : startGame()));
  on($("again")!, "click", startGame);
  on($("quit")!, "click", quit);
  on($("gquit")!, "click", quit);
  on($("gquit")!, "pointerdown", (e) => e.stopPropagation());
  on(window, "keydown", (e) => {
    if (!gaming) return;
    const k = e as KeyboardEvent;
    if (k.code === "Escape") quit();
    // once it is over, Space presses the focused button again
    else if (!over && (k.code === "Space" || k.code === "ArrowUp")) {
      k.preventDefault();
      jump();
    }
  });
  on(game, "pointerdown", jump);
  cleanups.push(() => {
    if (gaming) stopGame();
  });

  let raf = 0;
  function tick(now: number) {
    const prev = sx;
    sx += (target - sx) * 0.14;
    const v = sx - prev;
    if (Math.abs(v) > 0.08) facing = v > 0 ? 1 : -1;
    else if (amp < 0.03) facing = 1;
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
      if (stop !== 1) dog.classList.toggle(C.bagged, stop >= 2);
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
