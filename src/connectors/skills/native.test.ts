/**
 * Lot D — the native skills channel (MCP skills extension), unit level:
 * naming rules, entries built on the bytes served, the SKILL.md variant of
 * the 2026-07-28 generation, directory reads. The wire behaviour is covered
 * by tests/api/transport-skills-extension.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import yaml from "js-yaml";
import { resetKVStoreCache } from "@/core/kv-store";
import { runWithSkillScope } from "@/core/token-scope";
import { runWithProtocolGeneration } from "@/core/protocol-generation";
import { createSkill, setSkillFiles, _resetSkillsCacheForTests } from "./store";
import {
  isAgentSkillName,
  nativeSkillIssue,
  parseSkillMd,
  serializeSkillMd,
  toAgentName,
} from "./lib/bundle";
import { skillMdFor, skillResourceProvider } from "./lib/library";
import {
  getNativeSkill,
  listNativeSkills,
  readSkillDirectory,
  skillResources,
  skillUri,
} from "./lib/native";

let tmpDir = "";
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-skills-native-"));
  for (const k of [
    "MYMCP_KV_PATH",
    "MYMCP_SKILLS_PATH",
    "KEBAB_SKILLS_PATH",
    "KEBAB_USAGE_COUNTERS",
  ])
    saved[k] = process.env[k];
  delete process.env.MYMCP_SKILLS_PATH;
  delete process.env.KEBAB_SKILLS_PATH;
  process.env.MYMCP_KV_PATH = path.join(tmpDir, "kv.json");
  // A SKILL.md read counts as a load, written to the KV after the response
  // (SKX-07, covered by the transport test): keep it out of these tests,
  // whose temporary KV is deleted as soon as a test ends.
  process.env.KEBAB_USAGE_COUNTERS = "off";
  resetKVStoreCache();
  _resetSkillsCacheForTests();
});

afterEach(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetKVStoreCache();
  _resetSkillsCacheForTests();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const modern = <T>(fn: () => Promise<T>) => runWithProtocolGeneration("2026", fn);

function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(Buffer.from(text, "utf-8")).digest("hex")}`;
}

function frontmatterOf(skillMd: string): Record<string, unknown> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(skillMd);
  return yaml.load(m![1]!, { schema: yaml.CORE_SCHEMA }) as Record<string, unknown>;
}

describe("SKX-04 — Agent Skills naming rules", () => {
  it.each([
    ["meeting-prep", true],
    ["a", true],
    ["skill2", true],
    ["a-b-c", true],
    ["", false],
    ["-draft", false],
    ["draft-", false],
    ["a--b", false],
    ["Meeting", false],
    ["with_underscore", false],
    ["x".repeat(64), true],
    ["x".repeat(65), false],
  ])("SKX-04 — isAgentSkillName(%j) → %s", (name, ok) => {
    expect(isAgentSkillName(name)).toBe(ok);
  });

  it("SKX-04 — nativeSkillIssue explains why a skill id cannot be served natively", () => {
    expect(nativeSkillIssue({ id: "meeting_prep" })).toBeNull();
    expect(nativeSkillIssue({ id: "a__b" })).toMatch(/"a--b" is not a valid Agent Skills name/);
    expect(nativeSkillIssue({ id: "_draft" })).toMatch(/not a valid Agent Skills name/);
    expect(nativeSkillIssue({ id: "x".repeat(70) })).toMatch(/longer than 64 characters/);
  });
});

describe("SKX-02 — the SKILL.md served natively", () => {
  it("SKX-02 — writes metadata as a map of strings; the 2025 form is unchanged", () => {
    const doc = {
      name: "weekly-review",
      description: "Review the week",
      body: "Body.",
      tags: ["work", "weekly"],
      arguments: [],
      metadata: { source: "kebab-mcp", kebab_id: "weekly_review", title: "Weekly review" },
    };
    const legacy = serializeSkillMd(doc);
    expect(frontmatterOf(legacy).metadata).toMatchObject({ tags: ["work", "weekly"] });
    const strict = serializeSkillMd(doc, { stringMetadata: true });
    expect(frontmatterOf(strict).metadata).toEqual({
      source: "kebab-mcp",
      kebab_id: "weekly_review",
      title: "Weekly review",
      tags: "work, weekly",
    });
    // Both forms import back to the same skill.
    expect(parseSkillMd(strict)).toEqual(parseSkillMd(legacy));
    expect(parseSkillMd(strict).tags).toEqual(["work", "weekly"]);
    // Without tags the two forms are the same bytes.
    expect(serializeSkillMd({ ...doc, tags: [] }, { stringMetadata: true })).toBe(
      serializeSkillMd({ ...doc, tags: [] })
    );
  });

  it("SKX-02 — hostile names and descriptions still produce a served, verifiable entry", async () => {
    const descriptions = [
      "Colon: inside, and a # hash, 'quotes' and \"double quotes\"",
      "  leading spaces\nand a second line\n\nand a blank one",
      "yes",
      "123",
      "null",
      "- looks like a list item",
      "> looks like a block scalar",
      "emoji 🚀 and accents éàü — dash",
      "{ looks: like, a: map }",
      "trailing spaces   \nthen text",
      // The SDK reader and a full YAML parser disagree on the default
      // (block scalar) form of this one: it is served double-quoted.
      "ends with blank lines\n\n\n",
      "x".repeat(1024), // the longest description a skill can have
    ];
    for (const [i, description] of descriptions.entries()) {
      await createSkill({
        id: `hostile_${i}`,
        name: `Hostile "name": #${i} — é`,
        description,
        content: "Body.",
        source: { type: "inline" },
        tags: ["Tag One", "tag-two"],
        arguments: [{ name: "who", description: "Who: exactly?", required: false }],
      });
    }
    const entries = await listNativeSkills();
    expect(entries).toHaveLength(descriptions.length);
    for (const [i, description] of descriptions.entries()) {
      const entry = entries.find((e) => e.uri === `skill://hostile-${i}/SKILL.md`)!;
      expect(entry, `hostile-${i}`).toBeDefined();
      const served = await modern(() => skillResources.read(entry.uri));
      // The frontmatter published is the frontmatter served…
      expect(entry.frontmatter).toEqual(frontmatterOf(served.text!));
      // …it says what the skill says…
      expect(entry.frontmatter.name).toBe(`hostile-${i}`);
      expect(entry.frontmatter.description).toBe(description.slice(0, 1024));
      expect(entry.frontmatter.metadata).toMatchObject({
        title: `Hostile "name": #${i} — é`,
        tags: "tag-one, tag-two",
      });
      // …and the digest is the digest of those bytes.
      expect(entry.resources).toEqual([
        { uri: entry.uri, digest: sha256(served.text!), size: Buffer.byteLength(served.text!) },
      ]);
    }
  });

  it("SKX-02 — the 2025 generation keeps its SKILL.md, resource names and URIs", async () => {
    const skill = await createSkill({
      name: "Meeting prep",
      description: "Prepare a meeting",
      content: "Body.",
      source: { type: "inline" },
      tags: ["work"],
    });
    await setSkillFiles(skill.id, { "notes/my file.md": "x" });

    // No ambient generation (or "2025"): the provider of before Lot D.
    const legacyList = await skillResources.list();
    expect(legacyList).toEqual(await skillResourceProvider.list());
    expect(legacyList.map((r) => [r.uri, r.name])).toEqual([
      ["skill://meeting-prep/SKILL.md", "meeting-prep/SKILL.md"],
      ["skill://meeting-prep/notes/my file.md", "meeting-prep/notes/my file.md"],
    ]);
    const legacyMd = await skillResources.read("skill://meeting-prep/SKILL.md");
    expect(legacyMd.text).toBe(skillMdFor(skill));
    expect(frontmatterOf(legacyMd.text!).metadata).toMatchObject({ tags: ["work"] });

    // 2026-07-28: frontmatter name, percent-encoded URIs, string metadata.
    const modernList = await modern(() => skillResources.list());
    expect(modernList.map((r) => [r.uri, r.name])).toEqual([
      ["skill://meeting-prep/SKILL.md", "meeting-prep"],
      ["skill://meeting-prep/notes/my%20file.md", "meeting-prep/notes/my file.md"],
    ]);
    const modernMd = await modern(() => skillResources.read("skill://meeting-prep/SKILL.md"));
    expect(frontmatterOf(modernMd.text!).metadata).toMatchObject({ tags: "work" });
    const file = await modern(() => skillResources.read("skill://meeting-prep/notes/my%20file.md"));
    expect(file.text).toBe("x");
  });
});

describe("SKX-02 / SKX-03 — entries, scope and lookups", () => {
  beforeEach(async () => {
    const work = await createSkill({
      name: "Meeting prep",
      description: "Prepare a meeting",
      content: "Body.",
      source: { type: "inline" },
      tags: ["work"],
    });
    await setSkillFiles(work.id, {
      "references/checklist.md": "- agenda\n",
      "templates/note.md": "# Note\n",
      "templates/regional/fr.md": "# Note (FR)\n",
    });
    await createSkill({
      name: "Weekly review",
      description: "Review the week",
      content: "Body.",
      source: { type: "inline" },
      tags: ["perso"],
    });
    await createSkill({
      id: "bad__name",
      name: "Bad name",
      description: "Invalid Agent Skills name",
      content: "Body.",
      source: { type: "inline" },
    });
  });

  it("SKX-02 — entry URIs are the ones skillUri builds, sorted, SKILL.md included once", async () => {
    const entry = (await getNativeSkill("skill://meeting-prep/SKILL.md"))!;
    expect(entry.resources).not.toBe("dynamic");
    expect((entry.resources as { uri: string }[]).map((r) => r.uri)).toEqual([
      skillUri("meeting-prep", "SKILL.md"),
      skillUri("meeting-prep", "references/checklist.md"),
      skillUri("meeting-prep", "templates/note.md"),
      skillUri("meeting-prep", "templates/regional/fr.md"),
    ]);
    expect(skillUri("a", "notes/my file.md")).toBe("skill://a/notes/my%20file.md");
  });

  it("SKX-02 — the token's tag scope filters the list", async () => {
    const names = async () => (await listNativeSkills()).map((e) => e.frontmatter.name);
    expect(await names()).toEqual(["meeting-prep", "weekly-review"]);
    expect(await runWithSkillScope(["work"], names)).toEqual(["meeting-prep"]);
    expect(await runWithSkillScope(["perso"], names)).toEqual(["weekly-review"]);
    expect(await runWithSkillScope([], names)).toEqual([]);
  });

  it("SKX-03 — getNativeSkill answers null for unknown, out-of-scope, aliased and non-SKILL.md URIs", async () => {
    expect(await getNativeSkill("skill://meeting-prep/SKILL.md")).not.toBeNull();
    for (const uri of [
      "skill://no-such/SKILL.md",
      "skill://bad--name/SKILL.md", // SKX-04: invalid name, tools only
      "skill://meeting_prep/SKILL.md", // the Doggybrain id is not the skill's name
      "skill://meeting-prep/references/checklist.md",
      "skill://meeting-prep",
      "vault://meeting-prep/SKILL.md",
    ]) {
      expect(await getNativeSkill(uri), uri).toBeNull();
    }
    await runWithSkillScope(["perso"], async () => {
      expect(await getNativeSkill("skill://meeting-prep/SKILL.md")).toBeNull();
    });
  });

  it("SKX-04 — the invalid-name skill keeps its 2025 resources and is absent from the 2026 ones", async () => {
    expect(toAgentName("bad__name")).toBe("bad--name");
    const legacy = (await skillResources.list()).map((r) => r.uri);
    expect(legacy).toContain("skill://bad--name/SKILL.md");
    await expect(skillResources.read("skill://bad--name/SKILL.md")).resolves.toMatchObject({
      mimeType: "text/markdown",
    });
    const native = (await modern(() => skillResources.list())).map((r) => r.uri);
    expect(native).not.toContain("skill://bad--name/SKILL.md");
    await expect(
      modern(() => skillResources.read("skill://bad--name/SKILL.md"))
    ).rejects.toMatchObject({ code: -32602 });
  });

  it("SKX-03 — a skill file that is not served is a -32602 in both generations", async () => {
    for (const uri of [
      "skill://no-such/SKILL.md",
      "skill://meeting-prep/nope.md",
      "skill://meeting-prep/%E0%A4%A", // malformed percent-encoding
      "skill://meeting-prep/../weekly-review/SKILL.md",
      "skill://meeting-prep",
    ]) {
      await expect(skillResources.read(uri), `2025 ${uri}`).rejects.toMatchObject({ code: -32602 });
      await expect(
        modern(() => skillResources.read(uri)),
        `2026 ${uri}`
      ).rejects.toMatchObject({ code: -32602 });
    }
  });

  it("SKX-02 — readSkillDirectory lists direct children only", async () => {
    const root = (await readSkillDirectory("skill://meeting-prep"))!;
    expect(root.map((r) => [r.name, r.mimeType])).toEqual([
      ["meeting-prep", "text/markdown"],
      ["references", "inode/directory"],
      ["templates", "inode/directory"],
    ]);
    const templates = (await readSkillDirectory("skill://meeting-prep/templates"))!;
    expect(templates.map((r) => [r.uri, r.mimeType])).toEqual([
      ["skill://meeting-prep/templates/note.md", "text/markdown"],
      ["skill://meeting-prep/templates/regional", "inode/directory"],
    ]);
    // A skill without bundled files is a directory holding its SKILL.md.
    expect((await readSkillDirectory("skill://weekly-review"))!.map((r) => r.uri)).toEqual([
      "skill://weekly-review/SKILL.md",
    ]);
    for (const uri of [
      "skill://meeting-prep/SKILL.md",
      "skill://meeting-prep/templates/note.md",
      "skill://meeting-prep/templ",
      "skill://meeting-prep/",
      "skill://bad--name",
      "skill://no-such",
    ]) {
      expect(await readSkillDirectory(uri), uri).toBeNull();
    }
  });
});
