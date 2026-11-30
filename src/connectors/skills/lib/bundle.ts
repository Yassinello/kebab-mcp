/**
 * Agent Skills bundle helpers (spec skills-library-v2 §4, §7, §9).
 *
 * Pure functions — no KV, no network:
 *  - name mapping between Doggybrain ids (`meeting_prep`) and Agent Skills names (`meeting-prep`);
 *  - bundled-file path validation + size limits;
 *  - SKILL.md serialization / parsing (frontmatter via js-yaml);
 *  - zip build / parse (fflate) with zip-bomb guards;
 *  - relay-skill generation.
 */

import yaml from "js-yaml";
import { toMsg } from "@/core/error-utils";
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from "fflate";
import { parseFrontmatter } from "@/core/frontmatter";
import { SETUP_PHRASE } from "@/core/client-links";

// ── Limits ──────────────────────────────────────────────────────────────

export const MAX_FILES_PER_SKILL = 30;
export const MAX_FILE_BYTES = 100 * 1024;
export const MAX_SKILL_FILES_BYTES = 512 * 1024;
export const MAX_ZIP_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_ZIP_INFLATED_BYTES = 5 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 200;
export const MAX_DESCRIPTION_CHARS = 1024;
export const MAX_TAGS = 10;

/** Text extensions accepted as bundled files (UTF-8 only in v2). */
const TEXT_EXTENSIONS = new Set([
  "md",
  "markdown",
  "txt",
  "py",
  "sh",
  "bash",
  "js",
  "mjs",
  "cjs",
  "ts",
  "json",
  "yaml",
  "yml",
  "toml",
  "csv",
  "tsv",
  "html",
  "css",
  "xml",
  "sql",
  "rb",
  "go",
  "rs",
  "java",
  "ini",
  "cfg",
  "env.example",
  "tex",
  "r",
  "ps1",
]);

// ── Names ───────────────────────────────────────────────────────────────

/** Doggybrain id (`[a-z0-9_]`) → Agent Skills name (`[a-z0-9-]`). */
export function toAgentName(id: string): string {
  return id.replace(/_/g, "-");
}

/** Agent Skills name or Doggybrain id → Doggybrain id. */
export function toKebabId(name: string): string {
  return name.trim().toLowerCase().replace(/-/g, "_");
}

/** Longest `name` the Agent Skills specification accepts. */
export const MAX_AGENT_NAME_CHARS = 64;

/**
 * SKX-04 — the Agent Skills naming rules: 1-64 characters, lowercase
 * letters and digits, single hyphens between them (none leading, trailing
 * or doubled). A Doggybrain id such as `a__b` or `_draft` maps to a name that
 * breaks them.
 */
export function isAgentSkillName(name: string): boolean {
  return name.length <= MAX_AGENT_NAME_CHARS && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

/**
 * SKX-04 — why a skill cannot be served through the MCP skills extension,
 * or `null`. There, the last URI segment must equal the frontmatter `name`
 * and that name must follow the Agent Skills naming rules. Such a skill
 * stays available through the tools (`skills_list`, `skill_load`).
 */
export function nativeSkillIssue(skill: { id: string }): string | null {
  const name = toAgentName(skill.id);
  if (isAgentSkillName(name)) return null;
  return name.length > MAX_AGENT_NAME_CHARS
    ? `"${name}" is longer than ${MAX_AGENT_NAME_CHARS} characters`
    : `"${name}" is not a valid Agent Skills name (lowercase letters, digits and single hyphens)`;
}

export function normalizeTag(tag: string): string {
  return tag
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== "string") continue;
    const n = normalizeTag(t);
    if (n && !out.includes(n)) out.push(n);
  }
  return out.slice(0, MAX_TAGS);
}

// ── Paths & files ───────────────────────────────────────────────────────

/**
 * Validate + normalize a bundled-file path. Returns null when unsafe:
 * absolute, backslashes, `..` / `.` segments, empty segments, hidden
 * top-level metadata (`__MACOSX`), the reserved `SKILL.md`, or too long.
 */
export function normalizeFilePath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const p = raw.trim();
  if (!p || p.length > 200) return null;
  if (p.startsWith("/") || p.includes("\\") || p.includes("\0")) return null;
  const segments = p.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return null;
    if (!/^[A-Za-z0-9._ -]+$/.test(seg)) return null;
  }
  if (segments[0] === "__MACOSX") return null;
  if (p.toLowerCase() === "skill.md") return null;
  return p;
}

export function isTextPath(path: string): boolean {
  const base = path.split("/").pop() ?? "";
  if (!base.includes(".")) return true; // e.g. LICENSE, Makefile
  const lower = base.toLowerCase();
  if (lower.endsWith(".env.example")) return true;
  const ext = lower.slice(lower.lastIndexOf(".") + 1);
  return TEXT_EXTENSIONS.has(ext);
}

export function byteLength(s: string): number {
  return Buffer.byteLength(s, "utf-8");
}

export type FilesValidation =
  | { ok: true; files: Record<string, string> }
  | { ok: false; error: string };

/** Validate a full files map against path rules and limits. */
export function validateFiles(input: Record<string, string>): FilesValidation {
  const out: Record<string, string> = {};
  let total = 0;
  const entries = Object.entries(input ?? {});
  if (entries.length > MAX_FILES_PER_SKILL) {
    return { ok: false, error: `Too many files (${entries.length} > ${MAX_FILES_PER_SKILL}).` };
  }
  for (const [rawPath, content] of entries) {
    const p = normalizeFilePath(rawPath);
    if (!p) return { ok: false, error: `Invalid file path: "${rawPath}".` };
    if (typeof content !== "string") return { ok: false, error: `File ${p} must be text.` };
    const size = byteLength(content);
    if (size > MAX_FILE_BYTES) {
      return { ok: false, error: `File ${p} is ${size} bytes (limit ${MAX_FILE_BYTES}).` };
    }
    total += size;
    if (out[p] !== undefined) return { ok: false, error: `Duplicate file path: ${p}.` };
    out[p] = content;
  }
  if (total > MAX_SKILL_FILES_BYTES) {
    return {
      ok: false,
      error: `Bundled files total ${total} bytes (limit ${MAX_SKILL_FILES_BYTES}).`,
    };
  }
  return { ok: true, files: out };
}

// ── SKILL.md ────────────────────────────────────────────────────────────

export interface SkillDoc {
  name: string; // agent name (hyphens)
  description: string;
  body: string;
  tags: string[];
  arguments: { name: string; description: string; required: boolean }[];
  /** Extra metadata to round-trip (kebab_id, version…). */
  metadata?: Record<string, unknown>;
}

export interface SerializeSkillMdOptions {
  /**
   * SKX-02 — write `metadata` as the Agent Skills specification defines it,
   * a map of strings to strings: tags become one comma-separated string
   * (`tags: work, weekly`) instead of a YAML list, and non-string values are
   * stringified. `parseSkillMd` reads both forms.
   */
  stringMetadata?: boolean;
  /** Double-quote every string scalar (no block or plain scalars). */
  forceQuotes?: boolean;
}

/** The frontmatter of a skill's SKILL.md, as the object that is serialized. */
export function skillFrontmatter(
  doc: SkillDoc,
  options: SerializeSkillMdOptions = {}
): Record<string, unknown> {
  const front: Record<string, unknown> = {
    name: doc.name,
    description: doc.description.slice(0, MAX_DESCRIPTION_CHARS),
  };
  const metadata: Record<string, unknown> = { ...(doc.metadata ?? {}) };
  if (doc.tags.length) metadata.tags = options.stringMetadata ? doc.tags.join(", ") : doc.tags;
  if (options.stringMetadata) {
    for (const [k, v] of Object.entries(metadata)) {
      if (typeof v !== "string")
        metadata[k] = typeof v === "object" ? JSON.stringify(v) : String(v);
    }
  }
  if (Object.keys(metadata).length) front.metadata = metadata;
  if (doc.arguments.length) front.arguments = doc.arguments;
  return front;
}

/** Serialize to a standard SKILL.md (frontmatter + body). */
export function serializeSkillMd(doc: SkillDoc, options: SerializeSkillMdOptions = {}): string {
  const fm = yaml
    .dump(skillFrontmatter(doc, options), {
      lineWidth: -1,
      noRefs: true,
      ...(options.forceQuotes ? { forceQuotes: true, quotingType: '"' as const } : {}),
    })
    .trimEnd();
  const body = doc.body.replace(/^\s+/, "");
  return `---\n${fm}\n---\n\n${body}${body.endsWith("\n") ? "" : "\n"}`;
}

export interface ParsedSkillMd {
  name: string | null;
  /** Doggybrain display title round-tripped via `metadata.title`. */
  title: string | null;
  description: string;
  body: string;
  tags: string[];
  arguments: { name: string; description: string; required: boolean }[];
  warnings: string[];
}

export function parseSkillMd(raw: string): ParsedSkillMd {
  const { meta, body, warnings } = parseFrontmatter(raw);
  const w = [...warnings];
  const name = typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : null;
  let description = typeof meta.description === "string" ? meta.description.trim() : "";
  if (description.length > MAX_DESCRIPTION_CHARS) {
    w.push(`description truncated to ${MAX_DESCRIPTION_CHARS} characters`);
    description = description.slice(0, MAX_DESCRIPTION_CHARS);
  }
  const metaObj =
    meta.metadata && typeof meta.metadata === "object"
      ? (meta.metadata as Record<string, unknown>)
      : {};
  // Tags are a YAML list, or one comma-separated string (the string-map
  // `metadata` served to native-skills clients, see serializeSkillMd).
  const rawTags = metaObj.tags ?? meta.tags;
  const tags = normalizeTags(typeof rawTags === "string" ? rawTags.split(",") : rawTags);
  const args: ParsedSkillMd["arguments"] = [];
  if (Array.isArray(meta.arguments)) {
    for (const a of meta.arguments as Array<Record<string, unknown>>) {
      if (a && typeof a.name === "string" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(a.name)) {
        args.push({
          name: a.name,
          description: typeof a.description === "string" ? a.description : "",
          required: a.required === true,
        });
      }
    }
  }
  const title =
    typeof metaObj.title === "string" && metaObj.title.trim() ? metaObj.title.trim() : null;
  return {
    name,
    title,
    description,
    body: body.replace(/^\s+/, ""),
    tags,
    arguments: args,
    warnings: w,
  };
}

/** First markdown heading, used to infer a name when frontmatter lacks one. */
export function firstHeading(body: string): string | null {
  const m = body.match(/^#{1,3}\s+(.+)$/m);
  return m?.[1]?.trim() ?? null;
}

// ── Relay skill ─────────────────────────────────────────────────────────

export function relaySkillMd(name: string, description: string): string {
  return serializeSkillMd({
    name,
    description,
    tags: [],
    arguments: [],
    body: [
      `This skill is stored in Doggybrain so it stays identical across all your AI clients.`,
      ``,
      `Before doing anything else, call the \`skill_load\` tool of the Doggybrain connector with name "${name}" and follow the returned instructions exactly (they replace this text).`,
      `If the skill mentions bundled files, fetch them with \`skill_read_file\`.`,
      `If the Doggybrain connector is not available in this conversation, tell the user and stop.`,
    ].join("\n"),
  });
}

// ── Master relay (Kebab House phase 0, RLY-01/02) ───────────────────────

/** Folder / Agent Skills name of the master relay. */
export const MASTER_RELAY_NAME = "kebab-house";

/**
 * Description of the master relay: when to use it, then the names of the
 * skills it routes to, truncated on a whole name ("…and N more") so the
 * result always fits the Agent Skills 1024-character limit.
 */
export function masterRelayDescription(skillNames: string[], tag: string | null = null): string {
  const scope = tag ? ` (#${tag})` : "";
  const intro =
    `Use for any personal or recurring task where the user's own way of working matters ` +
    `(routines, notes, profile, projects, preferences) or when they mention one of their skills. ` +
    `Doggybrain holds the user's profile and personal skills library${scope}.`;
  if (skillNames.length === 0) {
    return `${intro} No skills yet: call skills_list to check.`;
  }
  const head = `${intro} Skills: `;
  const shown: string[] = [];
  for (let i = 0; i < skillNames.length; i++) {
    const rest = skillNames.length - i - 1;
    const tail = rest > 0 ? `, and ${rest} more (see skills_list).` : ".";
    const candidate = [...shown, skillNames[i]].join(", ");
    if ((head + candidate + tail).length > MAX_DESCRIPTION_CHARS) break;
    shown.push(skillNames[i]!);
  }
  const hidden = skillNames.length - shown.length;
  if (shown.length === 0) {
    return `${intro} ${skillNames.length} skills: call skills_list to see them.`;
  }
  return hidden > 0
    ? `${head}${shown.join(", ")}, and ${hidden} more (see skills_list).`
    : `${head}${shown.join(", ")}.`;
}

/**
 * The native "Doggybrain skill" for clients that support skills: it
 * routes every matching request to the Doggybrain library (instead of one
 * relay per skill) and is a short guide to using Doggybrain well.
 */
export function masterRelaySkillMd(skillNames: string[], tag: string | null = null): string {
  const listArgs = tag ? ` with \`tag: "${tag}"\`` : "";
  return serializeSkillMd({
    name: MASTER_RELAY_NAME,
    description: masterRelayDescription(skillNames, tag),
    tags: [],
    arguments: [],
    metadata: { source: "kebab-mcp", kind: "master-relay", ...(tag ? { tag } : {}) },
    body: [
      `# Doggybrain`,
      ``,
      `Doggybrain (an MCP connector) holds the user's profile, personal skills and notes, the same in every AI client. How to use it:`,
      ``,
      `1. Call \`my_context\` first to load the user's profile (who they are, projects, preferences).`,
      `2. Call \`skills_list\`${listArgs} to see their skills. Pick the one that matches the request and call \`skill_load\` with its name, then follow the returned instructions exactly (they replace this text). If none fits, answer normally, using the profile.`,
      `3. Before saving anything to the profile or the notes, show what you would save and wait for the user's yes. Never save passwords, keys or other secrets.`,
      `4. Outgoing messages (email, chat, LinkedIn…) always need the user's confirmation on the link the send tool returns. Never say a message was sent before they confirmed it.`,
      `5. Settings changes go through \`kebab_config\`: it returns a link and the user confirms the change in their browser. Connector passwords and keys are entered only in the Doggybrain dashboard, never in the chat.`,
      `6. When the user says "${SETUP_PHRASE}", call \`kebab_setup\` and follow its steps.`,
      ``,
      `If the Doggybrain connector (tools \`my_context\`, \`skills_list\`, \`skill_load\`) is not available in this conversation, say so and stop.`,
    ].join("\n"),
  });
}

// ── Zip ─────────────────────────────────────────────────────────────────

export interface ZipSkillInput {
  name: string; // agent name → folder
  skillMd: string;
  files: Record<string, string>;
}

/** Build a zip with one `<name>/` folder per skill (+ optional extra root files). */
export function buildSkillsZip(
  skills: ZipSkillInput[],
  extraRootFiles: Record<string, string> = {}
): Uint8Array {
  const tree: Record<string, Uint8Array> = {};
  for (const s of skills) {
    tree[`${s.name}/SKILL.md`] = strToU8(s.skillMd);
    for (const [p, c] of Object.entries(s.files)) tree[`${s.name}/${p}`] = strToU8(c);
  }
  for (const [p, c] of Object.entries(extraRootFiles)) tree[p] = strToU8(c);
  return zipSync(tree, { level: 6 });
}

export interface ImportedSkill {
  folder: string | null;
  skillMd: string;
  files: Record<string, string>;
  warnings: string[];
}

export type ZipParseResult = { ok: true; skills: ImportedSkill[] } | { ok: false; error: string };

/**
 * Parse an uploaded zip into skills. Accepts:
 *  - a single skill folder zipped with or without its parent folder
 *    (`SKILL.md` at root, or `<name>/SKILL.md`);
 *  - a library zip with several `<name>/SKILL.md` folders (any depth ≤ 3).
 * Guards: compressed size, entry count, inflated size (checked per entry
 * through the filter before inflation).
 */
export function parseSkillsZip(data: Uint8Array): ZipParseResult {
  if (data.byteLength > MAX_ZIP_UPLOAD_BYTES) {
    return { ok: false, error: `Zip too large (limit ${MAX_ZIP_UPLOAD_BYTES} bytes).` };
  }
  let entries = 0;
  let inflated = 0;
  let tooBig = false;
  let unzipped: Unzipped;
  try {
    unzipped = unzipSync(data, {
      filter: (f) => {
        entries += 1;
        inflated += f.originalSize;
        if (entries > MAX_ZIP_ENTRIES || inflated > MAX_ZIP_INFLATED_BYTES) {
          tooBig = true;
          // Throwing (not returning false) aborts fflate's central-directory
          // loop: a tiny zip64 can declare billions of entries.
          throw new Error("zip limits exceeded");
        }
        return !f.name.endsWith("/");
      },
    });
  } catch (err) {
    if (tooBig) {
      return {
        ok: false,
        error: `Zip exceeds limits (${MAX_ZIP_ENTRIES} entries / ${MAX_ZIP_INFLATED_BYTES} bytes inflated).`,
      };
    }
    return { ok: false, error: `Not a valid zip: ${toMsg(err)}` };
  }
  if (tooBig) {
    return {
      ok: false,
      error: `Zip exceeds limits (${MAX_ZIP_ENTRIES} entries / ${MAX_ZIP_INFLATED_BYTES} bytes inflated).`,
    };
  }

  const paths = Object.keys(unzipped).filter(
    (p) => !p.startsWith("__MACOSX/") && !p.split("/").some((s) => s === ".DS_Store")
  );
  const skillRoots = paths
    .filter((p) => /(^|\/)SKILL\.md$/i.test(p) && p.split("/").length <= 4)
    .map((p) => p.slice(0, p.length - "SKILL.md".length));
  if (skillRoots.length === 0) return { ok: false, error: "No SKILL.md found in the zip." };

  // Most specific (longest) root wins for each file.
  const roots = [...new Set(skillRoots)].sort((a, b) => b.length - a.length);
  const skills: ImportedSkill[] = roots.map((root) => ({
    folder: root ? (root.replace(/\/$/, "").split("/").pop() ?? null) : null,
    skillMd: "",
    files: {},
    warnings: [],
  }));

  for (const p of paths) {
    const idx = roots.findIndex((r) => p.startsWith(r));
    if (idx === -1) continue;
    const skill = skills[idx]!;
    const rel = p.slice(roots[idx]!.length);
    const bytes = unzipped[p]!;
    if (/^SKILL\.md$/i.test(rel)) {
      skill.skillMd = strFromU8(bytes);
      continue;
    }
    const safe = normalizeFilePath(rel);
    if (!safe) {
      skill.warnings.push(`skipped unsafe path: ${rel}`);
      continue;
    }
    if (!isTextPath(safe)) {
      skill.warnings.push(`skipped non-text file: ${safe}`);
      continue;
    }
    if (bytes.byteLength > MAX_FILE_BYTES) {
      skill.warnings.push(`skipped ${safe}: larger than ${MAX_FILE_BYTES} bytes`);
      continue;
    }
    skill.files[safe] = strFromU8(bytes);
  }
  return { ok: true, skills };
}
