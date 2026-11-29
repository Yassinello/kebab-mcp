/**
 * MEM-01 (personal brain spec §8, lot C) — the memory note format.
 *
 * One note per subject, `Memory/<slug>.md`, readable as is by Obsidian and
 * by Basic Memory:
 *
 *   ---
 *   title: Maria Dupont
 *   type: memory
 *   updated: 2026-11-29
 *   ---
 *
 *   # Maria Dupont
 *
 *   ## Observations
 *
 *   - [préférence] Préfère les réunions le matin #agenda (source: Telegram, 2026-11-29)
 *
 *   ## Relations
 *
 *   - travaille_chez [[Cartelis]]
 *
 * Design: the note is kept as its LINES. Parsing only reads them (facts,
 * relations, frontmatter); every edit (append, replace, remove a fact,
 * bump `updated:`) touches the lines it is about and nothing else. So
 * `serializeMemoryNote(parseMemoryNote(x)) === x` for ANY text, including a
 * note edited by hand, and a line the parser does not recognise is kept
 * byte for byte.
 *
 * A fact's id is the first 8 hex characters of the SHA-256 of its
 * normalised line (NFC, trimmed, inner whitespace collapsed, `*`/`+` bullet
 * read as `-`), computed at read time: nothing is stored in the line, so a
 * hand edit never breaks anything (the edited line simply has a new id).
 *
 * Pure module: no KV, no vault, no config.
 */
import { createHash } from "node:crypto";
import { parseNoteFrontmatter } from "@/connectors/vault/lib/provenance";

export const MEMORY_FOLDER = "Memory/";

/** One observation line: `- [category] text #tag (context)`. */
export interface MemoryFact {
  /** 8 hex characters, from the normalised line. */
  id: string;
  /** Index of the line in the note. */
  line: number;
  /** The line exactly as stored. */
  raw: string;
  category: string;
  /** The fact without its tags and its trailing `(context)`. */
  text: string;
  tags: string[];
  /** The trailing parenthesis, without the parentheses ("" when none). */
  context: string;
  /** From a `(source: X, YYYY-MM-DD)` context. */
  source: string | null;
  date: string | null;
}

/** One relation line: `- relation [[Target]]`. */
export interface MemoryRelation {
  line: number;
  raw: string;
  relation: string;
  target: string;
}

export interface MemoryNote {
  /** The note's lines (split on "\n"; a "\r" stays in its line). */
  lines: string[];
  frontmatter: Record<string, unknown> | null;
  /** Frontmatter `title`, else the first `# ` heading, else null. */
  title: string | null;
  facts: MemoryFact[];
  relations: MemoryRelation[];
}

const OBSERVATION_RE = /^\s*[-*+]\s+\[([^\]\n]+)\]\s+(.*?)\s*$/;
const RELATION_RE = /^\s*[-*+]\s+([^\s[\]][^[\]]*?)\s+\[\[([^\]\n]+)\]\]\s*$/;
const CONTEXT_RE = /\(([^()]*)\)\s*$/;
const TAG_RE = /(^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu;
const SOURCE_CONTEXT_RE = /^source:\s*(.*?)(?:,\s*(\d{4}-\d{2}-\d{2}))?\s*$/i;
const FENCE_RE = /^\s*(```|~~~)/;
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

/** The normalised form of a line, the input of its id. */
export function normalizeFactLine(line: string): string {
  return line
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^[*+](?=\s)/, "-");
}

export function factId(line: string): string {
  return createHash("sha256").update(normalizeFactLine(line), "utf8").digest("hex").slice(0, 8);
}

export function isFactId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f]{8}$/.test(id);
}

/** Parse one line as an observation (no section check), or null. */
export function parseObservationLine(raw: string, lineIndex = 0): MemoryFact | null {
  const m = OBSERVATION_RE.exec(raw.replace(/\r$/, ""));
  if (!m) return null;
  const category = (m[1] ?? "").trim();
  // A Markdown task (`- [ ] …`, `- [x] …`) is not an observation.
  if (category === "" || category === "x" || category === "X") return null;
  let rest = m[2] ?? "";
  let context = "";
  const c = CONTEXT_RE.exec(rest);
  if (c) {
    context = (c[1] ?? "").trim();
    rest = rest.slice(0, c.index);
  }
  const tags: string[] = [];
  const text = rest
    .replace(TAG_RE, (_all, lead: string, tag: string) => {
      tags.push(tag);
      return lead;
    })
    .replace(/\s+/g, " ")
    .trim();
  let source: string | null = null;
  let date: string | null = null;
  const s = SOURCE_CONTEXT_RE.exec(context);
  if (s) {
    date = s[2] ?? null;
    // U14: a line written before the fix may carry its date twice
    // (`source: Telegram, 2026-11-29, 2026-11-29`): read the source without
    // the repeated date. The line itself is never rewritten.
    source = stripTrailingDate((s[1] ?? "").trim(), date) || null;
  }
  return { id: factId(raw), line: lineIndex, raw, category, text, tags, context, source, date };
}

function observationAt(raw: string, line: number): MemoryFact | null {
  return parseObservationLine(raw, line);
}

/**
 * Parse a note. Facts are the observation lines outside a `## Relations`
 * section and outside fenced code; relations are the relation lines
 * outside fenced code. Never throws.
 */
export function parseMemoryNote(content: string): MemoryNote {
  const lines = content.split("\n");
  const frontmatter = parseNoteFrontmatter(content);
  const facts: MemoryFact[] = [];
  const relations: MemoryRelation[] = [];
  let heading: string | null = null;
  let firstH1: string | null = null;
  let inFence = false;
  const bodyStart = frontmatterEnd(lines);
  for (let i = bodyStart; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.replace(/\r$/, "");
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = HEADING_RE.exec(line);
    if (h) {
      const level = (h[1] ?? "").length;
      const name = (h[2] ?? "").trim();
      if (level === 1 && firstH1 === null) firstH1 = name;
      if (level === 2) heading = name.toLowerCase();
      continue;
    }
    const inRelations = heading === "relations";
    if (!inRelations) {
      const f = observationAt(raw, i);
      if (f) {
        facts.push(f);
        continue;
      }
    }
    const r = RELATION_RE.exec(line);
    if (r) {
      relations.push({
        line: i,
        raw,
        relation: (r[1] ?? "").trim(),
        target: (r[2] ?? "").trim(),
      });
    }
  }
  const fmTitle =
    frontmatter && typeof frontmatter.title === "string" && frontmatter.title.trim()
      ? frontmatter.title.trim()
      : null;
  return { lines, frontmatter, title: fmTitle ?? firstH1, facts, relations };
}

export function serializeMemoryNote(note: Pick<MemoryNote, "lines">): string {
  return note.lines.join("\n");
}

/** Index of the first body line (after a closing `---`), 0 without frontmatter. */
function frontmatterEnd(lines: readonly string[]): number {
  if (!/^---[ \t]*\r?$/.test(lines[0] ?? "")) return 0;
  for (let i = 1; i < lines.length; i++) {
    if (/^---[ \t]*\r?$/.test(lines[i]!)) return i + 1;
  }
  return 0;
}

/** The line ending the note mostly uses ("\r" kept at the end of lines). */
function eol(lines: readonly string[]): string {
  const crlf = lines.filter((l) => l.endsWith("\r")).length;
  return crlf > 0 && crlf >= (lines.length - 1) / 2 ? "\r" : "";
}

// ── Writing ─────────────────────────────────────────────────────────────

export interface NewFact {
  category: string;
  text: string;
  tags?: readonly string[] | undefined;
  source: string;
  /** YYYY-MM-DD */
  date: string;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** A category: one line, without brackets. */
export function cleanCategory(category: string): string {
  return oneLine(category).replace(/[[\]]/g, "").trim();
}

/** A tag: letters, digits, `_`, `-`, `/` (a leading `#` is dropped). */
export function cleanTag(tag: string): string {
  return oneLine(tag)
    .replace(/^#+/, "")
    .replace(/[^\p{L}\p{N}_\-/]/gu, "-")
    .replace(/^[-/]+/, "")
    .slice(0, 40);
}

/** The source, inside the trailing parenthesis: no parentheses. */
function cleanSource(source: string): string {
  return oneLine(source).replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * The fact text as stored: one line; a trailing parenthesis would be read
 * as the context, so it is kept by turning its parentheses into brackets.
 */
export function cleanFactText(text: string): string {
  let t = oneLine(text);
  if (CONTEXT_RE.test(t)) t = t.replace(/\(([^()]*)\)\s*$/, "[$1]");
  return t;
}

const TRAILING_DATE_RE = /[,;]?\s*(\d{4}-\d{2}-\d{2})$/;

/** The source without a trailing date equal to `date` (U14). */
function stripTrailingDate(source: string, date: string | null): string {
  if (date === null) return source;
  const m = TRAILING_DATE_RE.exec(source);
  const head = m && m[1] === date ? source.slice(0, m.index).trim() : "";
  return head || source;
}

/**
 * `- [category] text #tag (source: X, YYYY-MM-DD)`
 *
 * U14: a source that already ends with a date (`Telegram, 2026-11-29`) is
 * not given a second one — its own date is the fact's date.
 */
export function formatObservation(f: NewFact): string {
  const tags = (f.tags ?? []).map(cleanTag).filter(Boolean);
  const parts = [`- [${cleanCategory(f.category) || "fact"}]`, cleanFactText(f.text)];
  for (const t of tags) parts.push(`#${t}`);
  const source = cleanSource(f.source);
  const dated = TRAILING_DATE_RE.exec(source);
  if (dated && source.slice(0, dated.index).trim()) {
    parts.push(`(source: ${source.slice(0, dated.index).trim()}, ${dated[1]})`);
  } else {
    parts.push(`(source: ${source}, ${f.date})`);
  }
  return parts.join(" ");
}

/** YAML scalar for a title (quoted when it needs to be). */
function yamlScalar(s: string): string {
  return /^[\p{L}\p{N}][\p{L}\p{N} .'_-]*$/u.test(s) && !/^(true|false|null|yes|no|~)$/i.test(s)
    ? s
    : JSON.stringify(s);
}

/** A new note for a subject, with its first fact. */
export function newMemoryNote(subject: string, firstLine: string, date: string): string {
  const title = oneLine(subject);
  return [
    "---",
    `title: ${yamlScalar(title)}`,
    "type: memory",
    `updated: ${date}`,
    "---",
    "",
    `# ${title}`,
    "",
    "## Observations",
    "",
    firstLine,
    "",
  ].join("\n");
}

/** Set `updated:` in an existing frontmatter (line edit); no frontmatter → unchanged. */
function touchUpdated(lines: string[], date: string): void {
  const end = frontmatterEnd(lines);
  if (end === 0) return;
  const cr = lines[0]!.endsWith("\r") ? "\r" : "";
  for (let i = 1; i < end - 1; i++) {
    if (/^updated\s*:/.test(lines[i]!)) {
      lines[i] = `updated: ${date}${cr}`;
      return;
    }
  }
  lines.splice(end - 1, 0, `updated: ${date}${cr}`);
}

/** The marker of a code fence still open at the end of the note, or null. */
function openFenceAtEnd(lines: readonly string[]): string | null {
  let open: string | null = null;
  for (let i = frontmatterEnd(lines); i < lines.length; i++) {
    const m = FENCE_RE.exec(lines[i]!.replace(/\r$/, ""));
    if (m) open = open === null ? (m[1] ?? "```") : null;
  }
  return open;
}

function findSection(
  lines: readonly string[],
  name: string
): { start: number; end: number } | null {
  let inFence = false;
  let start = -1;
  for (let i = frontmatterEnd(lines); i < lines.length; i++) {
    const line = lines[i]!.replace(/\r$/, "");
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = HEADING_RE.exec(line);
    if (!h) continue;
    const level = (h[1] ?? "").length;
    if (start === -1) {
      if (level === 2 && (h[2] ?? "").trim().toLowerCase() === name) start = i;
    } else if (level <= 2) {
      return { start, end: i };
    }
  }
  return start === -1 ? null : { start, end: lines.length };
}

/**
 * Add an observation line: after the last fact of `## Observations` (or
 * right under the heading), creating the section at the end when the
 * note has none. Every other line is kept as is.
 */
export function appendObservation(content: string, line: string, date: string): string {
  const lines = content.split("\n");
  const cr = eol(lines);
  const section = findSection(lines, "observations");
  if (section) {
    let at = section.start + 1;
    for (const f of parseMemoryNote(content).facts) {
      if (f.line > section.start && f.line < section.end) at = f.line + 1;
    }
    if (at === section.start + 1) {
      // No fact yet: keep one blank line under the heading. The last
      // element of `lines` is "" when the note ends with a newline: it is
      // not a blank line to step over.
      const blank = (lines[at] ?? "x").replace(/\r$/, "").trim() === "";
      if (blank && at < lines.length - 1) at++;
      else lines.splice(at++, 0, cr);
    }
    lines.splice(at, 0, `${line}${cr}`);
    // Keep a blank line before the next heading.
    const next = lines[at + 1];
    if (next !== undefined && HEADING_RE.test(next.replace(/\r$/, ""))) lines.splice(at + 1, 0, cr);
  } else {
    // The final "" only marks a trailing newline: it is re-added at the end.
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    // A note ending inside an unclosed code fence: close it first, or the
    // new section would be read as code.
    const fence = openFenceAtEnd(lines);
    if (fence !== null) lines.push(`${fence}${cr}`);
    if (lines.length > 0) lines.push(cr);
    lines.push(`## Observations${cr}`, cr, `${line}${cr}`, "");
  }
  touchUpdated(lines, date);
  return lines.join("\n");
}

/** Replace the fact with this id by a new line. `null` when the id is unknown. */
export function replaceObservation(
  content: string,
  id: string,
  line: string,
  date: string
): string | null {
  const note = parseMemoryNote(content);
  const fact = note.facts.find((f) => f.id === id);
  if (!fact) return null;
  const lines = [...note.lines];
  const cr = fact.raw.endsWith("\r") ? "\r" : "";
  lines[fact.line] = `${line}${cr}`;
  touchUpdated(lines, date);
  return lines.join("\n");
}

/**
 * Remove every line of the fact with this id (a repeated identical line is
 * the same fact). The note itself is kept. `null` when the id is unknown.
 */
export function removeObservation(content: string, id: string, date: string): string | null {
  const note = parseMemoryNote(content);
  const drop = new Set(note.facts.filter((f) => f.id === id).map((f) => f.line));
  if (drop.size === 0) return null;
  const lines = note.lines.filter((_l, i) => !drop.has(i));
  touchUpdated(lines, date);
  return lines.join("\n");
}

// ── Subjects ────────────────────────────────────────────────────────────

/** `Maria Dupont` → `maria-dupont` (accents folded; letters of any script kept). */
export function subjectSlug(subject: string): string {
  return oneLine(subject)
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
}

export function subjectPath(subject: string): string | null {
  const slug = subjectSlug(subject);
  return slug ? `${MEMORY_FOLDER}${slug}.md` : null;
}

/** Same subject, ignoring case, accents and punctuation. */
export function sameSubject(a: string, b: string): boolean {
  const sa = subjectSlug(a);
  return sa !== "" && sa === subjectSlug(b);
}

/** The subject of a note: its title, else its file name. */
export function noteSubject(path: string, note: Pick<MemoryNote, "title">): string {
  if (note.title) return note.title;
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.md$/i, "");
}

/** Two facts say the same thing (category and text, ignoring case, accents and spacing). */
export function sameFact(
  a: Pick<MemoryFact, "category" | "text">,
  b: Pick<MemoryFact, "category" | "text">
): boolean {
  const fold = (s: string) =>
    s
      .normalize("NFD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  return fold(a.category) === fold(b.category) && fold(a.text) === fold(b.text);
}
