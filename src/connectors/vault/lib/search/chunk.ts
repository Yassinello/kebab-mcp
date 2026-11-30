/**
 * MSR-01 / MSR-05: a note cut into passages — the unit every search engine
 * indexes (the lexical index today, a vector index later), so engines can be
 * fused passage for passage.
 *
 * Rules:
 *   - the frontmatter is not body text; its `title` names the note, and its
 *     `tags`, `aliases`, `description` and `summary` values are indexed with
 *     the first passage;
 *   - a heading (`#` to `######`, outside code fences) starts a new passage,
 *     unless the passage being built is still short (< MIN_WORDS words): tiny
 *     sections (one line under a heading) are grouped with the next ones;
 *   - paragraphs are grouped up to MAX_WORDS words; a longer paragraph is cut
 *     into windows of MAX_WORDS words;
 *   - every passage keeps the heading in effect where it starts and its
 *     offset in the note (`start`, in UTF-16 code units of the content);
 *   - the text indexed for a passage is the note title, the heading and the
 *     passage (`indexedText`), so a title word counts in every passage.
 *
 * A note without body text still gets one (empty) passage, so its title and
 * tags are searchable. Notes are indexed up to MAX_INDEXED_CHARS.
 */
import { parseNoteFrontmatter } from "../provenance";
import { baseName } from "../paths";

export const MAX_WORDS = 400;
export const MIN_WORDS = 50;
export const MAX_INDEXED_CHARS = 300_000;
/** The passage returned to the client (MSR-05): at most this many characters. */
export const PASSAGE_CHARS = 600;

export interface Chunk {
  /** Innermost heading in effect where the passage starts, or null. */
  heading: string | null;
  /** The passage, as written in the note (trimmed). */
  text: string;
  /** Offset of the passage in the note content. */
  start: number;
}

export interface ChunkedNote {
  title: string;
  /** Frontmatter values worth searching (tags, aliases, description, summary). */
  meta: string;
  passages: Chunk[];
}

interface Block {
  kind: "heading" | "para";
  start: number;
  end: number;
  text: string;
  words: number;
}

const WORD_RE = /[\p{L}\p{N}]+/gu;

function countWords(s: string): number {
  return s.match(WORD_RE)?.length ?? 0;
}

function frontmatterEnd(content: string): number {
  const open = /^---[ \t]*\r?\n/.exec(content);
  if (!open) return 0;
  const end = content.indexOf("\n---", open[0].length - 1);
  if (end === -1) return 0;
  const after = content.indexOf("\n", end + 4);
  return after === -1 ? content.length : after + 1;
}

function stringValues(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  return [];
}

/** Title of a note: frontmatter `title`, else the first `# ` heading, else the file name. */
function titleOf(path: string, content: string, fm: Record<string, unknown> | null): string {
  const t = fm?.title;
  if (typeof t === "string" && t.trim()) return t.trim().slice(0, 300);
  const h1 = /^#\s+(.+)$/m.exec(content.slice(frontmatterEnd(content)));
  if (h1?.[1]?.trim()) return h1[1].trim().slice(0, 300);
  return baseName(path).replace(/\.md$/i, "");
}

/** Split the body into heading lines and paragraphs (code fences are paragraphs). */
function blocks(content: string, from: number): Block[] {
  const out: Block[] = [];
  let pos = from;
  let para: { start: number; end: number } | null = null;
  let fence = false;
  const flushPara = () => {
    if (!para) return;
    const text = content.slice(para.start, para.end);
    out.push({ kind: "para", start: para.start, end: para.end, text, words: countWords(text) });
    para = null;
  };
  while (pos < content.length) {
    let nl = content.indexOf("\n", pos);
    if (nl === -1) nl = content.length;
    const line = content.slice(pos, nl);
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) fence = !fence;
    const heading = !fence ? /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (heading) {
      flushPara();
      const text = heading[2]!.trim();
      out.push({ kind: "heading", start: pos, end: nl, text, words: countWords(text) });
    } else if (trimmed === "" && !fence) {
      flushPara();
    } else if (para) {
      para.end = nl;
    } else {
      para = { start: pos, end: nl };
    }
    pos = nl + 1;
  }
  flushPara();
  return out;
}

/** Cut a long paragraph into windows of at most MAX_WORDS words. */
function windows(content: string, b: Block): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  const re = new RegExp(WORD_RE.source, "gu");
  let count = 0;
  let winStart = b.start;
  let lastEnd = b.start;
  let m: RegExpExecArray | null;
  const text = content.slice(b.start, b.end);
  while ((m = re.exec(text)) !== null) {
    if (count === MAX_WORDS) {
      out.push({ start: winStart, end: lastEnd });
      winStart = b.start + m.index;
      count = 0;
    }
    count++;
    lastEnd = b.start + m.index + m[0].length;
  }
  out.push({ start: winStart, end: b.end });
  return out;
}

export function chunkNote(path: string, rawContent: string): ChunkedNote {
  const content =
    rawContent.length > MAX_INDEXED_CHARS ? rawContent.slice(0, MAX_INDEXED_CHARS) : rawContent;
  const fm = parseNoteFrontmatter(content);
  const title = titleOf(path, content, fm);
  const meta = [
    ...stringValues(fm?.tags),
    ...stringValues(fm?.aliases),
    ...stringValues(fm?.description),
    ...stringValues(fm?.summary),
  ]
    .join(" ")
    .slice(0, 2000);

  const passages: Chunk[] = [];
  let heading: string | null = null;
  interface Building {
    heading: string | null;
    start: number;
    end: number;
    words: number;
  }
  const st: { cur: Building | null } = { cur: null };
  const flush = () => {
    const c = st.cur;
    if (c && c.words > 0) {
      passages.push({
        heading: c.heading,
        text: content.slice(c.start, c.end).trim(),
        start: c.start,
      });
    }
    st.cur = null;
  };

  for (const b of blocks(content, frontmatterEnd(content))) {
    if (b.kind === "heading") {
      heading = b.text;
      if (st.cur && st.cur.words >= MIN_WORDS) flush();
      // A short passage absorbs the heading (and what follows it).
      if (st.cur) st.cur.end = b.end;
      continue;
    }
    if (b.words > MAX_WORDS) {
      flush();
      for (const w of windows(content, b)) {
        st.cur = { heading, start: w.start, end: w.end, words: MAX_WORDS };
        flush();
      }
      continue;
    }
    if (st.cur && st.cur.words + b.words > MAX_WORDS) flush();
    if (st.cur) {
      st.cur.end = b.end;
      st.cur.words += b.words;
    } else {
      st.cur = { heading, start: b.start, end: b.end, words: b.words };
    }
  }
  flush();
  if (passages.length === 0) passages.push({ heading: null, text: "", start: 0 });
  return { title, meta, passages };
}

/** What the index reads for passage `i` of a note. */
export function indexedText(note: ChunkedNote, i: number): string {
  const p = note.passages[i];
  if (!p) return "";
  return [note.title, i === 0 ? note.meta : "", p.heading ?? "", p.text].join("\n");
}
