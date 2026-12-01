/**
 * PRP-04 — how agent-written text is shown to the owner (pure, client-safe).
 *
 * The Proposals tab renders an agent's content as PLAIN TEXT: never
 * interpreted Markdown, never a clickable link. On top of that, what a
 * reader could not see is made visible:
 *   - invisible and writing-direction characters (zero-width, bidi
 *     overrides and isolates, BOM, soft hyphen, tag characters…) become a
 *     marked `[U+XXXX]` segment;
 *   - HTML comments (`<!-- … -->`, invisible once rendered as Markdown)
 *     are marked as such.
 *
 * Plus a line diff (LCS) for the current → proposed view.
 */

/** Characters a reader cannot see, or that reorder what they see. */
const INVISIBLE_RANGES: readonly [number, number][] = [
  [0x00ad, 0x00ad], // soft hyphen
  [0x034f, 0x034f], // combining grapheme joiner
  [0x061c, 0x061c], // Arabic letter mark
  [0x115f, 0x1160], // Hangul fillers
  [0x17b4, 0x17b5], // Khmer inherent vowels
  [0x180b, 0x180f], // Mongolian variation selectors, vowel separator
  [0x200b, 0x200f], // zero-width space / joiners, LRM, RLM
  [0x202a, 0x202e], // bidi embeddings and overrides
  [0x2060, 0x206f], // word joiner, invisible operators, bidi isolates
  [0x3164, 0x3164], // Hangul filler
  [0xfe00, 0xfe0f], // variation selectors
  [0xfeff, 0xfeff], // BOM / zero-width no-break space
  [0xffa0, 0xffa0], // halfwidth Hangul filler
  [0xfff9, 0xfffb], // interlinear annotations
  [0xe0000, 0xe007f], // tag characters
];

/** Built from code points so the source holds no invisible character. */
const INVISIBLE_RE = new RegExp(
  `[${INVISIBLE_RANGES.map(([a, b]) =>
    a === b ? String.fromCodePoint(a) : `${String.fromCodePoint(a)}-${String.fromCodePoint(b)}`
  ).join("")}]`,
  "gu"
);

export interface TextSegment {
  text: string;
  /** `invisible`: a hidden character shown as its code point; `comment`: an HTML comment. */
  mark?: "invisible" | "comment";
}

function codePointLabel(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  return `[U+${cp.toString(16).toUpperCase().padStart(4, "0")}]`;
}

function splitInvisible(s: string, out: TextSegment[]): void {
  let last = 0;
  for (const m of s.matchAll(INVISIBLE_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: s.slice(last, i) });
    out.push({ text: codePointLabel(m[0]), mark: "invisible" });
    last = i + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
}

/**
 * A value as one line of JSON (U+2028 / U+2029 escaped: some renderers
 * break lines there). Strings are quoted, so a newline or a control
 * character inside a value is shown escaped (`\n`) and can never fake
 * another line.
 */
export function oneLineJson(v: unknown): string {
  return (JSON.stringify(v) ?? "undefined")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** A field or argument name as one line: as it is when plain, else JSON-encoded. */
export function oneLineName(name: string): string {
  return /^[A-Za-z0-9_.-]+$/.test(name) ? name : oneLineJson(name);
}

/** Split a text into plain and marked segments (see module doc). */
export function revealSegments(s: string): TextSegment[] {
  const out: TextSegment[] = [];
  const re = /<!--[\s\S]*?(?:-->|$)/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) splitInvisible(s.slice(last, i), out);
    const inner: TextSegment[] = [];
    splitInvisible(m[0], inner);
    out.push({ text: inner.map((x) => x.text).join(""), mark: "comment" });
    last = i + m[0].length;
  }
  if (last < s.length) splitInvisible(s.slice(last), out);
  return out;
}

/** What the owner should be warned about before reading a proposal. */
export function hiddenContentWarnings(s: string): string[] {
  const w: string[] = [];
  const invisible = [...s.matchAll(INVISIBLE_RE)].length;
  if (invisible > 0) {
    w.push(
      `${invisible} invisible or text-direction character${invisible === 1 ? "" : "s"} (shown as [U+…])`
    );
  }
  const comments = [...s.matchAll(/<!--/g)].length;
  if (comments > 0) {
    w.push(`${comments} HTML comment${comments === 1 ? "" : "s"} (hidden once rendered)`);
  }
  return w;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

const MAX_DIFF_CELLS = 4_000_000;

/** Line diff of `before` → `after` (longest common subsequence). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_DIFF_CELLS) {
    return [
      ...a.map((text) => ({ kind: "del" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }
  // lcs[i][j] = LCS length of a[i..] and b[j..], flattened.
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * w + j + 1]! + 1
          : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) {
      out.push({ kind: "del", text: a[i]! });
      i++;
    } else {
      out.push({ kind: "add", text: b[j]! });
      j++;
    }
  }
  while (i < n) out.push({ kind: "del", text: a[i++]! });
  while (j < m) out.push({ kind: "add", text: b[j++]! });
  return out;
}

/** A run of unchanged lines left out of a context diff. */
export interface DiffGap {
  kind: "gap";
  /** How many unchanged lines are hidden. */
  count: number;
}

/**
 * U15 (UX audit 2026-11): only the changed lines of a diff, each with up to
 * `context` unchanged lines around it; the unchanged runs in between become
 * one gap. A diff without any change gives an empty list.
 */
export function contextDiff(lines: readonly DiffLine[], context = 2): (DiffLine | DiffGap)[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.kind === "same") return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) {
      keep[j] = true;
    }
  });
  if (!keep.includes(true)) return [];
  const out: (DiffLine | DiffGap)[] = [];
  let hidden = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (hidden > 0) out.push({ kind: "gap", count: hidden });
      hidden = 0;
      out.push(l);
    } else {
      hidden++;
    }
  });
  if (hidden > 0) out.push({ kind: "gap", count: hidden });
  return out;
}

/** The slice of a brain proposal its title reads (client-safe). */
export interface ProposalTitleInput {
  target:
    | { kind: "profile"; profile: string }
    | { kind: "fact"; subject: string; replaces: string | null }
    | { kind: "skill"; name: string; skillId: string | null };
  payload?: object | undefined;
}

/**
 * What a brain proposal changes, in one line (Profiles v3 vocabulary): the
 * `default` document is "About you"; another document is a profile's
 * instructions, by name. Sent by GET /api/config/proposals as `title`.
 */
export function proposalTitle(p: ProposalTitleInput): string {
  switch (p.target.kind) {
    case "fact":
      return p.target.replaces
        ? `Update a fact on "${p.target.subject}"`
        : `New fact on "${p.target.subject}"`;
    case "profile": {
      const replace = (p.payload as { mode?: unknown } | undefined)?.mode === "replace";
      const what =
        p.target.profile === "default" ? "About you" : `the instructions "${p.target.profile}"`;
      return `${replace ? "Rewrite" : "Add to"} ${what}`;
    }
    case "skill":
      return p.target.skillId
        ? `New version of skill "${p.target.name}"`
        : `New skill "${p.target.name}"`;
  }
}
