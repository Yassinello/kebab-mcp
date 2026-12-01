/**
 * PRP-01 (personal brain spec §7.6, §8 lot B) — the brain proposal queue.
 *
 * An unattended agent never changes the profile or a skill by itself: it
 * PROPOSES a change, and the owner accepts, edits or rejects it in the
 * dashboard (Inbox). This is its own store, not a layer over the
 * 15-minute approval previews.
 *
 * Storage (ROOT namespace — `getKVStore()`, never the tenant store, so a
 * tenant header can neither hide nor reset the queue of a device):
 *
 *   proposals:<id>            the proposal, IMMUTABLE once written
 *   proposals:<id>:decision   the decision, written once
 *   proposals:<id>:lock       short lock while a decision is applied
 *   budget:<deviceId>:<YYYY-MM-DD UTC>:proposals   daily counter (48 h,
 *                                                  src/core/budgets.ts)
 *
 * Retention: a pending proposal is kept until it is decided; a decided one
 * (and its decision) 30 days. Caps: 50 pending per device, 200 per
 * instance. Above: refused, never a silent deletion.
 *
 * "What is shown is what is applied": accepting sends back the payload
 * digest and the base digest the owner saw. The server compares them, then
 * re-reads the target: if it changed since the proposal, it is a conflict
 * and nothing is written.
 *
 * Types: `profile`, `skill` and `fact` (lot C, MEM-02: a fact for a
 * `Memory/` note, proposed by `memory_remember` at `assist`). A type is a
 * handler in `brain-proposal-targets.ts` plus an entry in PROPOSAL_TYPES.
 *
 * Creation and decision go through `recordProposalEvent()`: one structured
 * line without any content, and an event of the device audit (src/core/audit.ts).
 */
import { createHash, randomBytes } from "node:crypto";
import { getKVStore, kvScanAll, type KVStore } from "./kv-store";
import { getLogger } from "./logging";
import { toMsg } from "./error-utils";
import { recordAuditEvent } from "./audit";
import {
  budgetKey as deviceBudgetKey,
  budgetLimitFor,
  consumeBudget as consumeDeviceBudget,
  utcDay as budgetUtcDay,
} from "./budgets";

const log = getLogger("BRAIN:proposals");

/** The proposal types this version applies. */
export const PROPOSAL_TYPES = ["profile", "skill", "fact"] as const;
export type ProposalType = (typeof PROPOSAL_TYPES)[number];

export const MAX_PENDING_PER_DEVICE = 50;
export const MAX_PENDING_PER_INSTANCE = 200;
export const DECIDED_RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const MAX_SOURCE_CHARS = 500;
const LOCK_TTL_SECONDS = 60;

const KEY_PREFIX = "proposals:";
const ID_RE = /^prp_[0-9a-f]{16}$/;

export interface ProposalAuthor {
  /** Stable device id (survives rotation); the token id when unset. */
  deviceId: string;
  label: string;
}

export interface ProfileTarget {
  kind: "profile";
  /** Profile name (`default` or a hat). */
  profile: string;
  /** Where the profile lived when the proposal was made. */
  storage: "inline" | "vault";
  /** Vault path of the profile note (vault storage only). */
  path?: string;
  /** Tenant namespace of the profile (`null` = root). */
  tenant: string | null;
}

export interface SkillTarget {
  kind: "skill";
  /** Agent Skills name (`meeting-prep`). */
  name: string;
  /** Existing skill id, `null` when the proposal creates the skill. */
  skillId: string | null;
  tenant: string | null;
  /**
   * B-06 (2026-11 audit): a new version of a REMOTE skill, fetched from
   * this URL. Accepting it replaces the skill's reviewed content; until
   * then the skill keeps serving the version the owner accepted.
   */
  remoteUrl?: string;
}

/** MEM-02 (lot C): one fact of a `Memory/<slug>.md` note. */
export interface FactTarget {
  kind: "fact";
  /** The subject (the note's title). */
  subject: string;
  /** Vault path of the note (created on acceptance when absent). */
  path: string;
  /** Id of the fact this one replaces; `null` = an addition. */
  replaces: string | null;
  tenant: string | null;
}

export type ProposalTarget = ProfileTarget | SkillTarget | FactTarget;

export interface ProfilePayload {
  mode: "append" | "replace";
  /** What the agent sent. */
  content: string;
  /** The whole profile once applied (what the owner sees and accepts). */
  text: string;
}

export interface SkillArgumentSpec {
  name: string;
  description: string;
  required: boolean;
}

export interface SkillPayload {
  name: string;
  description: string;
  tags: string[];
  arguments: SkillArgumentSpec[];
  /** Instructions (SKILL.md body). */
  body: string;
  /** The SKILL.md exactly as proposed (frontmatter + body). */
  skillMd: string;
  /** Bundled files, replacing the current ones; `null` = keep them. */
  files: Record<string, string> | null;
}

export interface FactPayload {
  subject: string;
  /** The fact, one line. */
  fact: string;
  category: string;
  tags: string[];
  /** Where it comes from (also written in the line's context). */
  source: string;
  /** YYYY-MM-DD, the date written in the line. */
  date: string;
  /** The observation line as it will be written. */
  line: string;
  /** The line replaced (replacement only), as it was when proposed. */
  replacedLine?: string;
}

interface ProposalOf<T extends ProposalType, Target, Payload> {
  id: string;
  type: T;
  author: ProposalAuthor;
  /** Where the agent says this comes from — claimed by the agent, never verified. */
  source: string;
  target: Target;
  payload: Payload;
  payloadDigest: string;
  /** Digest of the target when the proposal was made. */
  base: string;
  createdAt: string;
}

export type ProfileProposal = ProposalOf<"profile", ProfileTarget, ProfilePayload>;
export type SkillProposal = ProposalOf<"skill", SkillTarget, SkillPayload>;
export type FactProposal = ProposalOf<"fact", FactTarget, FactPayload>;
export type Proposal = ProfileProposal | SkillProposal | FactProposal;

export type DecisionStatus = "accepted" | "accepted_edited" | "rejected";
export type ProposalStatus = "pending" | DecisionStatus;

export interface ProposalDecision {
  status: DecisionStatus;
  decidedAt: string;
  /** Accepted with an edit: the text applied instead of the proposed one. */
  appliedText?: string;
  /** One line saying what happened (no content). */
  outcome: string;
}

export interface ProposalEntry {
  proposal: Proposal;
  decision: ProposalDecision | null;
}

export type ProposalErrorCode =
  | "invalid_type"
  | "empty_source"
  | "device_cap"
  | "instance_cap"
  | "budget"
  | "budget_unavailable"
  | "store_unavailable";

export class ProposalError extends Error {
  constructor(
    message: string,
    readonly code: ProposalErrorCode
  ) {
    super(message);
    this.name = "ProposalError";
  }
}

// ── Digests ─────────────────────────────────────────────────────────────

/** JSON with sorted object keys, so equal values always hash the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function digestOf(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

/** Base digest of a target that does not exist yet. */
export const ABSENT_BASE = digestOf({ absent: true });

// ── Audit hook ──────────────────────────────────────────────────────────

export interface ProposalEvent {
  event: "created" | "decided" | "refused" | "conflict";
  id?: string;
  type: ProposalType | string;
  deviceId: string;
  /** Target without content: profile name or skill name. */
  target?: string;
  status?: ProposalStatus;
  reason?: string;
}

/**
 * The single place proposal events are recorded: a structured log line and
 * an event of the device's audit (AGT-07, best effort). Never carries
 * content — the target is a profile or skill name, the id a proposal id.
 */
export function recordProposalEvent(e: ProposalEvent): void {
  try {
    log.info("proposal", { ...e, at: new Date().toISOString() });
    recordAuditEvent({
      deviceId: e.deviceId,
      kind: "proposal",
      outcome: e.event,
      ...(e.id !== undefined || e.target !== undefined
        ? { target: [e.id, e.target].filter(Boolean).join(" ") }
        : {}),
      ...(e.reason !== undefined || e.status !== undefined ? { reason: e.reason ?? e.status } : {}),
    });
  } catch {
    // Logging must never fail a proposal.
  }
}

export function targetLabel(target: ProposalTarget): string {
  if (target.kind === "profile") return `profile:${target.profile}`;
  if (target.kind === "fact") return `fact:${target.path}`;
  return `skill:${target.name}`;
}

// ── Keys and parsing ────────────────────────────────────────────────────

export function isProposalId(id: unknown): id is string {
  return typeof id === "string" && ID_RE.test(id);
}

const proposalKey = (id: string) => `${KEY_PREFIX}${id}`;
const decisionKey = (id: string) => `${KEY_PREFIX}${id}:decision`;
const lockKey = (id: string) => `${KEY_PREFIX}${id}:lock`;

function parseProposal(raw: string | null): Proposal | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Proposal>;
    if (!isProposalId(v.id) || !(PROPOSAL_TYPES as readonly string[]).includes(v.type ?? "")) {
      return null;
    }
    if (!v.author || typeof v.author.deviceId !== "string") return null;
    if (typeof v.payloadDigest !== "string" || typeof v.base !== "string") return null;
    if (!v.target || !v.payload || typeof v.createdAt !== "string") return null;
    return v as Proposal;
  } catch {
    return null;
  }
}

function parseDecision(raw: string | null): ProposalDecision | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ProposalDecision>;
    if (v.status !== "accepted" && v.status !== "accepted_edited" && v.status !== "rejected") {
      return null;
    }
    if (typeof v.decidedAt !== "string") return null;
    return v as ProposalDecision;
  } catch {
    return null;
  }
}

function store(): KVStore {
  return getKVStore();
}

async function getMany(kv: KVStore, keys: string[]): Promise<(string | null)[]> {
  if (keys.length === 0) return [];
  if (kv.mget) return kv.mget(keys);
  return Promise.all(keys.map((k) => kv.get(k)));
}

/** Every proposal with its decision, oldest first. Applies the retention. */
export async function listProposalEntries(now: Date = new Date()): Promise<ProposalEntry[]> {
  const kv = store();
  const keys = (await kvScanAll(kv, `${KEY_PREFIX}*`)).filter((k) => {
    const rest = k.slice(k.indexOf(KEY_PREFIX) + KEY_PREFIX.length);
    return ID_RE.test(rest);
  });
  const ids = keys.map((k) => k.slice(k.indexOf(KEY_PREFIX) + KEY_PREFIX.length));
  const [rawProposals, rawDecisions] = await Promise.all([
    getMany(
      kv,
      ids.map((id) => proposalKey(id))
    ),
    getMany(
      kv,
      ids.map((id) => decisionKey(id))
    ),
  ]);
  const out: ProposalEntry[] = [];
  const expired: string[] = [];
  ids.forEach((id, i) => {
    const proposal = parseProposal(rawProposals[i] ?? null);
    if (!proposal) return;
    const decision = parseDecision(rawDecisions[i] ?? null);
    if (
      decision &&
      now.getTime() - Date.parse(decision.decidedAt) > DECIDED_RETENTION_SECONDS * 1000
    ) {
      expired.push(id);
      return;
    }
    out.push({ proposal, decision });
  });
  // Lazy retention, in addition to the TTL set at decision time (the
  // filesystem backend of a long-lived process may not have swept yet).
  for (const id of expired) {
    try {
      await kv.delete(proposalKey(id));
      await kv.delete(decisionKey(id));
    } catch {
      // best effort: retried on the next listing
    }
  }
  return out.sort((a, b) => a.proposal.createdAt.localeCompare(b.proposal.createdAt));
}

export async function getProposalEntry(id: string): Promise<ProposalEntry | null> {
  if (!isProposalId(id)) return null;
  const kv = store();
  const [p, d] = await Promise.all([kv.get(proposalKey(id)), kv.get(decisionKey(id))]);
  const proposal = parseProposal(p);
  if (!proposal) return null;
  return { proposal, decision: parseDecision(d) };
}

export function statusOf(entry: ProposalEntry): ProposalStatus {
  return entry.decision?.status ?? "pending";
}

// ── Budget ──────────────────────────────────────────────────────────────

// AGT-06b: the counter is the `proposals` kind of src/core/budgets.ts (same
// key, same 48 h TTL, same fail-closed rule); these wrappers keep the
// Date-based signatures of lot B.

export function utcDay(now: Date = new Date()): string {
  return budgetUtcDay(now.getTime());
}

export function budgetKey(deviceId: string, now: Date = new Date()): string {
  return deviceBudgetKey(deviceId, "proposals", now.getTime());
}

export interface ProposalBudget {
  /** Daily ceiling; `null` = none. */
  limit: number | null;
  /** Refuse when the counter cannot be read or written (`assist`). */
  failClosed: boolean;
}

/**
 * The proposal budget of the calling device (spec §7.4): its `budgets.proposals`
 * ceiling, else 100 a day for `assist` and none at the other levels. For
 * `assist`, an unreadable device entry fails closed.
 */
export async function proposalBudgetFor(caller: {
  tokenId: string | null;
  access: string;
}): Promise<ProposalBudget> {
  const assist = caller.access === "assist";
  // AGT-06b: no budget outside `assist` (spec §7.4).
  if (!assist) return { limit: null, failClosed: false };
  if (!caller.tokenId) {
    return { limit: budgetLimitFor(caller.access, null, "proposals"), failClosed: true };
  }
  try {
    const { readDeviceState } = await import("./devices");
    const state = await readDeviceState(caller.tokenId, store());
    const own = state.kind === "ok" ? state.entry.budgets : undefined;
    return { limit: budgetLimitFor(caller.access, own, "proposals"), failClosed: true };
  } catch (err) {
    if (assist) {
      throw new ProposalError(
        `The daily proposal budget of this client cannot be read (${toMsg(err)}), so no proposal can be made right now.`,
        "budget_unavailable"
      );
    }
    return { limit: null, failClosed: false };
  }
}

async function consumeBudget(deviceId: string, budget: ProposalBudget, now: Date): Promise<void> {
  if (budget.limit === null) return;
  const outcome = await consumeDeviceBudget({
    deviceId,
    kind: "proposals",
    limit: budget.limit,
    now: now.getTime(),
    kv: store(),
  });
  if (outcome.ok) return;
  if (outcome.reason === "unavailable") {
    if (!budget.failClosed) return;
    throw new ProposalError(
      "The daily proposal counter is unavailable, so no proposal can be made right now. Try again later.",
      "budget_unavailable"
    );
  }
  throw new ProposalError(
    `This client reached its limit of ${budget.limit} proposals today (UTC). The owner can raise it in Doggybrain → Profiles.`,
    "budget"
  );
}

// ── Create ──────────────────────────────────────────────────────────────

export interface NewProposal<P extends Proposal = Proposal> {
  type: P["type"];
  author: ProposalAuthor;
  source: string;
  target: P["target"];
  payload: P["payload"];
  base: string;
}

/**
 * Store a new proposal. Refuses (ProposalError) an unknown type, an empty
 * source, a full queue (50 pending for the device, 200 for the instance)
 * and an exhausted daily budget. Never deletes anything to make room.
 */
export async function createProposal<P extends Proposal>(
  input: NewProposal<P>,
  budget: ProposalBudget,
  now: Date = new Date()
): Promise<P> {
  const deviceId = input.author.deviceId;
  const refuse = (err: ProposalError): never => {
    recordProposalEvent({
      event: "refused",
      type: input.type,
      deviceId,
      target: targetLabel(input.target),
      reason: err.code,
    });
    throw err;
  };
  if (!(PROPOSAL_TYPES as readonly string[]).includes(input.type)) {
    refuse(new ProposalError(`Unknown proposal type "${String(input.type)}".`, "invalid_type"));
  }
  const source = (input.source ?? "").replace(/\s+/g, " ").trim();
  if (!source) {
    refuse(
      new ProposalError(
        "A proposal needs a non-empty `source`: say where this comes from (the conversation, an email, a note…).",
        "empty_source"
      )
    );
  }
  let pending: ProposalEntry[];
  try {
    pending = (await listProposalEntries(now)).filter((e) => e.decision === null);
  } catch (err) {
    return refuse(
      new ProposalError(`The proposal queue is unavailable (${toMsg(err)}).`, "store_unavailable")
    );
  }
  if (
    pending.filter((e) => e.proposal.author.deviceId === deviceId).length >= MAX_PENDING_PER_DEVICE
  ) {
    refuse(
      new ProposalError(
        `This client already has ${MAX_PENDING_PER_DEVICE} proposals waiting for the owner. Ask them to review the Inbox of Doggybrain before proposing more.`,
        "device_cap"
      )
    );
  }
  if (pending.length >= MAX_PENDING_PER_INSTANCE) {
    refuse(
      new ProposalError(
        `${MAX_PENDING_PER_INSTANCE} proposals are already waiting for the owner. Ask them to review the Inbox of Doggybrain before proposing more.`,
        "instance_cap"
      )
    );
  }
  try {
    await consumeBudget(deviceId, budget, now);
  } catch (err) {
    if (err instanceof ProposalError) refuse(err);
    throw err;
  }

  const proposal = {
    id: `prp_${randomBytes(8).toString("hex")}`,
    type: input.type,
    author: { deviceId, label: input.author.label.slice(0, 80) },
    source: source.slice(0, MAX_SOURCE_CHARS),
    target: input.target,
    payload: input.payload,
    payloadDigest: digestOf(input.payload),
    base: input.base,
    createdAt: now.toISOString(),
  } as P;
  const kv = store();
  const value = JSON.stringify(proposal);
  try {
    if (kv.setIfNotExists) {
      const r = await kv.setIfNotExists(proposalKey(proposal.id), value);
      if (!r.ok) throw new Error("id collision");
    } else {
      await kv.set(proposalKey(proposal.id), value);
    }
  } catch (err) {
    return refuse(
      new ProposalError(`The proposal could not be saved (${toMsg(err)}).`, "store_unavailable")
    );
  }
  recordProposalEvent({
    event: "created",
    id: proposal.id,
    type: proposal.type,
    deviceId,
    target: targetLabel(proposal.target),
  });
  return proposal;
}

// ── Decide ──────────────────────────────────────────────────────────────

/** What a type knows how to do with its target. */
export interface ProposalHandler {
  /** May several proposals of this type be accepted at once (no conflict)? */
  batchable: boolean;
  /** Narrows `batchable` per proposal (facts: additions only, never a replacement). */
  batchableProposal?(p: Proposal): boolean;
  /** The target as it is now: its digest and a readable form for the diff. */
  current(p: Proposal): Promise<CurrentTarget>;
  /**
   * Write the proposal (or `edited`, the owner's version of its text).
   * Called only after the base check passed. Throws on a version conflict.
   */
  apply(p: Proposal, edited: string | null): Promise<string>;
  /** The text the owner may edit before accepting. */
  editableText(p: Proposal): string;
  /** Validate the owner's edit; an error message, or null. */
  validateEdit(p: Proposal, edited: string): string | null;
}

export interface CurrentTarget {
  digest: string;
  /** Readable current state (profile text, SKILL.md), "" when absent. */
  text: string;
  /** Current bundled files (skills). */
  files?: Record<string, string>;
  /** The target cannot be compared any more (e.g. storage mode changed). */
  note?: string;
  /** Facts: the note once the proposal is applied (for the diff). */
  preview?: string;
  /** Facts: up to 5 existing facts of the same subject, nearest first. */
  facts?: { id: string; line: string }[];
}

/** Type → handler. Loaded lazily: the targets pull profiles, skills, vault. */
export async function proposalHandler(type: ProposalType): Promise<ProposalHandler> {
  const { PROPOSAL_HANDLERS } = await import("./brain-proposal-targets");
  return PROPOSAL_HANDLERS[type];
}

export interface DecideInput {
  decision: "accept" | "reject";
  /** Required to accept: the digests of what the owner saw. */
  payloadDigest?: string | undefined;
  base?: string | undefined;
  /** Accept with an edit: the text to apply instead. */
  editedText?: string | undefined;
}

export type DecideResult =
  | { ok: true; status: DecisionStatus; outcome: string }
  | {
      ok: false;
      error:
        | "not_found"
        | "already_decided"
        | "digest_mismatch"
        | "conflict"
        | "invalid_edit"
        | "busy"
        | "apply_failed";
      message: string;
      current?: CurrentTarget;
    };

async function writeDecision(p: Proposal, decision: ProposalDecision): Promise<boolean> {
  const kv = store();
  const value = JSON.stringify(decision);
  if (kv.setIfNotExists) {
    const r = await kv.setIfNotExists(decisionKey(p.id), value, {
      ttlSeconds: DECIDED_RETENTION_SECONDS,
    });
    if (!r.ok) return false;
  } else {
    if (await kv.get(decisionKey(p.id))) return false;
    await kv.set(decisionKey(p.id), value, DECIDED_RETENTION_SECONDS);
  }
  // Same bytes, now with the 30-day retention of a decided proposal.
  await kv.set(proposalKey(p.id), JSON.stringify(p), DECIDED_RETENTION_SECONDS);
  return true;
}

async function takeLock(id: string): Promise<boolean> {
  const kv = store();
  if (!kv.setIfNotExists) return true;
  const r = await kv.setIfNotExists(lockKey(id), "1", { ttlSeconds: LOCK_TTL_SECONDS });
  return r.ok;
}

/**
 * The owner's decision. Accepting checks, in order: the digests sent are
 * those of the stored proposal (what was shown is what is applied), the
 * target has not changed since the proposal (else: conflict, nothing
 * written), then applies once. Rejecting writes nothing but the decision.
 */
export async function decideProposal(
  id: string,
  input: DecideInput,
  now: Date = new Date()
): Promise<DecideResult> {
  const entry = await getProposalEntry(id);
  if (!entry) return { ok: false, error: "not_found", message: "Unknown proposal." };
  if (entry.decision) {
    return { ok: false, error: "already_decided", message: "This proposal was already decided." };
  }
  const p = entry.proposal;
  const deviceId = p.author.deviceId;

  if (input.decision === "reject") {
    const decision: ProposalDecision = {
      status: "rejected",
      decidedAt: now.toISOString(),
      outcome: "Rejected by the owner.",
    };
    if (!(await writeDecision(p, decision))) {
      return { ok: false, error: "already_decided", message: "This proposal was already decided." };
    }
    recordProposalEvent({
      event: "decided",
      id: p.id,
      type: p.type,
      deviceId,
      target: targetLabel(p.target),
      status: "rejected",
    });
    return { ok: true, status: "rejected", outcome: decision.outcome };
  }

  if (input.payloadDigest !== p.payloadDigest || input.base !== p.base) {
    return {
      ok: false,
      error: "digest_mismatch",
      message: "What was shown is not this proposal any more. Reload the Inbox and decide again.",
    };
  }
  const handler = await proposalHandler(p.type);
  const original = handler.editableText(p);
  const edited =
    input.editedText !== undefined && input.editedText !== original ? input.editedText : null;
  if (edited !== null) {
    const bad = handler.validateEdit(p, edited);
    if (bad) return { ok: false, error: "invalid_edit", message: bad };
  }
  if (!(await takeLock(p.id))) {
    return { ok: false, error: "busy", message: "This proposal is being decided right now." };
  }
  try {
    const current = await handler.current(p);
    if (current.digest !== p.base) {
      recordProposalEvent({
        event: "conflict",
        id: p.id,
        type: p.type,
        deviceId,
        target: targetLabel(p.target),
      });
      return {
        ok: false,
        error: "conflict",
        message:
          current.note ??
          "The target changed since this proposal was made. Nothing was written; compare with the current version.",
        current,
      };
    }
    let outcome: string;
    try {
      outcome = await handler.apply(p, edited);
    } catch (err) {
      const msg = toMsg(err);
      if (/version|conflict|sha|changed/i.test(msg)) {
        return {
          ok: false,
          error: "conflict",
          message: `The target changed while applying: nothing was written (${msg}).`,
          current: await handler.current(p),
        };
      }
      return { ok: false, error: "apply_failed", message: msg };
    }
    const decision: ProposalDecision = {
      status: edited !== null ? "accepted_edited" : "accepted",
      decidedAt: now.toISOString(),
      ...(edited !== null ? { appliedText: edited } : {}),
      outcome,
    };
    await writeDecision(p, decision);
    recordProposalEvent({
      event: "decided",
      id: p.id,
      type: p.type,
      deviceId,
      target: targetLabel(p.target),
      status: decision.status,
    });
    return { ok: true, status: decision.status, outcome };
  } finally {
    try {
      await store().delete(lockKey(p.id));
    } catch {
      // the lock expires by itself
    }
  }
}

export type BatchResult =
  | { ok: true; results: { id: string; result: DecideResult }[] }
  | { ok: false; error: "batch_not_allowed" | "not_found"; message: string; id?: string };

/**
 * Accept several proposals at once. Only for batchable proposals — fact
 * additions (lot C), never a fact replacement, a profile or a skill: one of
 * those in the list refuses the whole batch before anything is written.
 * Each addition is then decided on its own, with its conflict check (a
 * fact already present, or a note changed in between, writes nothing).
 */
export async function acceptBatch(
  items: { id: string; payloadDigest: string; base: string }[],
  now: Date = new Date()
): Promise<BatchResult> {
  const entries: ProposalEntry[] = [];
  for (const item of items) {
    const entry = await getProposalEntry(item.id);
    if (!entry) return { ok: false, error: "not_found", message: "Unknown proposal.", id: item.id };
    const handler = await proposalHandler(entry.proposal.type);
    if (
      !handler.batchable ||
      (handler.batchableProposal !== undefined && !handler.batchableProposal(entry.proposal))
    ) {
      return {
        ok: false,
        error: "batch_not_allowed",
        message:
          entry.proposal.type === "fact"
            ? "A fact replacement is never accepted in a batch: open it and decide it on its own."
            : `A ${entry.proposal.type} proposal is never accepted in a batch: open it and decide it on its own.`,
        id: item.id,
      };
    }
    entries.push(entry);
  }
  const results: { id: string; result: DecideResult }[] = [];
  for (const item of items) {
    results.push({
      id: item.id,
      result: await decideProposal(
        item.id,
        { decision: "accept", payloadDigest: item.payloadDigest, base: item.base },
        now
      ),
    });
  }
  return { ok: true, results };
}

// ── Stats (PRP-07) ──────────────────────────────────────────────────────

export interface ProposalStats {
  total: number;
  pending: number;
  accepted: number;
  acceptedEdited: number;
  rejected: number;
  /** Share of proposals decided (accepted, edited or rejected), 0..1; null when none. */
  processedRate: number | null;
}

export function proposalStats(entries: readonly ProposalEntry[]): ProposalStats {
  const s = { total: entries.length, pending: 0, accepted: 0, acceptedEdited: 0, rejected: 0 };
  for (const e of entries) {
    const st = statusOf(e);
    if (st === "pending") s.pending++;
    else if (st === "accepted") s.accepted++;
    else if (st === "accepted_edited") s.acceptedEdited++;
    else s.rejected++;
  }
  return { ...s, processedRate: s.total === 0 ? null : (s.total - s.pending) / s.total };
}
