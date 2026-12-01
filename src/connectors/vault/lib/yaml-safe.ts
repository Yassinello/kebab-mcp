/**
 * SEC-14 (2026-11 audit): bounded YAML frontmatter parsing for vault notes.
 * Notes are external content (the vault repo may be shared or synced), so a
 * crafted note must not be able to blow up memory through alias expansion.
 * Mirrors the guards of `src/core/frontmatter.ts` while keeping the default
 * schema (vault tools rely on YAML dates).
 */
import yaml from "js-yaml";

const MAX_FRONTMATTER_BYTES = 16 * 1024;

/**
 * An anchor (`&name`) or alias (`*name`) where YAML reads one: at the start
 * of a line or after whitespace or a flow indicator, followed by a name
 * character. `R&D`, `a & b` and `*` alone stay allowed.
 */
const YAML_NODE_PROPERTY_RE = /(^|[\s[{,])[&*][^\s,[\]{}]/;

export function loadVaultYaml(block: string): unknown {
  if (Buffer.byteLength(block, "utf-8") > MAX_FRONTMATTER_BYTES) {
    throw new Error("Frontmatter too large");
  }
  // B-03 (2026-11 audit): any anchor or alias is refused, numeric names
  // (`&1`, `*1`) included — the old check only caught names starting with a
  // letter, so a note written with `&1` parsed here and was then re-dumped
  // with `&ref_0`, which this parser refuses on the next read.
  if (YAML_NODE_PROPERTY_RE.test(block)) {
    throw new Error("Frontmatter contains YAML anchors/aliases");
  }
  return yaml.load(block);
}
