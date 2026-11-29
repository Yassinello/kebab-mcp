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
 *
 * Profiles and skills live in the tenant namespace the proposal was made
 * in (`target.tenant`); the proposal itself lives in the root namespace.
 */
import {
  ABSENT_BASE,
  digestOf,
  type CurrentTarget,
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
          note: `The default profile moved to ${mode} storage since this proposal was made: nothing was written. Reject it, and ask the agent to propose again if needed.`,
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

async function currentSkill(p: SkillProposal): Promise<CurrentTarget> {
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

export const PROPOSAL_HANDLERS: Record<ProposalType, ProposalHandler> = {
  profile: profileHandler,
  skill: skillHandler,
};
