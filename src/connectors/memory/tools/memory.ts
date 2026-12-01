/**
 * MEM-02, MEM-03, MEM-04 — `memory_remember`, `memory_recall`,
 * `memory_forget`.
 *
 * All three use the vault backend AS THE CALLER SEES IT
 * (`getCallerVaultBackend`, lot A2): the device's read folders limit what
 * it recalls, its write folders where it may write. They work whether the
 * `vault` connector is enabled or not, on the KV backend as on GitHub.
 *
 *   - `memory_remember` at `memory` / `full`: direct write, with the
 *     version of the note just read. At `assist`: a `fact` proposal (lot B
 *     queue) — `Memory/` is never in an assistant's write zone (§7.5 rule 7).
 *   - `memory_recall`: ranked facts of `Memory/` (search-rank.ts).
 *     Facts of a note an agent wrote (`agent:`) or that came from outside
 *     (`provenance: external`) are framed as untrusted content (§7.5 rule 6).
 *   - `memory_forget`: deletes the line of one fact (`open`: full only);
 *     the note is kept.
 */
import { z } from "zod";
import type { ToolResult } from "@/core/types";
import { getCallerMeta } from "@/core/token-scope";
import { shouldPropose } from "@/core/tool-rules";
import { getCurrentTenantId } from "@/core/request-context";
import { toMsg } from "@/core/error-utils";
import { frameText, untrustedFramingEnabled } from "@/core/untrusted-content";
import {
  ABSENT_BASE,
  ProposalError,
  createProposal,
  proposalBudgetFor,
  type FactProposal,
} from "@/core/brain-proposals";
import { factDigest } from "@/core/brain-proposal-targets";
import { getCallerVaultBackend, VaultZoneError } from "@/connectors/vault/lib/scoped";
import type { VaultBackend } from "@/connectors/vault/lib/backend";
import { callerAuthor, sourceField } from "@/connectors/context/tools/proposals";
import * as format from "../lib/format";
import { factsOf, nearbyFacts, recallFacts, type RecalledFact } from "../lib/recall";
import { findFact, findSubjectNote, loadMemoryNotes, today, type LoadedNote } from "../lib/store";

const MAX_FACT_CHARS = 500;
const MAX_SUBJECT_CHARS = 120;
const MAX_CATEGORY_CHARS = 40;
const MAX_TAGS = 10;
const NEARBY = 5;

function errorResult(code: string, message: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: code, message }) }],
    isError: true,
  };
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Vault errors a caller can act on, as tool errors; anything else is rethrown. */
function vaultError(err: unknown): ToolResult {
  if (err instanceof VaultZoneError) return errorResult("vault_zone", err.message);
  const msg = toMsg(err);
  if (/version|conflict|sha|changed|409/i.test(msg)) {
    return errorResult(
      "version_conflict",
      `The memory note changed while writing: nothing was written. Try again (${msg}).`
    );
  }
  throw err;
}

function shown(f: RecalledFact) {
  return {
    id: f.id,
    subject: f.subject,
    fact: f.fact,
    category: f.category,
    ...(f.tags.length ? { tags: f.tags } : {}),
    source: f.source,
    date: f.date,
    path: f.path,
  };
}

// ── memory_remember (MEM-02) ────────────────────────────────────────────

export const memoryRememberSchema = {
  subject: z
    .string()
    .min(1)
    .max(MAX_SUBJECT_CHARS)
    .describe(
      "Who or what the fact is about, e.g. 'Maria Dupont', 'Project Atlas', 'Me'. One note per subject."
    ),
  fact: z
    .string()
    .min(1)
    .max(MAX_FACT_CHARS)
    .describe(
      "The fact, one short self-contained sentence (e.g. 'Prefers meetings in the morning')."
    ),
  category: z
    .string()
    .min(1)
    .max(MAX_CATEGORY_CHARS)
    .describe("A one-word kind of fact, e.g. preference, role, contact, decision, date, project."),
  source: sourceField,
  tags: z
    .array(z.string().max(40))
    .max(MAX_TAGS)
    .optional()
    .describe("Optional tags, without '#'."),
  replaces: z
    .string()
    .regex(/^[0-9a-f]{8}$/)
    .optional()
    .describe(
      "Id of an existing fact this one replaces (from memory_recall), e.g. when it changed."
    ),
};

export async function handleMemoryRemember(args: {
  subject: string;
  fact: string;
  category: string;
  source: string;
  tags?: string[] | undefined;
  replaces?: string | undefined;
}): Promise<ToolResult> {
  const source = args.source.replace(/\s+/g, " ").trim();
  if (!source) {
    return errorResult(
      "empty_source",
      "A fact needs a `source`: say where it comes from (this conversation, an email, a note…)."
    );
  }
  const subject = args.subject.replace(/\s+/g, " ").trim();
  const text = format.cleanFactText(args.fact);
  const category = format.cleanCategory(args.category);
  if (!subject || !format.subjectSlug(subject)) {
    return errorResult("invalid_subject", "The subject needs at least one letter or digit.");
  }
  if (!text) return errorResult("invalid_fact", "The fact cannot be empty.");
  if (!category) return errorResult("invalid_category", "The category cannot be empty.");
  const tags = [...new Set((args.tags ?? []).map(format.cleanTag).filter(Boolean))];
  const date = today();
  const line = format.formatObservation({ category, text, tags, source, date });
  const replaces = args.replaces ?? null;

  const vault = getCallerVaultBackend({ owner: "memory" });
  // PRP-03 / Profiles v3: propose instead of writing (Asks first, or a
  // Needs approval rule for this tool).
  const assist = shouldPropose("memory_remember", getCallerMeta());

  let found: { path: string; file: LoadedNote | null };
  try {
    found = await findSubjectNote(vault, subject);
  } catch (err) {
    // An assistant that cannot read Memory/ still proposes: the owner sees
    // the note when deciding.
    if (assist && err instanceof VaultZoneError) {
      const path = format.subjectPath(subject);
      if (!path) return errorResult("invalid_subject", "The subject needs a letter or digit.");
      found = { path, file: null };
    } else {
      return vaultError(err);
    }
  }
  const content = found.file?.content ?? null;
  const facts = content === null ? [] : factsOf({ path: found.path, content });
  const note = content === null ? null : format.parseMemoryNote(content);
  const duplicate = note?.facts.find((f) => format.sameFact(f, { category, text }));
  if (duplicate && duplicate.id !== replaces) {
    return {
      content: [
        {
          type: "text",
          text: `Already known: "${duplicate.text}" (fact ${duplicate.id} in ${found.path}). Nothing was written.`,
        },
      ],
      structuredContent: {
        written: false,
        duplicate: true,
        id: duplicate.id,
        path: found.path,
        nearby: nearbyFacts(facts, text, NEARBY, duplicate.id).map(shown),
      },
    };
  }
  const replaced = replaces === null ? null : (note?.facts.find((f) => f.id === replaces) ?? null);
  if (replaces !== null && !replaced) {
    return errorResult(
      "unknown_id",
      `No fact ${replaces} on "${subject}". Find the id with memory_recall (subject: "${subject}").`
    );
  }
  const nearby = nearbyFacts(facts, text, NEARBY, replaces ?? undefined).map(shown);

  if (assist) {
    return proposeFact({
      subject,
      path: found.path,
      replaces,
      payload: {
        subject,
        fact: text,
        category,
        tags,
        source,
        date,
        line,
        ...(replaced ? { replacedLine: replaced.raw.replace(/\r$/, "") } : {}),
      },
      base: factDigest(content, { category, fact: text }, replaces, format),
      nearby,
    });
  }

  const next =
    replaces !== null
      ? format.replaceObservation(content ?? "", replaces, line, date)
      : content === null
        ? format.newMemoryNote(subject, line, date)
        : format.appendObservation(content, line, date);
  if (next === null) return errorResult("unknown_id", `No fact ${replaces} on "${subject}".`);
  try {
    await vault.write(found.path, next, {
      message: replaces ? `Replace a fact on ${subject}` : `Remember a fact on ${subject}`,
      ...(found.file ? { expectedVersion: found.file.sha } : {}),
    });
  } catch (err) {
    return vaultError(err);
  }
  const id = format.factId(line);
  const what = replaces
    ? `Replaced fact ${replaces} on "${subject}"`
    : content === null
      ? `Created ${found.path} and remembered the fact`
      : `Remembered the fact on "${subject}"`;
  return {
    content: [
      {
        type: "text",
        text:
          `${what} (fact ${id}).` +
          (nearby.length
            ? `\nNearby facts on this subject (check none contradicts it; pass replaces to update one):\n${nearby
                .map((f) => `- ${f.id} [${f.category}] ${f.fact}`)
                .join("\n")}`
            : ""),
      },
    ],
    structuredContent: {
      written: true,
      id,
      path: found.path,
      created: content === null,
      ...(replaces ? { replaced: replaces } : {}),
      nearby,
    },
  };
}

async function proposeFact(input: {
  subject: string;
  path: string;
  replaces: string | null;
  payload: FactProposal["payload"];
  base: string;
  nearby: ReturnType<typeof shown>[];
}): Promise<ToolResult> {
  const meta = getCallerMeta();
  try {
    const budget = await proposalBudgetFor({
      tokenId: meta?.tokenId ?? null,
      access: meta?.access ?? "full",
    });
    const p = await createProposal<FactProposal>(
      {
        type: "fact",
        author: callerAuthor(),
        source: input.payload.source,
        target: {
          kind: "fact",
          subject: input.subject,
          path: input.path,
          replaces: input.replaces,
          tenant: getCurrentTenantId(),
        },
        payload: input.payload,
        base: input.base || ABSENT_BASE,
      },
      budget
    );
    return {
      content: [
        {
          type: "text",
          text:
            `Proposed ${input.replaces ? `a replacement of fact ${input.replaces}` : "a new fact"} on "${input.subject}": proposal ${p.id}. ` +
            "Nothing is saved until the owner accepts it in their Doggybrain dashboard, Inbox. Tell them to open it there; do not send them a link. Follow it with brain_proposals." +
            (input.nearby.length
              ? `\nNearby facts already known:\n${input.nearby.map((f) => `- ${f.id} [${f.category}] ${f.fact}`).join("\n")}`
              : ""),
        },
      ],
      structuredContent: {
        written: false,
        proposal_id: p.id,
        status: "pending",
        nearby: input.nearby,
      },
    };
  } catch (err) {
    if (err instanceof ProposalError) return errorResult(err.code, err.message);
    throw err;
  }
}

// ── memory_recall (MEM-03) ──────────────────────────────────────────────

export const memoryRecallSchema = {
  query: z
    .string()
    .max(300)
    .optional()
    .describe("What to look for, in plain words (e.g. 'when does Maria prefer meetings')."),
  subject: z
    .string()
    .max(MAX_SUBJECT_CHARS)
    .optional()
    .describe("Only the facts of this subject. Without query: all its facts."),
  k: z.number().int().min(1).max(50).optional().describe("How many facts at most (default 10)."),
};

async function recallFrom(
  vault: VaultBackend,
  args: { query?: string | undefined; subject?: string | undefined; k?: number | undefined }
): Promise<{ facts: RecalledFact[]; truncated: boolean }> {
  const { notes, truncated } = await loadMemoryNotes(vault, args.query ?? args.subject);
  return {
    facts: recallFacts(notes, { query: args.query, subject: args.subject, k: args.k ?? 10 }),
    truncated,
  };
}

export async function handleMemoryRecall(args: {
  query?: string | undefined;
  subject?: string | undefined;
  k?: number | undefined;
}): Promise<ToolResult> {
  let facts: RecalledFact[];
  let truncated: boolean;
  try {
    ({ facts, truncated } = await recallFrom(getCallerVaultBackend(), args));
  } catch (err) {
    if (err instanceof VaultZoneError) {
      return {
        content: [
          {
            type: "text",
            text: "No facts: the Memory/ folder is outside this client's vault folders.",
          },
        ],
      };
    }
    throw err;
  }
  if (facts.length === 0) {
    const what = args.query
      ? `No fact matches "${args.query}"`
      : args.subject
        ? `No fact on "${args.subject}"`
        : "No fact remembered yet";
    return {
      content: [
        {
          type: "text",
          text: `${what}. Facts are remembered with memory_remember; other notes can be searched with vault_search.`,
        },
      ],
    };
  }
  const trusted = facts.filter((f) => !f.untrusted);
  const untrusted = facts.filter((f) => f.untrusted);
  const content: ToolResult["content"] = [];
  if (trusted.length > 0) {
    content.push({
      type: "text",
      text: json({
        count: trusted.length,
        ...(truncated ? { truncated } : {}),
        facts: trusted.map(shown),
      }),
    });
  }
  if (untrusted.length > 0) {
    // §7.5 rule 6: what an agent wrote (or what came from outside) is data.
    const body = json({
      count: untrusted.length,
      written_by_an_agent: true,
      facts: untrusted.map(shown),
    });
    content.push({
      type: "text",
      text: untrustedFramingEnabled() ? frameText(body, "memory_recall") : body,
    });
  }
  return { content };
}

// ── memory_forget (MEM-04) ──────────────────────────────────────────────

export const memoryForgetSchema = {
  id: z
    .string()
    .describe("Id of the fact to delete (8 characters, from memory_recall). The note is kept."),
};

export async function handleMemoryForget(args: { id: string }): Promise<ToolResult> {
  const id = args.id.trim().toLowerCase();
  if (!format.isFactId(id)) {
    return errorResult("invalid_id", "A fact id is 8 hexadecimal characters (from memory_recall).");
  }
  const vault = getCallerVaultBackend({ owner: "memory" });
  try {
    const hit = await findFact(vault, id);
    if (!hit) {
      return errorResult(
        "unknown_id",
        `No fact ${id} in Memory/. It may have been edited (an edited line has a new id): look it up again with memory_recall.`
      );
    }
    const next = format.removeObservation(hit.note.content, id, today());
    if (next === null) return errorResult("unknown_id", `No fact ${id} in Memory/.`);
    await vault.write(hit.note.path, next, {
      message: `Forget a fact on ${format.noteSubject(hit.note.path, format.parseMemoryNote(hit.note.content))}`,
      expectedVersion: hit.note.sha,
    });
    return {
      content: [
        {
          type: "text",
          text: `Forgot fact ${id} ("${hit.fact.text}") in ${hit.note.path}. The note itself is kept.`,
        },
      ],
      structuredContent: { deleted: true, id, path: hit.note.path },
    };
  } catch (err) {
    return vaultError(err);
  }
}
