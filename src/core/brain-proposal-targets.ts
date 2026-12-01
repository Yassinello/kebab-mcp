/**
 * PRP-01..03 — what each proposal type does with its target: read it now
 * (digest + readable form for the diff) and apply an accepted proposal.
 *
 * - `profile`: an inline profile is saved with `saveProfile` (its history
 *   keeps the replaced text, with the agent as author). The default profile
 *   in VAULT mode is written through the vault backend with the version
 *   read just before (`expectedVersion`), never through `saveProfile`
 *   (which would switch it back to inline).
 * - `skill`: creates the skill, or saves version N+1 of it, with the
 *   proposing agent recorded as the author of the version.
 * - `fact` (lot C, MEM-02): adds an observation line to `Memory/<slug>.md`
 *   (creating the note), or replaces the line it names, through the vault
 *   backend with the version read just before. Additions can be accepted in
 *   a batch; a replacement cannot.
 *
 * Profiles and skills live in the tenant namespace the proposal was made
 * in (`target.tenant`); the proposal itself lives in the root namespace.
 */
import {
  ABSENT_BASE,
  digestOf,
  type CurrentTarget,
  type FactPayload,
  type FactProposal,
  type ProfileProposal,
  type ProposalHandler,
  type ProposalType,
  type SkillProposal,
} from "./brain-proposals";
import { runWithTenant } from "./request-context";
import { toMsg } from "./error-utils";

async function inTenant<T>(tenant: string | null, fn: () => Promise<T>): Promise<T> {
  return tenant ? await runWithTenant(tenant, fn) : await fn();
}

// ── profile ─────────────────────────────────────────────────────────────

/** Digest of a profile's text — the `base` of a profile proposal. */
export function profileDigest(text: string): string {
  return digestOf({ profile: text });
}

async function vaultBackend() {
  const { getVaultBackend } = await import("@/connectors/vault/lib/select");
  return getVaultBackend();
}

async function readVaultProfile(path: string): Promise<{ content: string; sha?: string }> {
  try {
    const file = await (await vaultBackend()).read(path);
    return { content: file.content, sha: file.sha };
  } catch (err) {
    if (/not found/i.test(toMsg(err))) return { content: "" };
    throw err;
  }
}

async function currentProfile(p: ProfileProposal): Promise<CurrentTarget> {
  const { DEFAULT_PROFILE, getDefaultProfileMode, getProfileContent } = await import("./profiles");
  const t = p.target;
  return inTenant(t.tenant, async () => {
    if (t.profile === DEFAULT_PROFILE) {
      const mode = await getDefaultProfileMode();
      if (mode !== t.storage) {
        return {
          digest: digestOf({ storageChanged: mode }),
          text: "",
          note: `The default profile moved to ${mode} storage since this proposal was made: nothing was written. Refuse it, and ask the agent to propose again if needed.`,
        };
      }
      if (mode === "vault") {
        const { content } = await readVaultProfile(t.path ?? "");
        return { digest: profileDigest(content), text: content };
      }
    }
    const text = (await getProfileContent(t.profile)) ?? "";
    return { digest: profileDigest(text), text };
  });
}

async function applyProfile(p: ProfileProposal, edited: string | null): Promise<string> {
  const { DEFAULT_PROFILE, saveProfile } = await import("./profiles");
  const t = p.target;
  const text = edited ?? p.payload.text;
  const by = `${p.author.label} (proposal)`;
  return inTenant(t.tenant, async () => {
    if (t.profile === DEFAULT_PROFILE && t.storage === "vault") {
      const path = t.path ?? "";
      const vault = await vaultBackend();
      const { content, sha } = await readVaultProfile(path);
      // Version check: the note must still be the one the owner compared
      // with, and the write is refused if it changes in between.
      if (profileDigest(content) !== p.base) {
        throw new Error("The profile note changed (version conflict).");
      }
      await vault.write(path, text, {
        message: `Accept profile proposal ${p.id} from ${p.author.label}`,
        expectedVersion: sha,
      });
      return `Profile note "${path}" updated in the vault.`;
    }
    await saveProfile(t.profile, text, { by });
    return t.profile === DEFAULT_PROFILE
      ? "Default profile updated."
      : `Profile "${t.profile}" updated.`;
  });
}

const profileHandler: ProposalHandler = {
  batchable: false,
  current: (p) => currentProfile(p as ProfileProposal),
  apply: (p, edited) => applyProfile(p as ProfileProposal, edited),
  editableText: (p) => (p as ProfileProposal).payload.text,
  validateEdit: (_p, edited) => {
    if (new TextEncoder().encode(edited).length > 64 * 1024) {
      return "The edited profile is too large (max 64 KB).";
    }
    return null;
  },
};

// ── skill ───────────────────────────────────────────────────────────────

interface SkillState {
  description: string;
  content: string;
  tags: string[];
  arguments: { name: string; description: string; required: boolean }[];
  files: Record<string, string>;
}

/** Digest of a skill's state — the `base` of a skill proposal. */
export function skillDigest(state: SkillState | null): string {
  if (!state) return ABSENT_BASE;
  return digestOf({ skill: state });
}

/** Current state of a skill (by id), or null when it does not exist. */
export async function readSkillState(
  skillId: string | null
): Promise<{ state: SkillState; skillMd: string } | null> {
  if (!skillId) return null;
  const { getSkill, getSkillFiles } = await import("@/connectors/skills/store");
  const skill = await getSkill(skillId);
  if (!skill) return null;
  const { skillMdFor } = await import("@/connectors/skills/lib/library");
  return {
    state: {
      description: skill.description,
      content: skill.content,
      tags: skill.tags ?? [],
      arguments: skill.arguments.map((a) => ({
        name: a.name,
        description: a.description ?? "",
        required: a.required === true,
      })),
      files: await getSkillFiles(skillId),
    },
    skillMd: skillMdFor(skill),
  };
}

/**
 * B-06 — the `base` of a remote skill update: its URL and the content the
 * owner accepted last. Another update accepted since, or the URL changed,
 * is a conflict.
 */
export function remoteSkillDigest(url: string, cachedContent: string | undefined): string {
  return digestOf({ remoteSkill: { url, content: cachedContent ?? "" } });
}

async function currentRemoteSkill(p: SkillProposal, url: string): Promise<CurrentTarget> {
  return inTenant(p.target.tenant, async () => {
    const { getSkill } = await import("@/connectors/skills/store");
    const skill = p.target.skillId ? await getSkill(p.target.skillId) : null;
    if (!skill || skill.source.type !== "remote" || skill.source.url !== url) {
      return {
        digest: digestOf({ remoteSkill: "changed" }),
        text: "",
        note: "This skill was deleted, or no longer reads from this URL.",
      };
    }
    return {
      digest: remoteSkillDigest(url, skill.source.cachedContent),
      text: skill.source.cachedContent ?? "",
    };
  });
}

async function applyRemoteSkill(
  p: SkillProposal,
  url: string,
  edited: string | null
): Promise<string> {
  const store = await import("@/connectors/skills/store");
  return inTenant(p.target.tenant, async () => {
    const skill = p.target.skillId ? await store.getSkill(p.target.skillId) : null;
    if (!skill || skill.source.type !== "remote" || skill.source.url !== url) {
      throw new Error("The skill was deleted or changed its URL (version conflict).");
    }
    const now = new Date().toISOString();
    await store.replaceSkill({
      ...skill,
      updatedAt: now,
      source: { type: "remote", url, cachedContent: edited ?? p.payload.body, cachedAt: now },
    });
    return `Skill "${p.payload.name}" updated to the version fetched from ${url}.`;
  });
}

async function currentSkill(p: SkillProposal): Promise<CurrentTarget> {
  if (p.target.remoteUrl) return currentRemoteSkill(p, p.target.remoteUrl);
  return inTenant(p.target.tenant, async () => {
    const { toKebabId } = await import("@/connectors/skills/lib/bundle");
    // A proposal that creates a skill conflicts with a skill of the same
    // name created since.
    const now = await readSkillState(p.target.skillId ?? toKebabId(p.target.name));
    if (!now) return { digest: ABSENT_BASE, text: "", files: {} };
    return { digest: skillDigest(now.state), text: now.skillMd, files: now.state.files };
  });
}

async function applySkill(p: SkillProposal, edited: string | null): Promise<string> {
  if (p.target.remoteUrl) return applyRemoteSkill(p, p.target.remoteUrl, edited);
  const store = await import("@/connectors/skills/store");
  const { toKebabId } = await import("@/connectors/skills/lib/bundle");
  const pl = p.payload;
  const body = edited ?? pl.body;
  const by = `${p.author.label} (proposal)`;
  return inTenant(p.target.tenant, async () => {
    let id = p.target.skillId;
    if (id) {
      const updated = await store.updateSkillVersioned(
        id,
        { description: pl.description, content: body, tags: pl.tags, arguments: pl.arguments },
        { by }
      );
      if (!updated) throw new Error("The skill was deleted (version conflict).");
    } else {
      const created = await store.createSkillVersioned(
        {
          id: toKebabId(pl.name),
          name: pl.name,
          description: pl.description,
          content: body,
          tags: pl.tags,
          arguments: pl.arguments,
          source: { type: "inline" },
        },
        { by }
      );
      id = created.id;
    }
    if (pl.files !== null) {
      const r = await store.setSkillFiles(id, pl.files);
      if ("error" in r) throw new Error(r.error);
    }
    const version = await store.getSkillCurrentVersion(id);
    return p.target.skillId
      ? `Skill "${pl.name}" saved as version ${version}.`
      : `Skill "${pl.name}" created (version ${version}).`;
  });
}

const skillHandler: ProposalHandler = {
  batchable: false,
  current: (p) => currentSkill(p as SkillProposal),
  apply: (p, edited) => applySkill(p as SkillProposal, edited),
  editableText: (p) => (p as SkillProposal).payload.body,
  validateEdit: (_p, edited) => {
    if (!edited.trim()) return "The skill instructions cannot be empty.";
    if (new TextEncoder().encode(edited).length > 100 * 1024) {
      return "The edited instructions are too large (max 100 KB).";
    }
    return null;
  },
};

// ── fact (lot C) ────────────────────────────────────────────────────────

/**
 * What a fact proposal depends on in its note — the `base` of a fact
 * proposal. An addition only depends on the same fact not being there yet
 * (other facts may come and go: additions stay conflict-free, so they can
 * be accepted in a batch); a replacement on the replaced line still being
 * there.
 */
export function factDigest(
  content: string | null,
  payload: Pick<FactPayload, "category" | "fact">,
  replaces: string | null,
  format: Pick<typeof import("@/connectors/memory/lib/format"), "parseMemoryNote" | "sameFact">
): string {
  const facts = content === null ? [] : format.parseMemoryNote(content).facts;
  if (replaces !== null) {
    return digestOf({ fact: "replace", replaces, present: facts.some((f) => f.id === replaces) });
  }
  const duplicate = facts.some((f) =>
    format.sameFact(f, { category: payload.category, text: payload.fact })
  );
  return digestOf({ fact: "append", duplicate });
}

async function readFactNote(path: string): Promise<{ content: string; sha: string } | null> {
  try {
    const file = await (await vaultBackend()).read(path);
    return { content: file.content, sha: file.sha };
  } catch (err) {
    if (/not found/i.test(toMsg(err))) return null;
    throw err;
  }
}

/** The note once the proposal is applied (`null`: the replaced line is gone). */
function appliedFact(
  format: typeof import("@/connectors/memory/lib/format"),
  p: FactProposal,
  content: string | null,
  line: string
): string | null {
  const t = p.target;
  if (t.replaces !== null) {
    return content === null
      ? null
      : format.replaceObservation(content, t.replaces, line, p.payload.date);
  }
  return content === null
    ? format.newMemoryNote(t.subject, line, p.payload.date)
    : format.appendObservation(content, line, p.payload.date);
}

function factLine(
  format: typeof import("@/connectors/memory/lib/format"),
  p: FactProposal,
  edited: string | null
): string {
  if (edited === null) return p.payload.line;
  return format.formatObservation({
    category: p.payload.category,
    text: edited,
    tags: p.payload.tags,
    source: p.payload.source,
    date: p.payload.date,
  });
}

async function currentFact(p: FactProposal): Promise<CurrentTarget> {
  const format = await import("@/connectors/memory/lib/format");
  const { factsOf, nearbyFacts } = await import("@/connectors/memory/lib/recall");
  return inTenant(p.target.tenant, async () => {
    const note = await readFactNote(p.target.path);
    const content = note?.content ?? null;
    const facts = content === null ? [] : factsOf({ path: p.target.path, content });
    const raw = new Map(
      (content === null ? [] : format.parseMemoryNote(content).facts).map((f) => [f.id, f.raw])
    );
    const near = nearbyFacts(facts, p.payload.fact, 5, p.target.replaces ?? undefined).map((f) => ({
      id: f.id,
      line: (raw.get(f.id) ?? "").replace(/\r$/, ""),
    }));
    const preview = appliedFact(format, p, content, p.payload.line);
    return {
      digest: factDigest(content, p.payload, p.target.replaces, format),
      text: content ?? "",
      ...(preview !== null ? { preview } : {}),
      facts: near,
    };
  });
}

async function applyFact(p: FactProposal, edited: string | null): Promise<string> {
  const format = await import("@/connectors/memory/lib/format");
  return inTenant(p.target.tenant, async () => {
    const path = p.target.path;
    const note = await readFactNote(path);
    const content = note?.content ?? null;
    // Version check: the note must still be in the state the owner saw,
    // and the write is refused if it changes in between.
    if (factDigest(content, p.payload, p.target.replaces, format) !== p.base) {
      throw new Error("The memory note changed (version conflict).");
    }
    const next = appliedFact(format, p, content, factLine(format, p, edited));
    if (next === null) throw new Error("The replaced fact is gone (version conflict).");
    await (
      await vaultBackend()
    ).write(path, next, {
      message: `Accept fact proposal ${p.id} from ${p.author.label}`,
      ...(note ? { expectedVersion: note.sha } : {}),
    });
    if (p.target.replaces !== null) return `Fact replaced in "${path}".`;
    return note ? `Fact added to "${path}".` : `Note "${path}" created with the fact.`;
  });
}

const factHandler: ProposalHandler = {
  batchable: true,
  batchableProposal: (p) => p.type === "fact" && p.target.replaces === null,
  current: (p) => currentFact(p as FactProposal),
  apply: (p, edited) => applyFact(p as FactProposal, edited),
  editableText: (p) => (p as FactProposal).payload.fact,
  validateEdit: (_p, edited) => {
    if (!edited.trim()) return "The fact cannot be empty.";
    if (/[\r\n]/.test(edited)) return "A fact is one line.";
    if (edited.length > 500) return "The fact is too long (max 500 characters).";
    return null;
  },
};

export const PROPOSAL_HANDLERS: Record<ProposalType, ProposalHandler> = {
  profile: profileHandler,
  skill: skillHandler,
  fact: factHandler,
};
