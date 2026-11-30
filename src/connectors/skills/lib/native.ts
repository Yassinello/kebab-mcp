/**
 * Lot D (SKX-01..04) — skills served natively, through the MCP skills
 * extension `io.modelcontextprotocol/skills`.
 *
 * Normative text: the ext-skills beta specification
 * (modelcontextprotocol/ext-skills, `specification/beta/skills.mdx`).
 *
 * What a client of the 2026-07-28 generation gets:
 *  - `skills/list` and `skills/get`: one entry per skill — the URI of its
 *    `SKILL.md`, its frontmatter verbatim, and every file with the SHA-256
 *    digest and size of the bytes `resources/read` serves;
 *  - `resources/directory/read`: the direct children of a skill directory;
 *  - `skill://` resources in the shape the extension specifies.
 *
 * A 2025 client gets none of this: the extension is not declared for it and
 * its `skill://` resources are the unchanged ones of `./library.ts`.
 *
 * Every entry point applies the caller token's tag scope, so an
 * out-of-scope skill is indistinguishable from a missing one.
 */

import { z } from "zod";
import {
  SKILLS_EXTENSION_ID,
  SkillCatalogError,
  skillEntry,
  type Skill as SkillEntry,
} from "@modelcontextprotocol/server/ext/skills";
import {
  ResourceNotFoundError,
  type ResourceContent,
  type ResourceProvider,
  type ResourceSpec,
} from "@/core/resources";
import { getProtocolGeneration } from "@/core/protocol-generation";
import { recordSkillLoad } from "@/core/usage";
import { toMsg } from "@/core/error-utils";
import { getSkillFiles, listSkills, type Skill } from "../store";
import { maybeRefreshRemote } from "./remote-fetcher";
import { nativeSkillIssue, serializeSkillMd, skillFrontmatter, toAgentName } from "./bundle";
import {
  mimeFor,
  readSkillResource,
  skillDocFor,
  skillResourceProvider,
  visibleSkills,
  type SkillResourceRead,
} from "./library";

/** `ttlMs` / `cacheScope` of skills results: per-token lists, one minute. */
const CACHE_HINT = { ttlMs: 60_000, cacheScope: "private" } as const;

const DIRECTORY_MIME_TYPE = "inode/directory";
const SKILL_MD = "SKILL.md";

// ── Which skills are served natively ────────────────────────────────────

/** `skill://<name>/<path>`, each path segment percent-encoded. */
export function skillUri(name: string, path: string): string {
  return `skill://${name}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * The skills this token sees that the extension can serve (SKX-04: a skill
 * whose name breaks the Agent Skills naming rules is left to the tools).
 */
async function servedSkills(): Promise<Skill[]> {
  return visibleSkills(await listSkills())
    .filter((s) => nativeSkillIssue(s) === null)
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function findServedSkill(name: string): Promise<Skill | null> {
  return (await servedSkills()).find((s) => toAgentName(s.id) === name) ?? null;
}

// ── SKILL.md as served, and entries ─────────────────────────────────────

interface ServedSkillMd {
  /** The exact text `resources/read` returns for the skill's SKILL.md. */
  text: string;
  /** Entry of the SKILL.md alone: its URI, frontmatter and digest. */
  head: SkillEntry;
}

/**
 * The SKILL.md served to the 2026-07-28 generation. Same content as the
 * legacy one, with `metadata` as the Agent Skills specification defines it
 * (a map of strings to strings — tags are one comma-separated string).
 *
 * The frontmatter is checked with the SDK's own reader, the one hosts
 * verify with. When it does not read the default YAML back as written
 * (rare block-scalar forms), the same frontmatter is written with every
 * string double-quoted. `null` when neither form is a valid skill that
 * reads back as written: the skill is then not served.
 */
async function servedSkillMd(skill: Skill): Promise<ServedSkillMd | null> {
  if (nativeSkillIssue(skill) !== null) return null;
  const doc = skillDocFor(skill);
  const intended = canonicalJson(skillFrontmatter(doc, { stringMetadata: true }));
  for (const forceQuotes of [false, true]) {
    const text = serializeSkillMd(doc, { stringMetadata: true, forceQuotes });
    try {
      const head = await skillEntry(doc.name, { [SKILL_MD]: text });
      // Served only when the reader gets back exactly what was written.
      if (canonicalJson(head.frontmatter) === intended) return { text, head };
    } catch (err) {
      if (!SkillCatalogError.isInstance(err)) throw err;
    }
  }
  return null;
}

/** JSON with object keys sorted, to compare two frontmatter objects. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  );
}

/**
 * SKX-02 — the entry of one skill: digests and sizes are computed on the
 * bytes `resources/read` serves. A remote skill is refreshed at read time,
 * so no stable digest can be published for it: `resources: "dynamic"`.
 */
async function entryFor(skill: Skill): Promise<SkillEntry | null> {
  const md = await servedSkillMd(skill);
  if (!md) return null;
  if (skill.source.type === "remote") return { ...md.head, resources: "dynamic" };
  if ((skill.files ?? []).length === 0) return md.head;
  try {
    const files = await getSkillFiles(skill.id);
    return await skillEntry(toAgentName(skill.id), { ...files, [SKILL_MD]: md.text });
  } catch (err) {
    if (!SkillCatalogError.isInstance(err)) throw err;
    return null;
  }
}

/** `skills/list` — every skill served to this token (one page). */
export async function listNativeSkills(): Promise<SkillEntry[]> {
  const entries = await Promise.all((await servedSkills()).map((s) => entryFor(s)));
  return entries.filter((e): e is SkillEntry => e !== null);
}

/** `skills/get` — the entry whose SKILL.md is at `uri`, or `null`. */
export async function getNativeSkill(uri: string): Promise<SkillEntry | null> {
  const m = /^skill:\/\/([^/]+)\/SKILL\.md$/.exec(uri);
  if (!m) return null;
  const skill = await findServedSkill(m[1]!);
  return skill ? entryFor(skill) : null;
}

// ── skill:// resources of the 2026-07-28 generation ─────────────────────

/** `skill://<name>[/<path>]` → name and decoded path, or `null`. */
function parseSkillUri(uri: string): { name: string; path: string } | null {
  const m = /^skill:\/\/([^/]+)(?:\/(.+))?$/.exec(uri);
  if (!m) return null;
  const segments: string[] = [];
  for (const raw of m[2] === undefined ? [] : m[2].split("/")) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (!segment || segment === "." || segment === ".." || segment.includes("/")) return null;
    segments.push(segment);
  }
  return { name: m[1]!, path: segments.join("/") };
}

function skillMdResource(md: ServedSkillMd): ResourceSpec {
  // SKX-04: `name` and `description` come from the frontmatter.
  return {
    uri: md.head.uri,
    name: md.head.frontmatter.name,
    description: md.head.frontmatter.description,
    mimeType: "text/markdown",
  };
}

async function listNativeResources(): Promise<ResourceSpec[]> {
  const out: ResourceSpec[] = [];
  for (const s of await servedSkills()) {
    const md = await servedSkillMd(s);
    if (!md) continue;
    const name = toAgentName(s.id);
    out.push(skillMdResource(md));
    for (const f of s.files ?? []) {
      out.push({
        uri: skillUri(name, f.path),
        name: `${name}/${f.path}`,
        mimeType: mimeFor(f.path),
      });
    }
  }
  return out;
}

async function readNativeResource(uri: string): Promise<SkillResourceRead> {
  const parsed = parseSkillUri(uri);
  const skill = parsed?.path ? await findServedSkill(parsed.name) : null;
  if (!parsed || !skill) throw new ResourceNotFoundError(uri);
  if (parsed.path === SKILL_MD) {
    const md = await servedSkillMd(await maybeRefreshRemote(skill));
    if (!md) throw new ResourceNotFoundError(uri);
    return {
      content: { uri, mimeType: "text/markdown", text: md.text },
      loaded: toAgentName(skill.id),
    };
  }
  const text = (await getSkillFiles(skill.id))[parsed.path];
  if (text === undefined || !(await servedSkillMd(skill))) throw new ResourceNotFoundError(uri);
  return { content: { uri, mimeType: mimeFor(parsed.path), text }, loaded: null };
}

/**
 * The `skill://` resource provider of the skills connector. A 2025 request
 * gets the provider it always had; a 2026-07-28 request gets the resources
 * the extension describes (same URIs, spec-conformant metadata and bytes).
 */
export const skillResources: ResourceProvider = {
  scheme: "skill",
  list: () =>
    getProtocolGeneration() === "2026" ? listNativeResources() : skillResourceProvider.list(),
  async read(uri: string): Promise<ResourceContent> {
    const { content, loaded } = await (getProtocolGeneration() === "2026"
      ? readNativeResource(uri)
      : readSkillResource(uri));
    // SKX-07: reading a SKILL.md is how a client loads a skill natively;
    // it counts like a skill_load call.
    if (loaded) recordSkillLoad(loaded);
    return content;
  },
};

// ── resources/directory/read ────────────────────────────────────────────

/**
 * The direct children of a skill directory (`skill://<name>` or a
 * subdirectory, no trailing slash), or `null` when `uri` is not a
 * directory this token is served.
 */
export async function readSkillDirectory(uri: string): Promise<ResourceSpec[] | null> {
  const parsed = parseSkillUri(uri);
  const skill = parsed ? await findServedSkill(parsed.name) : null;
  if (!parsed || !skill) return null;
  const md = await servedSkillMd(skill);
  if (!md) return null;
  const name = toAgentName(skill.id);
  const paths = (skill.files ?? []).length ? Object.keys(await getSkillFiles(skill.id)) : [];
  const prefix = parsed.path ? `${parsed.path}/` : "";
  const files: ResourceSpec[] = [];
  const directories = new Map<string, ResourceSpec>();
  if (!prefix) files.push(skillMdResource(md));
  for (const path of paths) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash === -1) {
      files.push({ uri: skillUri(name, path), name: rest, mimeType: mimeFor(path) });
    } else {
      const child = rest.slice(0, slash);
      directories.set(child, {
        uri: skillUri(name, `${prefix}${child}`),
        name: child,
        mimeType: DIRECTORY_MIME_TYPE,
      });
    }
  }
  // A subdirectory exists only through the files below it.
  if (prefix && files.length === 0 && directories.size === 0) return null;
  return [...directories.values(), ...files].sort((a, b) => (a.uri < b.uri ? -1 : 1));
}

// ── Protocol wiring ─────────────────────────────────────────────────────

const listParams = z.looseObject({ cursor: z.string().optional() });
const getParams = z.looseObject({ uri: z.string() });
const directoryParams = z.looseObject({ uri: z.string(), cursor: z.string().optional() });

/** Every listing here is one page: a cursor can only be a stale or made-up one. */
function assertNoCursor(cursor: string | undefined): void {
  if (cursor === undefined) return;
  throw Object.assign(new Error("Invalid cursor"), { code: -32602 });
}

/** The part of the SDK's low-level `Server` used here (custom-method form). */
interface SkillsRpcServer {
  setRequestHandler<P extends z.ZodType>(
    method: string,
    schemas: { params: P },
    handler: (params: z.infer<P>) => Promise<Record<string, unknown>>
  ): void;
  registerCapabilities(capabilities: Record<string, unknown>): void;
}

/**
 * SKX-01 — the `ConnectorManifest.registerExtensions` hook of the skills
 * connector. The transport calls it only for a 2026-07-28 request.
 */
export function registerSkillsExtension(serverUnknown: unknown): void {
  const rpc = (serverUnknown as { server?: SkillsRpcServer }).server;
  if (!rpc || typeof rpc.setRequestHandler !== "function") return;
  try {
    rpc.setRequestHandler("skills/list", { params: listParams }, async (params) => {
      assertNoCursor(params.cursor);
      return { skills: await listNativeSkills(), ...CACHE_HINT };
    });
    rpc.setRequestHandler("skills/get", { params: getParams }, async (params) => {
      // SKX-03: unknown and out-of-scope URIs get the same -32602.
      const skill = await getNativeSkill(params.uri);
      if (!skill) {
        throw new ResourceNotFoundError(params.uri, `No skill is served at ${params.uri}`);
      }
      return { skill, ...CACHE_HINT };
    });
    rpc.setRequestHandler(
      "resources/directory/read",
      { params: directoryParams },
      async (params) => {
        assertNoCursor(params.cursor);
        const resources = await readSkillDirectory(params.uri);
        if (!resources) {
          throw new ResourceNotFoundError(params.uri, `${params.uri} is not a directory resource`);
        }
        return { resources, ...CACHE_HINT };
      }
    );
    // The extension builds on the Resources primitive: a server declaring
    // it must declare `resources` too.
    rpc.registerCapabilities({
      resources: {},
      extensions: { [SKILLS_EXTENSION_ID]: { directoryRead: true } },
    });
  } catch (err) {
    console.info(`[Doggybrain] skills extension not registered: ${toMsg(err)}`);
  }
}
