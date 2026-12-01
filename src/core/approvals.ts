/**
 * TRU-04 (Kebab House phase 1) — out-of-band approval of outgoing actions.
 *
 * A `confirm: true` flag can be set by the model itself, so it proves
 * nothing about the user's intent (a prompt-injected model approves its own
 * sends). In `link` mode a write tool instead:
 *
 *   1. stores the EXACT payload it would execute under a random preview id
 *      (tenant-scoped KV, 15 min TTL) and returns a signed approval link;
 *   2. the user opens `/approve/<id>` (admin auth) and approves or rejects;
 *   3. the tool's next call with `preview_id` executes the STORED payload —
 *      never arguments supplied by the model on that call — exactly once.
 *
 * This module is the transport-agnostic store + link signer. The tool-side
 * gate is `src/core/approval-gate.ts` (Gmail, Google Chat, Slack), with the
 * Unipile wrappers in `src/connectors/unipile/lib/approval-gate.ts`.
 *
 * Record lifecycle:  pending ──approve──▶ approved ──consume──▶ consumed
 *                       └─────reject (deleted)──┘
 * Consumption is guarded by a separate SETNX marker so two concurrent
 * executions of the same approved preview cannot both win. A reject also
 * leaves a short-lived `approvals:rejected:<id>` marker: an approval that
 * races it (e.g. answered in the AI client while the owner rejects in the
 * Inbox) is a compare-and-set that fails once the record changed, and
 * neither `decide("approve")` nor `consume` proceed while the marker exists
 * — a rejected preview cannot be brought back.
 *
 * AGT-02: a preview records the stable id of the device that asked for it
 * (`requesterDeviceId`); only that device may consume it (checked by
 * src/core/approval-gate.ts). Its lifetime is the device's
 * `approvalTtlSeconds` when it has one.
 *
 * AGT-07 (spec §7.6): every preview also has a METADATA entry in the ROOT
 * namespace, `approvals:index:<id>` — tool, device, tenant, dates, status,
 * never the message text — kept 30 days after its expiry. Rejecting a
 * preview deletes the record (and its text) but only updates the index, so
 * the trace stays. Each transition is an event of the device's audit.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getConfig } from "./config-facade";
import { getKVStore, kvScanAll, type KVStore } from "./kv-store";
import { getContextKVStore, getCurrentTenantId } from "./request-context";
import { getSigningSecret } from "./signing-secret";
import { recordAuditEvent, writeAuditEvent } from "./audit";

export type ApprovalMode = "link" | "confirm";

/** Lifetime of a preview, approved or not. */
export const APPROVAL_TTL_SECONDS = 15 * 60;

/** Domain separation: an approval signature can never validate another HMAC use. */
const SIGNATURE_DOMAIN = "kebab-approval-link:v1";

const KEY_PREFIX = "approvals:";
const CONSUMED_PREFIX = "approvals:consumed:";
const REJECTED_PREFIX = "approvals:rejected:";

const ID_RE = /^[a-f0-9]{32}$/;
const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * `KEBAB_APPROVAL_MODE`: `link` (default) requires out-of-band approval;
 * `confirm` restores the pre-phase-1 behaviour (the model's `confirm: true`
 * is enough). Any other value falls back to the safe default.
 */
export function getApprovalMode(): ApprovalMode {
  const raw = getConfig("KEBAB_APPROVAL_MODE")?.trim().toLowerCase();
  return raw === "confirm" ? "confirm" : "link";
}

/** What the user is shown before approving. */
export interface ApprovalSummary {
  /** Account the action is sent from (provider account id). */
  account: string | null;
  /** Human-readable target: person, chat, phone, post, invitation… */
  recipient: string;
  /** Exact text that will be sent or published, when there is one. */
  text: string | null;
  /** Everything else that matters (channel, subject, attachments, reaction…). */
  details: Record<string, unknown>;
}

export type ApprovalStatus = "pending" | "approved" | "consumed";

export interface ApprovalRecord {
  id: string;
  /** Tool that created the preview; only that tool may consume it. */
  tool: string;
  status: ApprovalStatus;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
  consumedAt?: number;
  /** Device label / token id of the MCP caller, for display. */
  requestedBy: string | null;
  /**
   * AGT-02: stable id of the device that asked (deviceId, else its token
   * id). Only that device may consume the preview. Absent / `null` for a
   * preview made without an MCP caller (loopback, server code).
   */
  requesterDeviceId?: string | null;
  summary: ApprovalSummary;
  /** Opaque, tool-defined payload executed once approved. */
  payload: Record<string, unknown>;
}

export function isApprovalId(id: unknown): id is string {
  return typeof id === "string" && ID_RE.test(id);
}

function recordKey(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

function remainingTtl(rec: ApprovalRecord): number {
  return Math.max(1, Math.ceil((rec.expiresAt - Date.now()) / 1000));
}

function parseRecord(raw: string | null): ApprovalRecord | null {
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw) as ApprovalRecord;
    if (!rec || typeof rec !== "object" || !isApprovalId(rec.id)) return null;
    return rec;
  } catch {
    return null;
  }
}

// ── link signing ─────────────────────────────────────────────────────

function signatureFor(secret: string, id: string, tenantId: string | null): string {
  return createHmac("sha256", secret)
    .update(`${SIGNATURE_DOMAIN}\n${tenantId ?? ""}\n${id}`)
    .digest("hex");
}

export async function signApproval(id: string, tenantId: string | null): Promise<string> {
  return signatureFor(await getSigningSecret(), id, tenantId);
}

export async function verifyApprovalSignature(
  id: string,
  tenantId: string | null,
  sig: string | null | undefined
): Promise<boolean> {
  if (!isApprovalId(id) || typeof sig !== "string" || !/^[a-f0-9]{64}$/.test(sig)) return false;
  if (tenantId !== null && !TENANT_RE.test(tenantId)) return false;
  let expected: string;
  try {
    expected = signatureFor(await getSigningSecret(), id, tenantId);
  } catch {
    return false;
  }
  return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
}

/**
 * Public origin used to build absolute approval links. Tool handlers do not
 * see the HTTP request, so the origin comes from configuration:
 * `KEBAB_PUBLIC_URL` → Vercel production domain → Vercel deployment URL →
 * `http://localhost:<PORT|3000>`.
 */
export function getPublicOrigin(): string {
  const explicit = getConfig("KEBAB_PUBLIC_URL")?.trim();
  if (explicit) {
    try {
      return new URL(explicit).origin;
    } catch {
      // fall through to platform defaults
    }
  }
  const prod = getConfig("VERCEL_PROJECT_PRODUCTION_URL")?.trim();
  if (prod && getConfig("VERCEL_ENV") === "production") return `https://${prod}`;
  const vercelUrl = getConfig("VERCEL_URL")?.trim();
  if (vercelUrl) return `https://${vercelUrl}`;
  return `http://localhost:${getConfig("PORT")?.trim() || "3000"}`;
}

/** Absolute, signed approval link for a preview of the current tenant. */
export async function buildApprovalUrl(
  id: string,
  tenantId: string | null = getCurrentTenantId()
): Promise<string> {
  const sig = await signApproval(id, tenantId);
  const url = new URL(`/approve/${id}`, getPublicOrigin());
  url.searchParams.set("sig", sig);
  if (tenantId) url.searchParams.set("t", tenantId);
  return url.toString();
}

// ── store ────────────────────────────────────────────────────────────

// ── index (AGT-07): metadata only, root namespace ────────────────────

export const APPROVAL_INDEX_PREFIX = "approvals:index:";
/** An index entry outlives its preview by 30 days. */
export const APPROVAL_INDEX_RETENTION_SECONDS = 30 * 24 * 3600;

export type ApprovalIndexStatus = ApprovalStatus | "rejected" | "expired";

/** What the Approvals tab knows about a preview. Never the message text. */
export interface ApprovalIndexEntry {
  id: string;
  tool: string;
  /** Stable device id of the requester, `null` without an MCP caller. */
  deviceId: string | null;
  /** Device label (display). */
  requestedBy: string | null;
  /** Tenant namespace of the preview record (`null` = root). */
  tenant: string | null;
  status: ApprovalIndexStatus;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
  consumedAt?: number;
  /**
   * Profiles v3 (review): the requester's profile name and the client it
   * said it was (clientInfo / User-Agent), when known at request time.
   * Display only; absent on entries made before.
   */
  profileName?: string | null;
  clientName?: string | null;
  /** In-client approval: the decision was made in the AI client ("in client"), not the Inbox. */
  decidedVia?: string;
}

function indexKey(id: string): string {
  return `${APPROVAL_INDEX_PREFIX}${id}`;
}

function indexTtl(entry: ApprovalIndexEntry, now = Date.now()): number {
  return Math.max(60, Math.ceil((entry.expiresAt - now) / 1000) + APPROVAL_INDEX_RETENTION_SECONDS);
}

function parseIndex(raw: string | null): ApprovalIndexEntry | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ApprovalIndexEntry>;
    if (!isApprovalId(v.id) || typeof v.tool !== "string" || typeof v.status !== "string") {
      return null;
    }
    if (typeof v.createdAt !== "number" || typeof v.expiresAt !== "number") return null;
    return v as ApprovalIndexEntry;
  } catch {
    return null;
  }
}

async function writeIndex(entry: ApprovalIndexEntry, kv: KVStore = getKVStore()): Promise<void> {
  await kv.set(indexKey(entry.id), JSON.stringify(entry), indexTtl(entry));
}

/**
 * Move an index entry to a new status and record the audit event. Best
 * effort (never throws): the record itself is the source of truth for
 * executing a preview, the index is the trace.
 */
async function transitionIndex(
  id: string,
  patch: Partial<ApprovalIndexEntry> & { status: ApprovalIndexStatus },
  audit: string,
  channel?: string
): Promise<void> {
  try {
    const kv = getKVStore();
    const cur = parseIndex(await kv.get(indexKey(id)));
    if (!cur) return;
    const next: ApprovalIndexEntry = { ...cur, ...patch };
    await writeIndex(next, kv);
    if (next.deviceId) {
      recordAuditEvent({
        deviceId: next.deviceId,
        kind: "approval",
        tool: next.tool,
        outcome: audit,
        target: `preview:${id}`,
        ...(channel ? { channel } : {}),
      });
    }
  } catch {
    // silent-swallow-ok: the trace is best effort once the preview exists.
  }
}

/**
 * The approval index, newest first. A pending preview past its expiry is
 * marked `expired` (once, with its audit event). Entries past the 30-day
 * retention are dropped.
 */
export async function listApprovalIndex(
  opts: { now?: number; kv?: KVStore } = {}
): Promise<ApprovalIndexEntry[]> {
  const kv = opts.kv ?? getKVStore();
  const now = opts.now ?? Date.now();
  const keys = (await kvScanAll(kv, `${APPROVAL_INDEX_PREFIX}*`)).filter((k) =>
    isApprovalId(k.slice(k.lastIndexOf(":") + 1))
  );
  const raws = kv.mget ? await kv.mget(keys) : await Promise.all(keys.map((k) => kv.get(k)));
  const out: ApprovalIndexEntry[] = [];
  for (let i = 0; i < keys.length; i++) {
    const e = parseIndex(raws[i] ?? null);
    if (!e) continue;
    if (now - e.expiresAt > APPROVAL_INDEX_RETENTION_SECONDS * 1000) {
      await kv.delete(keys[i]!).catch(() => undefined);
      continue;
    }
    if ((e.status === "pending" || e.status === "approved") && e.expiresAt <= now) {
      const expired: ApprovalIndexEntry = { ...e, status: "expired" };
      await writeIndex(expired, kv).catch(() => undefined);
      if (e.deviceId) {
        recordAuditEvent({
          deviceId: e.deviceId,
          kind: "approval",
          tool: e.tool,
          outcome: "expired",
          target: `preview:${e.id}`,
        });
      }
      out.push(expired);
      continue;
    }
    out.push(e);
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getApprovalIndexEntry(id: string): Promise<ApprovalIndexEntry | null> {
  if (!isApprovalId(id)) return null;
  return parseIndex(await getKVStore().get(indexKey(id)));
}

// ── store ────────────────────────────────────────────────────────────

export async function createPreview(input: {
  tool: string;
  summary: ApprovalSummary;
  payload: Record<string, unknown>;
  requestedBy?: string | null;
  /** AGT-02: stable id of the requesting device (only it may consume). */
  requesterDeviceId?: string | null;
  /** Display only (Inbox): the requester's profile and client names. */
  profileName?: string | null;
  clientName?: string | null;
  ttlSeconds?: number;
  /**
   * AGT-07: the trace (index entry + audit event) must be written, or the
   * preview is not created. Set for `assist` devices (§7.5 rule 1); for the
   * other callers the trace is best effort.
   */
  traceRequired?: boolean;
}): Promise<ApprovalRecord> {
  const now = Date.now();
  const ttl = input.ttlSeconds ?? APPROVAL_TTL_SECONDS;
  const rec: ApprovalRecord = {
    id: randomBytes(16).toString("hex"),
    tool: input.tool,
    status: "pending",
    createdAt: now,
    expiresAt: now + ttl * 1000,
    requestedBy: input.requestedBy ?? null,
    ...(input.requesterDeviceId ? { requesterDeviceId: input.requesterDeviceId } : {}),
    summary: input.summary,
    payload: input.payload,
  };
  const entry: ApprovalIndexEntry = {
    id: rec.id,
    tool: rec.tool,
    deviceId: input.requesterDeviceId ?? null,
    requestedBy: rec.requestedBy,
    tenant: getCurrentTenantId(),
    status: "pending",
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    ...(input.profileName ? { profileName: input.profileName } : {}),
    ...(input.clientName ? { clientName: input.clientName } : {}),
  };
  const trace = async () => {
    await writeIndex(entry);
    if (entry.deviceId) {
      await writeAuditEvent({
        deviceId: entry.deviceId,
        kind: "approval",
        tool: rec.tool,
        outcome: "created",
        target: `preview:${rec.id}`,
      });
    }
  };
  if (input.traceRequired) {
    await trace();
  } else {
    // silent-swallow-ok: best-effort trace for callers outside `assist`.
    await trace().catch(() => undefined);
  }
  await getContextKVStore().set(recordKey(rec.id), JSON.stringify(rec), ttl);
  return rec;
}

/**
 * Read a preview. Expired records read as `null` (the filesystem KV used in
 * dev ignores TTLs, so expiry is always checked explicitly).
 */
export async function getPreview(id: string): Promise<ApprovalRecord | null> {
  if (!isApprovalId(id)) return null;
  const rec = parseRecord(await getContextKVStore().get(recordKey(id)));
  if (!rec) return null;
  if (rec.expiresAt <= Date.now()) return null;
  return rec;
}

export type DecideResult =
  | { ok: true; record: ApprovalRecord | null }
  | { ok: false; reason: "not_found" | "already_consumed" | "rejected" };

function rejectedKey(id: string): string {
  return `${REJECTED_PREFIX}${id}`;
}

async function wasRejected(kv: KVStore, id: string): Promise<boolean> {
  return (await kv.get(rejectedKey(id))) !== null;
}

function liveRecord(raw: string | null): ApprovalRecord | null {
  const rec = parseRecord(raw);
  return rec && rec.expiresAt > Date.now() ? rec : null;
}

/**
 * Record the user's decision. `approve` marks a pending preview approved
 * (idempotent) with a compare-and-set on the record as it was read: it
 * fails when the record changed meanwhile, and a rejected preview is never
 * approved again. `reject` first leaves the rejected marker, then deletes
 * the record (and its text) and marks its index entry rejected — the trace
 * stays (AGT-07). A consumed preview cannot be changed. `channel` names
 * where the decision was made when it is not the Inbox or the approval
 * page ("in client"): kept on the index entry and the audit event.
 */
export async function decide(
  id: string,
  decision: "approve" | "reject",
  opts: { channel?: string } = {}
): Promise<DecideResult> {
  const via = opts.channel ? { decidedVia: opts.channel } : {};
  if (!isApprovalId(id)) return { ok: false, reason: "not_found" };
  const kv = getContextKVStore();
  const raw = await kv.get(recordKey(id));
  const rec = liveRecord(raw);
  if (!rec) return { ok: false, reason: "not_found" };
  if (rec.status === "consumed") return { ok: false, reason: "already_consumed" };
  if (decision === "reject") {
    // The marker first: an approval or a consumption racing this reject sees it.
    await kv.set(rejectedKey(id), JSON.stringify({ at: Date.now() }), remainingTtl(rec) + 60);
    await kv.delete(recordKey(id));
    await transitionIndex(
      id,
      { status: "rejected", decidedAt: Date.now(), ...via },
      "rejected",
      opts.channel
    );
    return { ok: true, record: null };
  }
  if (await wasRejected(kv, id)) return { ok: false, reason: "rejected" };
  if (rec.status === "approved") return { ok: true, record: rec };
  const next: ApprovalRecord = { ...rec, status: "approved", decidedAt: Date.now() };
  const nextRaw = JSON.stringify(next);
  let written: boolean;
  if (typeof kv.compareAndSet === "function") {
    written = await kv.compareAndSet(recordKey(id), raw!, nextRaw, remainingTtl(next));
  } else {
    // No atomic compare-and-set: re-read right before the write; the
    // rejected marker (checked again below and by `consume`) closes the gap.
    written = (await kv.get(recordKey(id))) === raw;
    if (written) await kv.set(recordKey(id), nextRaw, remainingTtl(next));
  }
  if (!written) {
    // Changed meanwhile: rejected (deleted), consumed, or approved by a
    // concurrent decision (that one is fine — approve is idempotent).
    const fresh = liveRecord(await kv.get(recordKey(id)));
    if (fresh?.status === "approved" && !(await wasRejected(kv, id))) {
      return { ok: true, record: fresh };
    }
    if (fresh?.status === "consumed") return { ok: false, reason: "already_consumed" };
    return { ok: false, reason: (await wasRejected(kv, id)) ? "rejected" : "not_found" };
  }
  if (await wasRejected(kv, id)) {
    // A reject landed between our read and our write: it wins.
    await kv.delete(recordKey(id));
    return { ok: false, reason: "rejected" };
  }
  await transitionIndex(
    id,
    { status: "approved", decidedAt: next.decidedAt!, ...via },
    "approved",
    opts.channel
  );
  return { ok: true, record: next };
}

export type ConsumeResult =
  | { ok: true; record: ApprovalRecord }
  | {
      ok: false;
      reason: "not_found" | "tool_mismatch" | "pending" | "already_consumed";
      record?: ApprovalRecord;
    };

/**
 * Atomically take an approved preview for execution. Single use: the first
 * caller wins the SETNX marker, every later call gets `already_consumed`.
 * A preview with a rejected marker is never taken (`not_found`).
 */
export async function consume(id: string, tool: string): Promise<ConsumeResult> {
  const rec = await getPreview(id);
  if (!rec) return { ok: false, reason: "not_found" };
  if (rec.tool !== tool) return { ok: false, reason: "tool_mismatch" };
  if (rec.status === "consumed") return { ok: false, reason: "already_consumed", record: rec };
  if (rec.status !== "approved") return { ok: false, reason: "pending", record: rec };

  const kv = getContextKVStore();
  if (await wasRejected(kv, id)) return { ok: false, reason: "not_found" };
  const marker = `${CONSUMED_PREFIX}${id}`;
  const value = JSON.stringify({ at: Date.now() });
  const ttlSeconds = remainingTtl(rec) + 60;
  if (typeof kv.setIfNotExists === "function") {
    const res = await kv.setIfNotExists(marker, value, { ttlSeconds });
    if (!res.ok) return { ok: false, reason: "already_consumed", record: rec };
  } else {
    if (await kv.get(marker)) return { ok: false, reason: "already_consumed", record: rec };
    await kv.set(marker, value, ttlSeconds);
  }

  // Re-read: a reject that landed between the first read and the claim wins.
  const fresh = await getPreview(id);
  if (!fresh || fresh.status !== "approved" || (await wasRejected(kv, id))) {
    return { ok: false, reason: "not_found" };
  }
  const consumed: ApprovalRecord = { ...fresh, status: "consumed", consumedAt: Date.now() };
  // Keep only a tombstone (replays read "already used"): the message text
  // does not outlive its execution in KV.
  const tombstone: ApprovalRecord = {
    ...consumed,
    summary: { account: fresh.summary.account, recipient: "", text: null, details: {} },
    payload: {},
  };
  await kv.set(recordKey(id), JSON.stringify(tombstone), remainingTtl(consumed));
  await transitionIndex(id, { status: "consumed", consumedAt: consumed.consumedAt! }, "consumed");
  return { ok: true, record: consumed };
}
