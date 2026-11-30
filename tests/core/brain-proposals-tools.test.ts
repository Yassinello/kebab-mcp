/**
 * PRP-02, PRP-03, PRP-05, PRP-06 — the agent side of the brain proposal
 * queue: my_context_update at the four levels, skill_propose,
 * brain_proposals, composed profiles in my_context.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { rootKV, contextKV } from "../helpers/memory-kv";

type Level = "read" | "memory" | "assist" | "full";
const caller: {
  meta: {
    tokenId: string | null;
    label: string | null;
    profile: string | null;
    profiles?: string[] | null;
    access: Level;
    writeAllowed: boolean;
    deviceId?: string | null;
    rules?: Record<string, "allow" | "approval" | "blocked">;
  } | null;
} = { meta: null };

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => rootKV.kv,
}));

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => contextKV.kv,
  getCurrentTenantId: () => null,
}));

vi.mock("@/core/token-scope", async (orig) => ({
  ...(await orig<typeof import("@/core/token-scope")>()),
  getCallerMeta: () => caller.meta,
  getCurrentSkillScope: () => null,
}));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "Me/profile.md" }),
}));

vi.mock("@/core/migrations/v0.11-tenant-scope", () => ({
  dualReadKV: async (_kv: unknown, key: string) => contextKV.map.get(key) ?? null,
}));

// A vault backend with versions: every write bumps the sha, and a write
// with a stale expectedVersion is refused (like the GitHub backend).
const vault = vi.hoisted(() => ({
  files: new Map<string, { content: string; sha: string }>(),
  writes: [] as { path: string; expectedVersion: string | undefined }[],
  n: 0,
}));
vi.mock("@/connectors/vault/lib/select", () => ({
  getVaultBackend: () => ({
    read: async (path: string) => {
      const f = vault.files.get(path);
      if (!f) throw new Error(`Note not found: ${path}`);
      return { path, name: path, content: f.content, sha: f.sha, size: f.content.length };
    },
    write: async (path: string, content: string, opts?: { expectedVersion?: string }) => {
      const f = vault.files.get(path);
      if (opts?.expectedVersion !== undefined && f && f.sha !== opts.expectedVersion) {
        throw new Error("Version conflict: the note changed");
      }
      vault.writes.push({ path, expectedVersion: opts?.expectedVersion });
      const sha = `sha-${++vault.n}`;
      vault.files.set(path, { content, sha });
      return { path, sha, created: !f };
    },
  }),
}));

import { contextConnector } from "@/connectors/context/manifest";
import { handleMyContext, handleMyContextUpdate } from "@/connectors/context/tools/my-context";
import {
  EXECUTABLE_EXTENSIONS,
  handleBrainProposals,
  handleSkillPropose,
} from "@/connectors/context/tools/proposals";
import {
  decideProposal,
  getProposalEntry,
  listProposalEntries,
  type Proposal,
} from "@/core/brain-proposals";
import {
  getProfileContent,
  listProfileHistory,
  saveProfile,
  KV_CONTEXT_MODE,
  KV_CONTEXT_INLINE,
} from "@/core/profiles";
import {
  _resetSkillsCacheForTests,
  getSkill,
  getSkillCurrentVersion,
  getSkillFiles,
  getSkillVersion,
  listSkills,
} from "@/connectors/skills/store";
import { isToolAllowedForAccess } from "@/core/tool-access";

function meta(access: Level, extra: Partial<NonNullable<typeof caller.meta>> = {}) {
  return {
    tokenId: "aaaa1111",
    label: "Chief of staff",
    profile: null,
    access,
    writeAllowed: access === "full",
    deviceId: "dev-cos",
    ...extra,
  };
}

const out = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join("");
const errOf = (r: { content: { text: string }[] }) =>
  (JSON.parse(out(r)) as { error: string }).error;

async function onlyProposal(): Promise<Proposal> {
  const all = await listProposalEntries();
  expect(all).toHaveLength(1);
  return all[0]!.proposal;
}

async function accept(p: Proposal, editedText?: string) {
  return decideProposal(p.id, {
    decision: "accept",
    payloadDigest: p.payloadDigest,
    base: p.base,
    ...(editedText !== undefined ? { editedText } : {}),
  });
}

beforeEach(() => {
  rootKV.reset();
  contextKV.reset();
  vault.files.clear();
  vault.writes.length = 0;
  _resetSkillsCacheForTests();
  caller.meta = null;
  // The configured profile path is a vault one: inline unless a test says vault.
  contextKV.map.set(KV_CONTEXT_MODE, "inline");
});

describe("PRP-02 — my_context_update", () => {
  const tool = contextConnector.tools.find((t) => t.name === "my_context_update")!;
  const gate = (access: Level) => ({ access, tools: null, approvalMode: "link" as const });

  it("PRP-02 — the four levels: read refused, memory and full write as before, assist proposes", async () => {
    expect(isToolAllowedForAccess(tool, gate("read"), "context")).toBe(false);
    for (const level of ["memory", "assist", "full"] as const) {
      expect(isToolAllowedForAccess(tool, gate(level), "context"), level).toBe(true);
    }
    for (const level of ["memory", "full"] as const) {
      rootKV.reset();
      contextKV.reset();
      contextKV.map.set(KV_CONTEXT_MODE, "inline");
      caller.meta = meta(level);
      const r = await handleMyContextUpdate({ mode: "replace", content: `set by ${level}` });
      expect(r.isError).toBeFalsy();
      expect(out(r)).toMatch(/^Updated About you \(replace, /);
      expect(await getProfileContent("default")).toBe(`set by ${level}`);
      expect(await listProposalEntries()).toEqual([]);
    }
    rootKV.reset();
    contextKV.reset();
    contextKV.map.set(KV_CONTEXT_MODE, "inline");
    caller.meta = meta("assist");
    const r = await handleMyContextUpdate({
      mode: "append",
      content: "Prefers mornings.",
      source: "the user said so",
    });
    expect(r.isError).toBeFalsy();
    const p = await onlyProposal();
    expect(out(r)).toContain(p.id);
    expect(out(r)).toMatch(/^Proposed a change to About you \(append\)/);
    expect(out(r)).not.toMatch(/https?:\/\//);
    expect(p).toMatchObject({
      type: "profile",
      author: { deviceId: "dev-cos", label: "Chief of staff" },
      source: "the user said so",
      target: { kind: "profile", profile: "default", storage: "inline" },
    });
  });

  it("PRF-05 — a Needs approval rule makes my_context_update propose, at any level", async () => {
    for (const level of ["memory", "full"] as const) {
      rootKV.reset();
      contextKV.reset();
      contextKV.map.set(KV_CONTEXT_MODE, "inline");
      caller.meta = meta(level, { rules: { my_context_update: "approval" } });
      const r = await handleMyContextUpdate({ content: "Prefers mornings.", source: "chat" });
      expect(r.isError, level).toBeFalsy();
      const p = await onlyProposal();
      expect(out(r)).toContain(p.id);
      expect(p).toMatchObject({ type: "profile", target: { kind: "profile", profile: "default" } });
    }
  });

  it("PRP-02 — inline mode: no profile version before acceptance, then the merged text", async () => {
    await saveProfile("default", "# Me");
    const historyBefore = (await listProfileHistory("default")).length;
    caller.meta = meta("assist");
    await handleMyContextUpdate({ content: "Prefers mornings.", source: "chat" });
    expect(await getProfileContent("default")).toBe("# Me");
    expect(await listProfileHistory("default")).toHaveLength(historyBefore);
    const p = await onlyProposal();
    caller.meta = null; // the owner decides from the dashboard
    expect(await accept(p)).toMatchObject({ ok: true, status: "accepted" });
    expect(await getProfileContent("default")).toBe("# Me\n\nPrefers mornings.");
    expect((await listProfileHistory("default"))[0]!.content).toBe("# Me");
  });

  it("PRP-02 — vault mode: no write before acceptance; accepting writes the note with a version check, not saveProfile", async () => {
    contextKV.map.set(KV_CONTEXT_MODE, "vault");
    vault.files.set("Me/profile.md", { content: "# Me in the vault", sha: "sha-0" });
    caller.meta = meta("assist");
    const r = await handleMyContextUpdate({ content: "Likes tea.", source: "chat" });
    expect(r.isError).toBeFalsy();
    expect(vault.writes).toEqual([]);
    const p = await onlyProposal();
    expect(p.target).toMatchObject({ storage: "vault", path: "Me/profile.md" });
    caller.meta = null;
    expect(await accept(p)).toMatchObject({ ok: true });
    expect(vault.files.get("Me/profile.md")!.content).toBe("# Me in the vault\n\nLikes tea.");
    expect(vault.writes).toEqual([{ path: "Me/profile.md", expectedVersion: "sha-0" }]);
    // Still a vault profile: saveProfile (which switches to inline) was not used.
    expect(contextKV.map.get(KV_CONTEXT_MODE)).toBe("vault");
    expect(contextKV.map.has(KV_CONTEXT_INLINE)).toBe(false);
  });

  it("PRP-02 — vault mode: the note changed since the proposal ⇒ conflict, nothing written", async () => {
    contextKV.map.set(KV_CONTEXT_MODE, "vault");
    vault.files.set("Me/profile.md", { content: "v1", sha: "sha-0" });
    caller.meta = meta("assist");
    await handleMyContextUpdate({ content: "x", source: "chat" });
    vault.files.set("Me/profile.md", { content: "v2 by the owner", sha: "sha-9" });
    const p = await onlyProposal();
    expect(await accept(p)).toMatchObject({ ok: false, error: "conflict" });
    expect(vault.files.get("Me/profile.md")!.content).toBe("v2 by the owner");
    expect(vault.writes).toEqual([]);
  });

  it("PRP-02 — the profile parameter: only a profile bound to the token", async () => {
    await saveProfile("work", "# Work");
    await saveProfile("perso", "# Perso");
    caller.meta = meta("assist", { profile: "work" });
    const refused = await handleMyContextUpdate({ content: "x", profile: "perso", source: "chat" });
    expect(refused.isError).toBe(true);
    expect(out(refused)).toMatch(/not bound to this client/);
    expect(await listProposalEntries()).toEqual([]);
    // Bound through `profiles`: accepted, and it becomes the target.
    caller.meta = meta("assist", { profile: "work", profiles: ["work", "perso"] });
    await handleMyContextUpdate({ content: "x", profile: "perso", source: "chat" });
    expect((await onlyProposal()).target).toMatchObject({ profile: "perso" });
    // Also at memory / full: unbound refused, nothing written.
    caller.meta = meta("full", { profile: "work" });
    const full = await handleMyContextUpdate({ content: "y", profile: "perso" });
    expect(full.isError).toBe(true);
    expect(await getProfileContent("perso")).toBe("# Perso");
  });

  it("PRP-02 — at assist, a source is required", async () => {
    caller.meta = meta("assist");
    const r = await handleMyContextUpdate({ content: "x" });
    expect(r.isError).toBe(true);
    expect(errOf(r)).toBe("empty_source");
    expect(await listProposalEntries()).toEqual([]);
  });
});

const SKILL_MD = [
  "---",
  "name: meeting-prep",
  "description: Prepare a meeting from the calendar and the notes.",
  "tags: [work]",
  "arguments:",
  "  - name: who",
  "    description: Person met",
  "    required: true",
  "---",
  "",
  "# Meeting prep",
  "Read the calendar, then the notes.",
].join("\n");

describe("PRP-03 — skill_propose", () => {
  it.each(EXECUTABLE_EXTENSIONS.map((e) => [e]))(
    "PRP-03 — a bundled .%s file is refused",
    async (ext) => {
      caller.meta = meta("assist");
      const r = await handleSkillPropose({
        skill_md: SKILL_MD,
        files: { [`scripts/run.${ext.toUpperCase()}`]: "echo hi" },
        source: "chat",
      });
      expect(r.isError).toBe(true);
      expect(errOf(r)).toBe("executable_file");
      expect(await listProposalEntries()).toEqual([]);
    }
  );

  it("PRP-03 — allowed-tools and unknown frontmatter keys are refused", async () => {
    caller.meta = meta("assist");
    const withKey = (line: string) => SKILL_MD.replace("tags: [work]", `tags: [work]\n${line}`);
    expect(
      errOf(await handleSkillPropose({ skill_md: withKey("allowed-tools: [Bash]"), source: "s" }))
    ).toBe("allowed_tools_refused");
    expect(
      errOf(await handleSkillPropose({ skill_md: withKey("metadata: {a: 1}"), source: "s" }))
    ).toBe("unknown_frontmatter_key");
    expect(errOf(await handleSkillPropose({ skill_md: withKey("model: x"), source: "s" }))).toBe(
      "unknown_frontmatter_key"
    );
    expect(
      errOf(
        await handleSkillPropose({
          skill_md: SKILL_MD.replace("    required: true", "    required: true\n    run: x"),
          source: "s",
        })
      )
    ).toBe("invalid_arguments");
    expect(await listProposalEntries()).toEqual([]);
  });

  it.each(["Meeting-Prep", "-prep", "prep-", "meet--prep", "meet_prep", "a".repeat(65), ""])(
    "PRP-03 — a name outside the Agent Skills rules is refused: %j",
    async (name) => {
      caller.meta = meta("full");
      const r = await handleSkillPropose({
        skill_md: SKILL_MD.replace("name: meeting-prep", `name: "${name}"`),
        source: "s",
      });
      expect(errOf(r)).toBe("invalid_name");
    }
  );

  it("PRP-03 — no frontmatter, no description, empty instructions, files over the store limits: refused", async () => {
    caller.meta = meta("assist");
    expect(errOf(await handleSkillPropose({ skill_md: "# Just text", source: "s" }))).toBe(
      "invalid_frontmatter"
    );
    expect(
      errOf(
        await handleSkillPropose({
          skill_md: SKILL_MD.replace(/description: .*/, 'description: ""'),
          source: "s",
        })
      )
    ).toBe("invalid_description");
    expect(
      errOf(
        await handleSkillPropose({
          skill_md: SKILL_MD.replace(/# Meeting prep\nRead the calendar, then the notes\./, ""),
          source: "s",
        })
      )
    ).toBe("empty_body");
    const many = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`f${i}.md`, "x"]));
    expect(errOf(await handleSkillPropose({ skill_md: SKILL_MD, files: many, source: "s" }))).toBe(
      "invalid_files"
    );
    const big = { "big.md": "x".repeat(100 * 1024 + 1) };
    expect(errOf(await handleSkillPropose({ skill_md: SKILL_MD, files: big, source: "s" }))).toBe(
      "invalid_files"
    );
    expect(errOf(await handleSkillPropose({ skill_md: SKILL_MD, source: " " }))).toBe(
      "empty_source"
    );
    expect(await listProposalEntries()).toEqual([]);
  });

  it.each(["memory", "assist", "full"] as const)(
    "PRP-03 — at %s it only proposes: nothing is created before acceptance",
    async (level) => {
      caller.meta = meta(level);
      const r = await handleSkillPropose({ skill_md: SKILL_MD, source: "chat" });
      expect(r.isError).toBeFalsy();
      const p = await onlyProposal();
      expect(out(r)).toContain(p.id);
      expect(out(r)).not.toMatch(/https?:\/\//);
      expect(await listSkills()).toEqual([]);
      expect(contextKV.map.has("skills:all")).toBe(false);
    }
  );

  it("PRP-03 — accepting creates the skill, then a later proposal saves version N+1 with its author", async () => {
    caller.meta = meta("assist");
    await handleSkillPropose({
      skill_md: SKILL_MD,
      files: { "references/style.md": "Be brief." },
      source: "chat",
    });
    const first = await onlyProposal();
    caller.meta = null;
    expect(await accept(first)).toMatchObject({ ok: true, status: "accepted" });
    const skill = (await getSkill("meeting_prep"))!;
    expect(skill).toMatchObject({
      name: "meeting-prep",
      description: "Prepare a meeting from the calendar and the notes.",
      tags: ["work"],
      arguments: [{ name: "who", description: "Person met", required: true }],
    });
    expect(skill.content).toBe("# Meeting prep\nRead the calendar, then the notes.");
    expect(await getSkillFiles("meeting_prep")).toEqual({ "references/style.md": "Be brief." });
    expect(await getSkillCurrentVersion("meeting_prep")).toBe(1);
    expect((await getSkillVersion("meeting_prep", 1))!.by).toBe("Chief of staff (proposal)");

    // A new version of the existing skill.
    caller.meta = meta("assist");
    await handleSkillPropose({
      skill_md: SKILL_MD.replace("then the notes.", "then the notes, then the inbox."),
      source: "the user asked for the inbox too",
    });
    const second = (await listProposalEntries()).find((e) => e.decision === null)!.proposal;
    expect(second.target).toMatchObject({ kind: "skill", skillId: "meeting_prep" });
    caller.meta = null;
    expect(await accept(second, "# Meeting prep\nEdited by the owner.")).toMatchObject({
      ok: true,
      status: "accepted_edited",
    });
    expect(await getSkillCurrentVersion("meeting_prep")).toBe(2);
    const v2 = (await getSkillVersion("meeting_prep", 2))!;
    expect(v2).toMatchObject({
      content: "# Meeting prep\nEdited by the owner.",
      by: "Chief of staff (proposal)",
    });
    // Files not proposed again: kept.
    expect(await getSkillFiles("meeting_prep")).toEqual({ "references/style.md": "Be brief." });
    const decided = (await getProposalEntry(second.id))!;
    expect(decided.proposal.payload).toMatchObject({ body: expect.stringContaining("inbox") });
    expect(decided.decision!.appliedText).toBe("# Meeting prep\nEdited by the owner.");
  });

  it("PRP-03 — a skill created since a creation proposal ⇒ conflict, nothing overwritten", async () => {
    caller.meta = meta("assist");
    await handleSkillPropose({ skill_md: SKILL_MD, source: "chat" });
    const p = await onlyProposal();
    // The owner creates the same skill by hand meanwhile.
    const { createSkillVersioned } = await import("@/connectors/skills/store");
    await createSkillVersioned({
      id: "meeting_prep",
      name: "Meeting prep",
      content: "mine",
      source: { type: "inline" },
    });
    caller.meta = null;
    expect(await accept(p)).toMatchObject({ ok: false, error: "conflict" });
    expect((await getSkill("meeting_prep"))!.content).toBe("mine");
    expect(await getSkillCurrentVersion("meeting_prep")).toBe(1);
  });
});

describe("PRP-05 — brain_proposals", () => {
  async function proposeAs(deviceId: string, label: string) {
    caller.meta = meta("assist", { deviceId, label, tokenId: deviceId.slice(0, 8) });
    await handleSkillPropose({
      skill_md: SKILL_MD.replace("meeting-prep", `skill-${deviceId}`),
      source: "chat",
    });
  }

  it("PRP-05 — a device sees only its own proposals; a full token sees all; never a URL", async () => {
    await proposeAs("dev-one", "One");
    await proposeAs("dev-two", "Two");
    const mine = (await listProposalEntries()).find(
      (e) => e.proposal.author.deviceId === "dev-one"
    )!;
    await decideProposal(mine.proposal.id, { decision: "reject" });

    caller.meta = meta("assist", { deviceId: "dev-one", label: "One" });
    const one = await handleBrainProposals({});
    const oneData = one.structuredContent as {
      scope: string;
      proposals: { id: string; status: string; outcome?: string }[];
    };
    expect(oneData.scope).toBe("own");
    expect(oneData.proposals).toEqual([
      expect.objectContaining({
        id: mine.proposal.id,
        status: "rejected",
        outcome: "Rejected by the owner.",
      }),
    ]);
    expect(out(one)).not.toContain("skill-dev-two");
    expect(out(one)).not.toMatch(/https?:\/\//);

    caller.meta = meta("memory", { deviceId: "dev-two", label: "Two" });
    const two = await handleBrainProposals({ status: "pending" });
    expect((two.structuredContent as { proposals: unknown[] }).proposals).toHaveLength(1);
    expect(out(two)).not.toContain("skill-dev-one");

    caller.meta = meta("full", { deviceId: "dev-owner", label: "Laptop" });
    const all = await handleBrainProposals({});
    const allData = all.structuredContent as { scope: string; proposals: { author: string }[] };
    expect(allData.scope).toBe("all");
    expect(allData.proposals.map((p) => p.author).sort()).toEqual(["One", "Two"]);
    expect(JSON.stringify(all)).not.toMatch(/https?:\/\//);
  });
});

describe("PRP-06 — composed profiles in my_context", () => {
  beforeEach(async () => {
    await saveProfile("default", "# Default");
    await saveProfile("work", "# Work\nShip lot B.");
    await saveProfile("perso", "# Perso\nRun on Sundays.");
  });

  it("PRP-06 — each profile in the device order, under a heading naming it", async () => {
    caller.meta = meta("assist", { profiles: ["perso", "work"] });
    const text = out(await handleMyContext());
    expect(text).toBe(
      "# Profile: perso\n\n# Perso\nRun on Sundays.\n\n# Profile: work\n\n# Work\nShip lot B."
    );
    caller.meta = meta("assist", { profiles: ["work", "default", "perso"] });
    const order = out(await handleMyContext())
      .split("\n")
      .filter((l) => l.startsWith("# Profile: "));
    expect(order).toEqual(["# Profile: work", "# Profile: default", "# Profile: perso"]);
  });

  it("PRP-06 — a missing profile is skipped", async () => {
    caller.meta = meta("memory", { profiles: ["gone", "work", "perso"] });
    const text = out(await handleMyContext());
    expect(text).not.toContain("gone");
    expect(text.startsWith("# Profile: work")).toBe(true);
  });

  it("PRP-06 — one bound profile: byte-identical to the single-profile output", async () => {
    caller.meta = meta("memory", { profile: "work" });
    const single = out(await handleMyContext());
    expect(single).toBe("<!-- profile: work -->\n# Work\nShip lot B.");
    caller.meta = meta("memory", { profile: null, profiles: ["work"] });
    expect(out(await handleMyContext())).toBe(single);
    // A list whose other entries are missing renders like the single profile too.
    caller.meta = meta("memory", { profiles: ["gone", "work"] });
    expect(out(await handleMyContext())).toBe(single);
    // No profile bound: the default profile, as before.
    caller.meta = meta("memory");
    expect(out(await handleMyContext())).toBe("# Default");
  });
});
