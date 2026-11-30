import { z } from "zod";
import type { ToolResult } from "@/core/types";
import { getCallerMeta, getCurrentSkillScope, isSkillVisible } from "@/core/token-scope";
import { getCurrentTenantId } from "@/core/request-context";
import { parseFrontmatter } from "@/core/frontmatter";
import { toMsg } from "@/core/error-utils";
import {
  ABSENT_BASE,
  MAX_SOURCE_CHARS,
  ProposalError,
  createProposal,
  listProposalEntries,
  proposalBudgetFor,
  statusOf,
  type ProfilePayload,
  type ProfileProposal,
  type ProfileTarget,
  type ProposalAuthor,
  type ProposalEntry,
  type ProposalStatus,
  type SkillArgumentSpec,
  type SkillPayload,
  type SkillProposal,
} from "@/core/brain-proposals";
import { profileDigest, readSkillState, skillDigest } from "@/core/brain-proposal-targets";

/**
 * PRP-02, PRP-03, PRP-05 — the agent side of the brain proposal queue.
 *
 *  - `my_context_update` at `assist` calls `proposeProfileChange` instead of
 *    saving: a `profile` proposal, and its id back (never a URL);
 *  - `skill_propose` always proposes, at every level;
 *  - `brain_proposals` lists the caller's proposals and their outcome.
 */

function errorResult(code: string, message: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: code, message }) }],
    isError: true,
  };
}

/** Where the owner reviews proposals. Named, never linked (spec: no URL). */
const WHERE =
  "Nothing is saved until the owner accepts it in their Kebab House dashboard, Inbox. Tell them to open it there; do not send them a link.";

/** The calling device as the author of a proposal. */
export function callerAuthor(): ProposalAuthor {
  const meta = getCallerMeta();
  const deviceId = meta?.deviceId ?? meta?.tokenId ?? "local";
  const label = meta?.label ?? (meta?.tokenId ? `AI client ${meta.tokenId}` : "Local client");
  return { deviceId, label };
}

export const sourceField = z
  .string()
  .max(MAX_SOURCE_CHARS)
  .describe(
    "Required: where this comes from (e.g. 'the user said so in this conversation', 'email from Maria, 12 Nov'). Shown to the owner as claimed by you."
  );

function proposalErrorResult(err: unknown): ToolResult {
  if (err instanceof ProposalError) return errorResult(err.code, err.message);
  throw err;
}

// ── profile (PRP-02) ────────────────────────────────────────────────────

/**
 * Create a `profile` proposal for the given target. `text` is the whole
 * profile once applied; `current` is its text now (the base).
 */
export async function proposeProfileChange(input: {
  target: Omit<ProfileTarget, "kind" | "tenant">;
  payload: ProfilePayload;
  current: string;
  source: string;
}): Promise<ToolResult> {
  const meta = getCallerMeta();
  try {
    const budget = await proposalBudgetFor({
      tokenId: meta?.tokenId ?? null,
      access: meta?.access ?? "full",
    });
    const p = await createProposal<ProfileProposal>(
      {
        type: "profile",
        author: callerAuthor(),
        source: input.source,
        target: { kind: "profile", ...input.target, tenant: getCurrentTenantId() },
        payload: input.payload,
        base: profileDigest(input.current),
      },
      budget
    );
    const which =
      input.target.profile === "default"
        ? "About you"
        : `the instructions "${input.target.profile}"`;
    return {
      content: [
        {
          type: "text",
          text: `Proposed a change to ${which} (${input.payload.mode}): proposal ${p.id}. ${WHERE} Follow it with brain_proposals.`,
        },
      ],
      structuredContent: { proposal_id: p.id, status: "pending" },
    };
  } catch (err) {
    return proposalErrorResult(err);
  }
}

// ── skill (PRP-03) ──────────────────────────────────────────────────────

/** Agent Skills naming rules: 1-64 lowercase letters, digits, single hyphens. */
const AGENT_SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME_CHARS = 64;
const MAX_SKILL_MD_BYTES = 100 * 1024;
const ALLOWED_FRONTMATTER = new Set(["name", "description", "tags", "arguments"]);
const ALLOWED_ARGUMENT_KEYS = new Set(["name", "description", "required"]);

/** Bundled files may never be scripts (PRP-03). */
export const EXECUTABLE_EXTENSIONS = [
  "sh",
  "bash",
  "zsh",
  "py",
  "js",
  "mjs",
  "cjs",
  "ts",
  "ps1",
  "bat",
  "cmd",
  "rb",
  "pl",
  "php",
] as const;

function extensionOf(path: string): string {
  const base = path.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

export const skillProposeSchema = {
  skill_md: z
    .string()
    .min(1)
    .max(MAX_SKILL_MD_BYTES)
    .describe(
      "The whole SKILL.md: a YAML frontmatter with only name (lowercase-with-hyphens, max 64), description, and optionally tags and arguments, then the instructions in Markdown. Using an existing name proposes a new version of that skill."
    ),
  files: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      "Optional bundled text files (path → content), replacing the skill's current files. Max 30 files, 100 KB each; no scripts (.sh, .py, .js, .ts…)."
    ),
  source: sourceField,
};

export type SkillProposalCheck =
  | { ok: true; payload: SkillPayload }
  | { ok: false; error: string; message: string };

/** Validate a proposed SKILL.md and its files (pure). */
export async function checkSkillProposal(args: {
  skill_md: string;
  files?: Record<string, string> | undefined;
}): Promise<SkillProposalCheck> {
  const bad = (error: string, message: string): SkillProposalCheck => ({
    ok: false,
    error,
    message,
  });
  const { meta, body, warnings } = parseFrontmatter(args.skill_md);
  if (warnings.length && Object.keys(meta).length === 0) {
    return bad(
      "invalid_frontmatter",
      `The SKILL.md needs a YAML frontmatter between --- lines with name and description (${warnings.join("; ")}).`
    );
  }
  for (const key of Object.keys(meta)) {
    if (key === "allowed-tools" || key === "allowed_tools") {
      return bad(
        "allowed_tools_refused",
        "A proposed skill cannot declare allowed-tools: which tools a skill may use is the owner's decision."
      );
    }
    if (!ALLOWED_FRONTMATTER.has(key)) {
      return bad(
        "unknown_frontmatter_key",
        `Frontmatter key "${key}" is not accepted. Only name, description, tags and arguments.`
      );
    }
  }
  const name = typeof meta.name === "string" ? meta.name.trim() : "";
  if (!name || name.length > MAX_NAME_CHARS || !AGENT_SKILL_NAME_RE.test(name)) {
    return bad(
      "invalid_name",
      "The skill name must be 1 to 64 lowercase letters, digits and single hyphens, not starting or ending with a hyphen (e.g. 'meeting-prep')."
    );
  }
  const { MAX_DESCRIPTION_CHARS, MAX_TAGS, normalizeTags, validateFiles } =
    await import("@/connectors/skills/lib/bundle");
  const description = typeof meta.description === "string" ? meta.description.trim() : "";
  if (!description || description.length > MAX_DESCRIPTION_CHARS) {
    return bad(
      "invalid_description",
      `The description is required and at most ${MAX_DESCRIPTION_CHARS} characters: say when to use the skill.`
    );
  }
  let tags: string[] = [];
  if (meta.tags !== undefined) {
    if (
      !Array.isArray(meta.tags) ||
      meta.tags.length > MAX_TAGS ||
      !meta.tags.every((t) => typeof t === "string")
    ) {
      return bad("invalid_tags", `tags must be a list of at most ${MAX_TAGS} words.`);
    }
    tags = normalizeTags(meta.tags);
  }
  const argsOut: SkillArgumentSpec[] = [];
  if (meta.arguments !== undefined) {
    if (!Array.isArray(meta.arguments)) {
      return bad("invalid_arguments", "arguments must be a list of {name, description, required}.");
    }
    for (const a of meta.arguments as unknown[]) {
      const o = a as Record<string, unknown>;
      if (
        !o ||
        typeof o !== "object" ||
        Object.keys(o).some((k) => !ALLOWED_ARGUMENT_KEYS.has(k)) ||
        typeof o.name !== "string" ||
        !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(o.name) ||
        (o.description !== undefined && typeof o.description !== "string") ||
        (o.required !== undefined && typeof o.required !== "boolean")
      ) {
        return bad(
          "invalid_arguments",
          "Each argument is {name (an identifier), description, required} and nothing else."
        );
      }
      argsOut.push({
        name: o.name,
        description: typeof o.description === "string" ? o.description : "",
        required: o.required === true,
      });
    }
  }
  const instructions = body.replace(/^\s+/, "");
  if (!instructions.trim())
    return bad("empty_body", "The skill needs instructions after the frontmatter.");

  let files: Record<string, string> | null = null;
  if (args.files !== undefined) {
    for (const path of Object.keys(args.files)) {
      const ext = extensionOf(path);
      if ((EXECUTABLE_EXTENSIONS as readonly string[]).includes(ext)) {
        return bad(
          "executable_file",
          `File "${path}" is a script (.${ext}): a proposed skill can only bundle text and reference files.`
        );
      }
    }
    const v = validateFiles(args.files);
    if (!v.ok) return bad("invalid_files", v.error);
    files = v.files;
  }
  return {
    ok: true,
    payload: {
      name,
      description,
      tags,
      arguments: argsOut,
      body: instructions,
      skillMd: args.skill_md,
      files,
    },
  };
}

export async function handleSkillPropose(args: {
  skill_md: string;
  files?: Record<string, string> | undefined;
  source: string;
}): Promise<ToolResult> {
  const check = await checkSkillProposal(args);
  if (!check.ok) return errorResult(check.error, check.message);
  const payload = check.payload;
  const { listSkills } = await import("@/connectors/skills/store");
  const { findSkill } = await import("@/connectors/skills/lib/library");
  const existing = findSkill(await listSkills(), payload.name);
  if (existing && !isSkillVisible(existing.tags ?? [], getCurrentSkillScope())) {
    return errorResult(
      "name_taken",
      `A skill named "${payload.name}" exists but this client cannot see it. Choose another name.`
    );
  }
  if (existing && existing.source.type !== "inline") {
    return errorResult(
      "remote_skill",
      `Skill "${payload.name}" is synced from a URL: it cannot be changed by a proposal.`
    );
  }
  const now = existing ? await readSkillState(existing.id) : null;
  const meta = getCallerMeta();
  try {
    const budget = await proposalBudgetFor({
      tokenId: meta?.tokenId ?? null,
      access: meta?.access ?? "full",
    });
    const p = await createProposal<SkillProposal>(
      {
        type: "skill",
        author: callerAuthor(),
        source: args.source,
        target: {
          kind: "skill",
          name: payload.name,
          skillId: existing?.id ?? null,
          tenant: getCurrentTenantId(),
        },
        payload,
        base: now ? skillDigest(now.state) : ABSENT_BASE,
      },
      budget
    );
    const what = existing
      ? `a new version of skill "${payload.name}"`
      : `a new skill "${payload.name}"`;
    return {
      content: [
        {
          type: "text",
          text: `Proposed ${what}: proposal ${p.id}. ${WHERE} Follow it with brain_proposals.`,
        },
      ],
      structuredContent: { proposal_id: p.id, status: "pending" },
    };
  } catch (err) {
    return proposalErrorResult(err);
  }
}

// ── brain_proposals (PRP-05) ────────────────────────────────────────────

const STATUSES = ["pending", "accepted", "accepted_edited", "rejected"] as const;

export const brainProposalsSchema = {
  status: z.enum(STATUSES).optional().describe("Only proposals in this state. Default: all."),
};

function summarize(e: ProposalEntry, withAuthor: boolean) {
  const p = e.proposal;
  return {
    id: p.id,
    type: p.type,
    target:
      p.target.kind === "profile"
        ? p.target.profile
        : p.target.kind === "fact"
          ? p.target.subject
          : p.target.name,
    status: statusOf(e),
    created_at: p.createdAt,
    ...(e.decision ? { decided_at: e.decision.decidedAt, outcome: e.decision.outcome } : {}),
    ...(withAuthor ? { author: p.author.label } : {}),
  };
}

export async function handleBrainProposals(args: {
  status?: ProposalStatus | undefined;
}): Promise<ToolResult> {
  const meta = getCallerMeta();
  // A full device sees every proposal; any other only its own.
  const all = !meta || meta.access === "full";
  const own = callerAuthor().deviceId;
  let entries: ProposalEntry[];
  try {
    entries = await listProposalEntries();
  } catch (err) {
    return proposalErrorResult(
      new ProposalError(`The proposal queue is unavailable (${toMsg(err)}).`, "store_unavailable")
    );
  }
  const shown = entries
    .filter((e) => all || e.proposal.author.deviceId === own)
    .filter((e) => !args.status || statusOf(e) === args.status)
    .reverse()
    .map((e) => summarize(e, all));
  const counts: Record<string, number> = {};
  for (const s of shown) counts[s.status] = (counts[s.status] ?? 0) + 1;
  const lines = [
    shown.length === 0
      ? "No proposals."
      : `${shown.length} proposal${shown.length === 1 ? "" : "s"}${all ? "" : " from this client"}: ${Object.entries(
          counts
        )
          .map(([k, n]) => `${n} ${k}`)
          .join(", ")}.`,
    ...shown.map(
      (s) =>
        `- ${s.id} · ${s.type} ${s.target} · ${s.status}${"outcome" in s && s.outcome ? ` · ${s.outcome}` : ""}`
    ),
  ];
  if (shown.some((s) => s.status === "pending")) {
    lines.push("", "Pending proposals wait for the owner in the Inbox of their dashboard.");
  }
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: { scope: all ? "all" : "own", proposals: shown },
  };
}
