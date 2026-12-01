/**
 * TRU-03 (Kebab House phase 1): provenance of vault notes.
 *
 * Every note carries, or implicitly has, a `provenance` frontmatter field:
 *   - `external`  — fetched from the web (`save_article`), never trusted;
 *   - `assistant` — written by the model through `vault_write`/`vault_append`;
 *   - `user`      — anything else (notes without the field were written by
 *                   the user in Obsidian or by hand).
 *
 * The value is a label for the trust model, not an authenticated claim:
 * whoever can write the note can write the field. Writers here only ever
 * ADD the field when it is missing, they never overwrite an existing value
 * (so an `external` article appended to by the model stays `external`).
 *
 * YAML is read through the hardened `loadVaultYaml` parser (SEC-14). The
 * field is inserted as a text line rather than re-serialising the block, so
 * the user's own frontmatter formatting is preserved byte for byte.
 */
import yaml from "js-yaml";
import { loadVaultYaml } from "./yaml-safe";

export type Provenance = "user" | "assistant" | "external";

const KNOWN: ReadonlySet<string> = new Set(["user", "assistant", "external"]);

/** Normalise a frontmatter object (or null) to a provenance value. */
export function provenanceOf(frontmatter: Record<string, unknown> | null | undefined): Provenance {
  const raw = frontmatter?.provenance;
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (KNOWN.has(v)) return v as Provenance;
  }
  return "user";
}

interface FrontmatterSplit {
  /** Offset just after the opening `---` line. */
  bodyStart: number;
  /** Raw YAML between the fences. */
  block: string;
}

function splitFrontmatter(content: string): FrontmatterSplit | null {
  const open = /^---[ \t]*\r?\n/.exec(content);
  if (!open) return null;
  const bodyStart = open[0].length;
  // Same closing rule as vault_read: the first "\n---" after the opener. An
  // empty block ("---\n---") closes immediately.
  if (content.startsWith("---", bodyStart)) return { bodyStart, block: "" };
  const end = content.indexOf("\n---", bodyStart);
  if (end === -1) return null;
  return { bodyStart, block: content.slice(bodyStart, end) };
}

/**
 * Parse a note's frontmatter with the hardened parser. Returns null when the
 * note has no frontmatter, the block is not a mapping, or it fails to parse.
 */
export function parseNoteFrontmatter(content: string): Record<string, unknown> | null {
  const split = splitFrontmatter(content);
  if (!split) return null;
  try {
    const parsed = loadVaultYaml(split.block);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * B-03: whether the note opens a frontmatter block this parser cannot read
 * as a mapping (bad YAML, anchors or aliases, a list, a scalar, too large).
 * Such a note cannot prove where it comes from, so it is framed as
 * untrusted (see `noteAgent`).
 */
export function hasUnreadableFrontmatter(content: string): boolean {
  const split = splitFrontmatter(content);
  if (!split) return false;
  try {
    const parsed = loadVaultYaml(split.block);
    if (parsed === null || parsed === undefined) return false;
    return typeof parsed !== "object" || Array.isArray(parsed);
  } catch {
    return true;
  }
}

/** Provenance of a whole note (content including its frontmatter). */
export function noteProvenance(content: string): Provenance {
  return provenanceOf(parseNoteFrontmatter(content));
}

/**
 * Return `content` with a `provenance: <value>` field when the note does not
 * already declare one. Never clobbers an existing value.
 *
 *   - no frontmatter          → a new block is prepended;
 *   - frontmatter without it  → the line is inserted at the top of the block;
 *   - frontmatter with it     → unchanged;
 *   - frontmatter that fails to parse, or is not a mapping → unchanged (we
 *     do not risk corrupting a block we cannot read); such a note reads as
 *     `user`.
 */
export function ensureProvenance(content: string, value: Provenance): string {
  const split = splitFrontmatter(content);
  if (!split) {
    return `---\nprovenance: ${value}\n---\n\n${content}`;
  }
  let parsed: unknown;
  try {
    parsed = loadVaultYaml(split.block);
  } catch {
    return content;
  }
  if (parsed === null || parsed === undefined) {
    // Empty or comment-only block.
    if (/^provenance\s*:/m.test(split.block)) return content;
  } else if (typeof parsed !== "object" || Array.isArray(parsed)) {
    return content;
  } else if (Object.prototype.hasOwnProperty.call(parsed, "provenance")) {
    return content;
  }
  return (
    content.slice(0, split.bodyStart) + `provenance: ${value}\n` + content.slice(split.bodyStart)
  );
}

/**
 * AGT-08 (spec §7.5 rule 6): return `content` with these top-level
 * frontmatter fields SET (added or replaced), every other field kept. The
 * block is re-serialised. Throws when the note has a frontmatter block that
 * cannot be read as a mapping: the caller must not guess what it holds.
 */
export function setFrontmatterFields(content: string, fields: Record<string, string>): string {
  const split = splitFrontmatter(content);
  let current: Record<string, unknown> = {};
  let body: string;
  if (split) {
    let parsed: unknown;
    try {
      parsed = loadVaultYaml(split.block);
    } catch {
      throw new Error("The note's frontmatter cannot be parsed; fix its YAML block first.");
    }
    if (parsed !== null && parsed !== undefined) {
      if (typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("The note's frontmatter is not a mapping; fix its YAML block first.");
      }
      current = parsed as Record<string, unknown>;
    }
    // After the block: the closing fence, then the body.
    const rest = content.slice(split.bodyStart + split.block.length);
    body = rest.replace(/^(\r?\n)?---[ \t]*/, "");
    if (!/^\r?\n/.test(body)) body = `\n${body}`;
  } else {
    body = `\n\n${content}`;
  }
  const next = { ...current, ...fields };
  // B-03: `noRefs` — a value seen twice is written twice, never as an
  // anchor and alias that `loadVaultYaml` refuses on the next read.
  const yamlStr = yaml
    .dump(next, { lineWidth: -1, quotingType: '"', forceQuotes: false, noRefs: true })
    .trimEnd();
  return `---\n${yamlStr}\n---${body}`;
}

/** Label given to a note whose frontmatter cannot be read (B-03). */
export const UNREADABLE_FRONTMATTER_AGENT = "unknown (unreadable frontmatter)";

/**
 * AGT-08: the `agent:` label of a note written by an Asks first client, or
 * `null`. B-03 (2026-11 audit): a note whose frontmatter block cannot be
 * read gets `UNREADABLE_FRONTMATTER_AGENT` — it might be an agent's note
 * that lost its label, so it is framed as untrusted by default.
 */
export function noteAgent(content: string): string | null {
  if (hasUnreadableFrontmatter(content)) return UNREADABLE_FRONTMATTER_AGENT;
  const v = parseNoteFrontmatter(content)?.agent;
  if (typeof v === "string") return v.trim() ? v : null;
  // Any other non-empty value (a number, a list…) still marks an agent's note.
  if (v === null || v === undefined || v === false) return null;
  const text = typeof v === "object" ? JSON.stringify(v) : String(v);
  return text.trim() ? text : null;
}
