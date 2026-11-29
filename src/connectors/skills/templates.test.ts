/**
 * Kebab House phase 0 — ritual templates (RIT-01..04) and the master
 * relay (RLY-01/02). Spec: docs/specs/kebab-house-phase-0.md §4-5.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { strFromU8, unzipSync } from "fflate";
import { resetKVStoreCache } from "@/core/kv-store";
import { runWithSkillScope } from "@/core/token-scope";
import {
  createSkill,
  getSkill,
  getSkillCurrentVersion,
  listSkills,
  updateSkill,
  _resetSkillsCacheForTests,
} from "./store";
import {
  MASTER_RELAY_NAME,
  MAX_DESCRIPTION_CHARS,
  masterRelayDescription,
  masterRelaySkillMd,
  parseSkillMd,
} from "./lib/bundle";
import { planImport } from "./lib/importer";
import { exportMasterRelayZip } from "./lib/exporter";
import { skillsListPayload, skillLoadText } from "./lib/library";
import {
  RITUALS_TAG,
  installSkillTemplate,
  listSkillTemplates,
  templateCatalog,
} from "./lib/templates";
import { SKILL_TEMPLATE_SOURCES } from "./lib/templates.generated";
import { SETUP_PHRASE } from "@/core/client-links";

const TEMPLATES_DIR = path.resolve(__dirname, "../../../content/skill-templates");
const EXPECTED = [
  "remember",
  "morning-brief",
  "meeting-prep",
  "weekly-review",
  "read-later",
  "handoff",
  "chief-of-staff-brief",
  "chief-of-staff-review",
];

/** Tools a template may reference (spec RIT-01) — anything else must be optional. */
const GENERIC_TOOLS = new Set([
  "my_context",
  "my_context_update",
  "vault_write",
  "vault_append",
  "vault_search",
  "vault_recent",
  "vault_read",
  "save_article",
  "skills_list",
  "skill_load",
  "kebab_weekly_recap",
  // MEM-06 (lot C): the memory connector is core, always loaded.
  "memory_remember",
  "memory_recall",
  // COS-04 (lot E): the unattended rituals also read notes due to resurface
  // and the proposal queue (core), and may propose a skill.
  "vault_due",
  "brain_proposals",
  "skill_propose",
]);

let tmpDir = "";
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-templates-"));
  for (const k of ["MYMCP_KV_PATH", "MYMCP_SKILLS_PATH", "KEBAB_SKILLS_PATH"])
    saved[k] = process.env[k];
  delete process.env.MYMCP_SKILLS_PATH;
  delete process.env.KEBAB_SKILLS_PATH;
  process.env.MYMCP_KV_PATH = path.join(tmpDir, "kv.json");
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

describe("template loader (RIT-01/02)", () => {
  it("finds the 8 ritual templates, in display order", () => {
    expect(listSkillTemplates().map((t) => t.name)).toEqual(EXPECTED);
  });

  it("the bundled module matches content/skill-templates (run `npm run gen:skill-templates`)", () => {
    const folders = readdirSync(TEMPLATES_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    expect(SKILL_TEMPLATE_SOURCES.map((s) => s.folder)).toEqual(folders);
    for (const src of SKILL_TEMPLATE_SOURCES) {
      const onDisk = readFileSync(path.join(TEMPLATES_DIR, src.folder, "SKILL.md"), "utf-8");
      expect(src.skillMd, `${src.folder}/SKILL.md is stale in templates.generated.ts`).toBe(onDisk);
    }
  });

  it.each(EXPECTED)("%s has valid Agent Skills frontmatter", (name) => {
    const t = listSkillTemplates().find((x) => x.name === name)!;
    const parsed = parseSkillMd(t.skillMd);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.name).toBe(name);
    expect(parsed.description.length).toBeGreaterThan(80);
    // Agent Skills limit: 1024 characters (the store accepts the same).
    expect(parsed.description.length).toBeLessThanOrEqual(1024);
    expect(parsed.description).toMatch(/^Use /);
    expect(parsed.tags).toEqual([RITUALS_TAG]);
    expect(parsed.arguments).toEqual([]);
    expect(t.icon).not.toBe("");
    // Humans see a benefit sentence and a phrase to say, not the model-facing description.
    expect(t.summary).not.toBe(t.description);
    expect(t.summary.length).toBeGreaterThan(20);
    expect(t.summary.length).toBeLessThanOrEqual(140);
    expect(t.summary).not.toMatch(/^Use when/);
    expect(t.example.length).toBeGreaterThan(3);
    expect(t.example).not.toBe(t.name);
  });

  it.each(EXPECTED)("%s parses through the importer without warnings", async (name) => {
    const t = listSkillTemplates().find((x) => x.name === name)!;
    const plan = await planImport({ skillMd: t.skillMd });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]!.warnings).toEqual([]);
    expect(plan.items[0]!.name).toBe(name);
    expect(plan.items[0]!.action).toBe("create");
  });

  it.each(EXPECTED)("%s only relies on generic tools and degrades gracefully", (name) => {
    const t = listSkillTemplates().find((x) => x.name === name)!;
    const toolRefs = [...t.body.matchAll(/`([a-z][a-z0-9_]*_[a-z0-9_]+|[a-z]+_[a-z]+)`/g)]
      .map((m) => m[1]!)
      .filter((ref) => /^(my_|vault_|save_|skill|kebab_|memory_)/.test(ref));
    expect(toolRefs.length).toBeGreaterThan(0);
    for (const ref of toolRefs) expect(GENERIC_TOOLS.has(ref), ref).toBe(true);
    expect(t.body).toMatch(/my_context/);
    // Every template says what to do when a tool is missing.
    expect(t.body).toMatch(/not available|is missing|tool is not|Without vault tools/i);
    // No personal data in public templates.
    expect(t.body).not.toMatch(/cadens|yassine|@[a-z0-9-]+\.[a-z]{2,}/i);
  });

  it("MEM-06 — remember sends lasting facts to memory_remember, the profile only on request", () => {
    const t = listSkillTemplates().find((x) => x.name === "remember")!;
    expect(t.description).toMatch(/memory_remember/);
    expect(t.body).toMatch(
      /\*\*Fact\*\*: a lasting fact[^\n]*`memory_recall`[^\n]*`memory_remember`/
    );
    expect(t.body).toMatch(/`replaces`/);
    // The profile is no longer where lasting facts go by default.
    expect(t.body).toMatch(/\*\*Profile\*\*: only when the user asks/);
    expect(t.body.indexOf("**Fact**")).toBeLessThan(t.body.indexOf("**Profile**"));
  });

  it("MEM-06 — docs/rituals documents the agent working-memory convention", () => {
    const doc = readFileSync(path.resolve(__dirname, "../../../docs/rituals/README.md"), "utf-8");
    expect(doc).toMatch(/## Agent working memory/);
    for (const note of [
      "Agents/<name>/state.md",
      "Agents/<name>/journal/YYYY-MM-DD.md",
      "Agents/<name>/inbox.md",
    ]) {
      expect(doc).toContain(`\`${note}\``);
    }
    expect(doc).toMatch(/goes to `memory_remember`/);
  });

  it("COS-04 — chief-of-staff-brief reads agenda, mail, vault_due, state and pending proposals, and writes nothing durable", () => {
    const t = listSkillTemplates().find((x) => x.name === "chief-of-staff-brief")!;
    for (const ref of ["`my_context`", "`vault_due`", "`brain_proposals`", "`vault_read`"]) {
      expect(t.body).toContain(ref);
    }
    expect(t.body).toMatch(/state\.md/);
    expect(t.body).toMatch(/inbox\.md/);
    expect(t.body).toMatch(/calendar tool/);
    expect(t.body).toMatch(/mail tool/);
    expect(t.body).toMatch(/Kebab House → Approvals/);
    expect(t.body).toMatch(/writes nothing durable/);
    // No tool that writes, proposes or sends.
    for (const w of [
      "vault_write",
      "vault_append",
      "memory_remember",
      "my_context_update",
      "skill_propose",
      "gmail_send",
    ]) {
      expect(t.body, w).not.toContain(`\`${w}\``);
    }
    // Short, phone-friendly output: no table in the template.
    expect(t.body).not.toMatch(/^\|/m);
    expect(t.body).toMatch(/Never put a link/);
  });

  it("COS-04 — chief-of-staff-review reads the week's journal and only produces proposals and a summary", () => {
    const t = listSkillTemplates().find((x) => x.name === "chief-of-staff-review")!;
    expect(t.body).toMatch(/journal\/YYYY-MM-DD\.md/);
    expect(t.body).toMatch(/last seven days/);
    for (const ref of ["`memory_remember`", "`my_context_update`", "`brain_proposals`"]) {
      expect(t.body).toContain(ref);
    }
    expect(t.body).toMatch(/Kebab House → Proposals/);
    expect(t.body).toMatch(/only PROPOSES/);
    expect(t.body).toMatch(/## 3\. Summary/);
    // Its only direct write is the summary in its own journal (working memory).
    expect(t.body).not.toContain("`vault_write`");
    expect([...t.body.matchAll(/`vault_append`/g)]).toHaveLength(1);
    expect(t.body).toMatch(/`vault_append` \(your working memory/);
    expect(t.body).not.toMatch(/`(gmail_send|memory_forget|vault_delete)`/);
  });

  it("weekly-review prefers kebab_weekly_recap and falls back to vault_recent", () => {
    const t = listSkillTemplates().find((x) => x.name === "weekly-review")!;
    expect(t.body).toMatch(/kebab_weekly_recap[^\n]*available[^\n]*Otherwise[^\n]*vault_recent/);
  });
});

describe("template install (RIT-02/03/04)", () => {
  it("installs through the import path: rituals tag, inline source, versioned", async () => {
    const res = await installSkillTemplate("morning-brief");
    expect(res).toMatchObject({ ok: true, id: "morning_brief", action: "created" });
    const skill = await getSkill("morning_brief");
    expect(skill).not.toBeNull();
    expect(skill!.tags).toEqual([RITUALS_TAG]);
    expect(skill!.source.type).toBe("inline");
    expect(skill!.exposeAsTool).toBe(false);
    expect(skill!.name).toBe("Morning brief");
    expect(skill!.content).toMatch(/^# Morning brief/);
    expect(await getSkillCurrentVersion("morning_brief")).toBe(1);
  });

  it("is idempotent: installing twice keeps one skill and does not add a version", async () => {
    await installSkillTemplate("remember");
    const again = await installSkillTemplate("remember");
    expect(again).toMatchObject({ ok: true, id: "remember", action: "unchanged" });
    const all = await listSkills();
    expect(all.filter((s) => s.id.startsWith("remember"))).toHaveLength(1);
    expect(await getSkillCurrentVersion("remember")).toBe(1);
  });

  it("accepts the Kebab id as well as the Agent Skills name", async () => {
    expect(await installSkillTemplate("read_later")).toMatchObject({ ok: true, id: "read_later" });
  });

  it("updates a modified copy (new version, no duplicate) and keeps the user's name and tags", async () => {
    await installSkillTemplate("meeting-prep");
    await updateSkill("meeting_prep", {
      name: "My meeting prep",
      content: "my own edits",
      tags: ["rituals", "perso"],
    });
    expect((await templateCatalog()).find((t) => t.id === "meeting-prep")!.status).toBe("modified");

    const res = await installSkillTemplate("meeting-prep");
    expect(res).toMatchObject({ ok: true, id: "meeting_prep", action: "updated" });
    const all = await listSkills();
    expect(all.filter((s) => s.id.startsWith("meeting_prep"))).toHaveLength(1);
    const skill = await getSkill("meeting_prep");
    expect(skill!.content).toMatch(/^# Meeting prep/);
    expect(skill!.name).toBe("My meeting prep");
    expect(skill!.tags).toEqual(["rituals", "perso"]);
    expect(await getSkillCurrentVersion("meeting_prep")).toBe(2);
    expect((await templateCatalog()).find((t) => t.id === "meeting-prep")!.status).toBe(
      "installed"
    );
  });

  it("re-adds the rituals tag when the user removed it", async () => {
    await installSkillTemplate("weekly-review");
    await updateSkill("weekly_review", { tags: ["perso"] });
    await installSkillTemplate("weekly-review");
    expect((await getSkill("weekly_review"))!.tags).toEqual(["rituals", "perso"]);
  });

  it("rejects an unknown template", async () => {
    expect(await installSkillTemplate("summarize-article")).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("leaves previously installed starter skills untouched (RIT-04)", async () => {
    const legacy = await createSkill({
      name: "summarize-article",
      description: "Reads a URL and produces a tight TL;DR.",
      content: "Read the article at {{url}} and produce a TL;DR.",
      arguments: [{ name: "url", description: "URL", required: true }],
      exposeAsTool: true,
      source: { type: "inline" },
    });
    const before = JSON.stringify(await getSkill(legacy.id));
    for (const name of EXPECTED) await installSkillTemplate(name);
    expect(JSON.stringify(await getSkill(legacy.id))).toBe(before);
    expect((await listSkills()).map((s) => s.id).sort()).toEqual(
      [
        legacy.id,
        "handoff",
        "meeting_prep",
        "morning_brief",
        "read_later",
        "remember",
        "weekly_review",
        "chief_of_staff_brief",
        "chief_of_staff_review",
      ].sort()
    );
  });

  it("catalogue reports the install status of each template", async () => {
    await installSkillTemplate("remember");
    const cat = await templateCatalog();
    expect(cat.map((t) => t.id)).toEqual(EXPECTED);
    expect(cat.find((t) => t.id === "remember")).toMatchObject({
      status: "installed",
      installed: true,
      skillId: "remember",
      title: "Remember",
      tags: [RITUALS_TAG],
    });
    expect(cat.find((t) => t.id === "morning-brief")).toMatchObject({
      status: "available",
      installed: false,
    });
  });

  it("installed templates follow the per-token tag scope (RIT-03)", async () => {
    await installSkillTemplate("remember");
    const names = async (scope: string[] | null) =>
      runWithSkillScope(scope, async () => {
        const p = (await skillsListPayload({})) as { skills: { name: string }[] };
        return p.skills.map((s) => s.name);
      });
    expect(await names(["perso"])).toEqual([]);
    expect(await names(["rituals"])).toEqual(["remember"]);
    expect(await names(null)).toEqual(["remember"]);
    const hidden = await runWithSkillScope(["perso"], () => skillLoadText({ name: "remember" }));
    expect(hidden.ok).toBe(false);
  });
});

describe("master relay (RLY-01/02)", () => {
  function readZip(zip: Uint8Array): Record<string, string> {
    const files = unzipSync(zip);
    return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)]));
  }

  it("is a zip with kebab-house/SKILL.md listing the skill names", async () => {
    await createSkill({ name: "pitch deck", description: "d", source: { type: "inline" } });
    await installSkillTemplate("remember");
    const { zip, count } = await exportMasterRelayZip(null);
    expect(count).toBe(2);
    const files = readZip(zip);
    expect(Object.keys(files)).toEqual([`${MASTER_RELAY_NAME}/SKILL.md`]);
    const md = files[`${MASTER_RELAY_NAME}/SKILL.md`]!;
    const parsed = parseSkillMd(md);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.name).toBe("kebab-house");
    expect(parsed.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
    expect(parsed.description).toMatch(/^Use for /);
    expect(parsed.description).toContain("Skills: pitch-deck, remember.");
    // Body: my_context → skills_list → skill_load, then stop if unavailable.
    const order = ["my_context", "skills_list", "skill_load"].map((t) => parsed.body.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(parsed.body).toMatch(/not available in this conversation, say so and stop/);
  });

  it("its body is a short guide to using Kebab House", () => {
    const parsed = parseSkillMd(masterRelaySkillMd(["remember"]));
    const body = parsed.body;
    expect(body.length).toBeLessThan(2000);
    // my_context first, then the skills.
    expect(body.indexOf("my_context")).toBeLessThan(body.indexOf("skills_list"));
    expect(body).toMatch(
      /Before saving anything to the profile or the notes[^\n]*wait for the user's yes/
    );
    expect(body).toMatch(/Never save passwords, keys or other secrets/);
    expect(body).toMatch(/Never say a message was sent before they confirmed it/);
    expect(body).toMatch(/`kebab_config`[^\n]*confirms the change in their browser/);
    expect(body).toMatch(/entered only in the Kebab House dashboard, never in the chat/);
    expect(body).toContain(`"${SETUP_PHRASE}", call \`kebab_setup\``);
    expect(body).toMatch(/not available in this conversation, say so and stop/);
    // Still the router: same name and trigger description.
    expect(parsed.name).toBe(MASTER_RELAY_NAME);
    expect(parsed.description).toBe(masterRelayDescription(["remember"]));
  });

  it("truncates the name list cleanly to fit 1024 characters", () => {
    const names = Array.from({ length: 120 }, (_, i) => `a-rather-long-skill-name-${i}`);
    const desc = masterRelayDescription(names);
    expect(desc.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
    const m = desc.match(/, and (\d+) more \(see skills_list\)\.$/);
    expect(m).not.toBeNull();
    const listed = desc.slice(desc.indexOf("Skills: ") + 8, desc.indexOf(", and ")).split(", ");
    // Whole names only, and the count adds up.
    expect(listed.every((n) => names.includes(n))).toBe(true);
    expect(listed.length + Number(m![1])).toBe(names.length);
  });

  it("handles an empty library", async () => {
    const { zip, count } = await exportMasterRelayZip(null);
    expect(count).toBe(0);
    const md = readZip(zip)[`${MASTER_RELAY_NAME}/SKILL.md`]!;
    expect(parseSkillMd(md).description).toMatch(/No skills yet/);
  });

  it("?tag= keeps only the skills carrying that tag (RLY-02)", async () => {
    await createSkill({ name: "perso one", source: { type: "inline" }, tags: ["perso"] });
    await createSkill({ name: "work one", source: { type: "inline" }, tags: ["work"] });
    const { zip, count } = await exportMasterRelayZip("perso");
    expect(count).toBe(1);
    const parsed = parseSkillMd(readZip(zip)[`${MASTER_RELAY_NAME}/SKILL.md`]!);
    expect(parsed.description).toContain("perso-one");
    expect(parsed.description).not.toContain("work-one");
    expect(parsed.description).toContain("(#perso)");
    expect(parsed.body).toContain('`skills_list` with `tag: "perso"`');
  });
});
