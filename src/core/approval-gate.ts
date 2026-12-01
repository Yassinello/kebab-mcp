/**
 * TRU-04 / audit 2026-11 (A4) — out-of-band approval gate for every outgoing
 * message, shared by all connectors (Gmail, Google Chat, Slack, Unipile…).
 *
 * `KEBAB_APPROVAL_MODE=link` (default):
 *   1st call (no preview_id) → preview + `preview_id` + signed `approval_url`;
 *     the exact arguments to execute are stored server-side (core/approvals).
 *   `confirm: true` without an approved preview_id → refused, nothing sent.
 *   call with `preview_id` → if the user approved it at the link, the STORED
 *     arguments are executed once (arguments passed by the model on that call
 *     are ignored and listed back); pending / used / expired → refused.
 *   Attachments are not stored (size): they are pinned by SHA-256 and must be
 *   resent byte-identical with the preview_id, or the call is refused.
 *
 * `KEBAB_APPROVAL_MODE=confirm`: the handler is called exactly as before the
 * gate existed (preview_id is ignored).
 *
 * The connector-specific part is a `summarize` function: a read-only
 * description of what will be sent (sending account, recipients, exact
 * text) plus the arguments to store, e.g. with the account pinned.
 * Unipile keeps its own wrappers (src/connectors/unipile/lib/approval-gate.ts)
 * on top of the primitives below.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ToolResult } from "./types";
import {
  APPROVAL_TTL_SECONDS,
  buildApprovalUrl,
  consume,
  createPreview,
  decide,
  getApprovalMode,
  getPreview,
  isApprovalId,
  type ApprovalRecord,
  type ApprovalSummary,
} from "./approvals";
import { getCallerMeta, type CallerMeta } from "./token-scope";
import { toMsg } from "./error-utils";
import { budgetLimitFor, budgetRefusalText, consumeBudget } from "./budgets";
import { getCurrentTenantId } from "./request-context";
import {
  IN_CLIENT_CHANNEL,
  IN_CLIENT_INPUT_KEY,
  IN_CLIENT_WINDOW_SECONDS,
  NEVER_IN_CLIENT_TOOLS,
  approvalChannelOf,
  askInClient,
  canAskInClient,
  inClientMessage,
  inClientRetry,
  signInClientState,
  verifyInClientState,
} from "./in-client-approval";
import { inputResponse } from "@modelcontextprotocol/server";
import { oneLineJson, oneLineName } from "./proposal-text";

/**
 * AGT-02: the stable id a preview is bound to — the device id, else the
 * token id. `null` without an MCP caller (loopback, server code).
 */
export function requesterDeviceIdOf(meta: CallerMeta | null | undefined): string | null {
  return meta?.deviceId ?? meta?.tokenId ?? null;
}

/** Lifetime of the previews of the caller: its `approvalTtlSeconds`, else 15 minutes. */
export function approvalTtlFor(meta: CallerMeta | null | undefined): number {
  return meta?.approvalTtlSeconds ?? APPROVAL_TTL_SECONDS;
}

function lifetimeText(seconds: number): string {
  if (seconds % 3600 === 0 && seconds >= 7200) return `${seconds / 3600} hours`;
  return `${Math.round(seconds / 60)} minutes`;
}

/** Where the owner decides, for an agent that never relays a link (AGT-02). */
export const APPROVALS_TAB_HINT =
  "Ask the owner to open Doggybrain → Inbox in their browser (from their own bookmark) to check and approve it.";

export type GateArgs = Record<string, unknown>;
export type GateHandler = (args: GateArgs) => Promise<ToolResult>;

/** Envelope fields of a call that sent nothing. */
export type NotSentEnvelope = Record<string, unknown>;

/** Default "nothing was sent" envelope for connectors without their own. */
export const DEFAULT_NOT_SENT: NotSentEnvelope = { executed: false };

/** Sentence for the description of a gated send tool. */
export const OUTGOING_APPROVAL_HINT =
  "SAFETY: nothing is sent on the first call — it returns a preview and an approval_url; give that link to the user, and once they approved it call again with preview_id (the approved message is sent exactly as previewed).";

/** TRU-04: id of an approved preview, for the schema of a gated tool. */
export const previewIdSchemaField = z
  .string()
  .max(64)
  .optional()
  .describe(
    "Approval id returned by the preview call. Call again with it once the user has approved the message at approval_url: the approved message stored on the server is sent, other arguments are ignored."
  );

export function gateJsonResult(payload: unknown): ToolResult {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

// ── attachments pinning ──────────────────────────────────────────────

export interface AttachmentDigest {
  filename: string;
  mimetype: string;
  bytes: number;
  sha256: string;
}

export function digestAttachments(list: unknown): AttachmentDigest[] {
  if (!Array.isArray(list)) return [];
  return list.map((a: { filename?: unknown; mimetype?: unknown; base64?: unknown }) => {
    const buf = Buffer.from(typeof a.base64 === "string" ? a.base64 : "", "base64");
    return {
      filename: String(a.filename ?? ""),
      mimetype: String(a.mimetype ?? ""),
      bytes: buf.byteLength,
      sha256: createHash("sha256").update(buf).digest("hex"),
    };
  });
}

/** A value as JSON with object keys sorted (stable across key order). */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * In-client approval: SHA-256 of the arguments of a call as the human sees
 * them (control fields dropped, attachments by digest). The retry that
 * carries the answer must hash the same, or nothing runs.
 */
export function argumentsHash(args: GateArgs): string {
  return createHash("sha256")
    .update(
      canonicalJson({ args: actionArgs(args), attachments: digestAttachments(args.attachments) })
    )
    .digest("hex");
}

function sameDigests(a: AttachmentDigest[], b: AttachmentDigest[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (x, i) =>
        x.sha256 === b[i]!.sha256 && x.filename === b[i]!.filename && x.mimetype === b[i]!.mimetype
    )
  );
}

// ── envelopes ────────────────────────────────────────────────────────

export function gateRefusal(
  error: string,
  detail: string,
  extra: Record<string, unknown> = {},
  notSent: NotSentEnvelope = DEFAULT_NOT_SENT
): ToolResult {
  return gateJsonResult({ ...notSent, error, detail, ...extra });
}

export function readEnvelope(res: ToolResult): Record<string, unknown> | null {
  const first = res.content?.[0];
  if (!first || first.type !== "text") return null;
  try {
    const v = JSON.parse(first.text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Arguments that describe the action (control fields and file bodies removed). */
export function actionArgs(args: GateArgs): GateArgs {
  const out: GateArgs = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "confirm" || k === "preview_id" || k === "attachments" || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

export function confirmOnlyRefusal(
  tool: string,
  notSent: NotSentEnvelope = DEFAULT_NOT_SENT
): ToolResult {
  return gateRefusal(
    "error_approval_required",
    `confirm:true is not accepted on its own: sends need the user's approval outside the conversation. Call ${tool} without confirm to get a preview and an approval_url, give the link to the user, then call again with the preview_id once they approved it.`,
    {},
    notSent
  );
}

/**
 * Store the exact payload to execute and answer with the preview, the
 * preview id and the signed approval link. Nothing is sent.
 */
export async function offerApproval(opts: {
  tool: string;
  /** Arguments of the previewing call (control fields are dropped). */
  args: GateArgs;
  /** Extra arguments pinned into the stored payload (e.g. the resolved account). */
  pinned?: GateArgs;
  summary: ApprovalSummary;
  base: Record<string, unknown>;
  notSent?: NotSentEnvelope;
  /**
   * AGT-02: `false` = the agent is NOT given the approval link (the owner
   * decides from the Inbox). Default `true`.
   */
  linkToAgent?: boolean;
  /**
   * The preview counts against the caller's daily `outbound` budget (an
   * `assist` device only). Default `true`; the transport's gate passes
   * `false` for a tool that does not reach other people.
   */
  outboundBudget?: boolean;
  /** The preview is not created unless its audit trace is written. Default: `assist` callers. */
  traceRequired?: boolean;
  /** The `next_step` told to the model when it gets the link (default: the send wording). */
  nextStep?: (p: { tool: string; id: string; url: string; expires: string }) => string;
}): Promise<ToolResult> {
  const notSent = opts.notSent ?? DEFAULT_NOT_SENT;
  const linkToAgent = opts.linkToAgent !== false;
  const stored: GateArgs = { ...actionArgs(opts.args), ...(opts.pinned ?? {}) };
  const attachments = digestAttachments(opts.args.attachments);
  const summary: ApprovalSummary = {
    ...opts.summary,
    details: {
      ...opts.summary.details,
      ...(attachments.length
        ? {
            attachments: attachments.map(
              (a) => `${a.filename} (${a.mimetype}, ${a.bytes} bytes, sha256 ${a.sha256})`
            ),
          }
        : {}),
    },
  };
  const meta = getCallerMeta();
  const assist = meta?.access === "assist";
  const deviceId = requesterDeviceIdOf(meta);
  const ttl = approvalTtlFor(meta);
  // AGT-06b: an `assist` device spends one `outbound` use per preview.
  const limit =
    opts.outboundBudget === false
      ? null
      : budgetLimitFor(meta?.access ?? "full", meta?.budgets, "outbound");
  if (limit !== null && deviceId) {
    const outcome = await consumeBudget({ deviceId, kind: "outbound", limit });
    if (!outcome.ok) {
      return gateRefusal(
        outcome.reason === "exhausted" ? "error_budget_exhausted" : "error_budget_unavailable",
        `${budgetRefusalText("outbound", outcome)} Nothing was sent.`,
        {},
        notSent
      );
    }
  }
  let rec: ApprovalRecord;
  let url: string;
  try {
    rec = await createPreview({
      tool: opts.tool,
      summary,
      payload: { args: stored, attachments },
      requestedBy: meta?.label ?? meta?.tokenId ?? null,
      requesterDeviceId: deviceId,
      profileName: meta?.profileName ?? null,
      clientName: meta?.client?.name ?? meta?.client?.uaName ?? null,
      ttlSeconds: ttl,
      // AGT-07: no trace, no preview for an unattended agent.
      traceRequired: opts.traceRequired ?? assist,
    });
    url = await buildApprovalUrl(rec.id);
  } catch (err) {
    return gateRefusal(
      "error_approval_unavailable",
      `Could not create the approval link (${toMsg(err)}). Nothing was sent. Approval links need durable storage (Upstash KV) and a signing secret; an operator may set KEBAB_APPROVAL_MODE=confirm to fall back to in-conversation confirmation.`,
      {},
      notSent
    );
  }
  const expires = lifetimeText(ttl);
  // In-client approval (profiles-cdc §2.4): a client that can show an
  // elicitation is asked right away; this envelope stays what the inner
  // layers (audit, logging) see, the transport answers the elicitation.
  if (linkToAgent && canAskInClient(opts.tool, meta)) {
    try {
      const state = await signInClientState(
        { previewId: rec.id, argsHash: argumentsHash(opts.args), issuedAt: Date.now() },
        deviceId,
        getCurrentTenantId()
      );
      const who = {
        client: meta?.client?.name ?? meta?.client?.uaName ?? meta?.label ?? null,
        profile: meta?.profileName ?? null,
      };
      askInClient(inClientMessage(opts.tool, summary, who), state);
    } catch {
      // silent-swallow-ok: no signing secret → the Inbox flow below, unchanged.
    }
  }
  if (!linkToAgent) {
    return gateJsonResult({
      ...opts.base,
      ...notSent,
      approval_required: true,
      preview_id: rec.id,
      expires_at: new Date(rec.expiresAt).toISOString(),
      next_step:
        `Nothing was done. ${APPROVALS_TAB_HINT} ` +
        `Once the owner says they approved it, call ${opts.tool} again with preview_id: "${rec.id}" — the approved arguments stored on the server are executed as is (other arguments are ignored). ` +
        `The approval works once and expires in ${expires}.`,
    });
  }
  return gateJsonResult({
    ...opts.base,
    ...notSent,
    approval_required: true,
    preview_id: rec.id,
    approval_url: url,
    expires_at: new Date(rec.expiresAt).toISOString(),
    next_step: opts.nextStep
      ? opts.nextStep({ tool: opts.tool, id: rec.id, url, expires })
      : `Nothing was sent. Give the user this approval link so they can check the exact recipient and text and approve it: ${url} . ` +
        `Once the user says they approved it, call ${opts.tool} again with preview_id: "${rec.id}" — the approved payload stored on the server is executed as is (other arguments are ignored). ` +
        `The link works once and expires in ${expires}.`,
  });
}

// ── one approval covers the gates nested in an approved execution ───

interface ApprovedExecution {
  tool: string;
  argsHash: string;
  used: boolean;
}

const approvedExecution = new AsyncLocalStorage<ApprovedExecution>();

/**
 * A tool can be held twice: by the transport's gate (a profile rule) and by
 * its own send gate (e.g. `gmail_send`). When the outer approval executes,
 * the inner gate must not ask again — nor refuse an in-client answer the
 * outer gate already consumed. Inside an approved execution, the FIRST
 * inner gate of the same tool, called with the same arguments (same hash
 * as the approved payload), is told the call is approved: one approval
 * covers both. Single use; any other tool or arguments go through their
 * own gate as usual.
 */
export function takeApprovedExecution(tool: string, args: GateArgs): boolean {
  const cur = approvedExecution.getStore();
  if (!cur || cur.used || cur.tool !== tool) return false;
  if (argumentsHash(args) !== cur.argsHash) return false;
  cur.used = true;
  return true;
}

/** Keys whose value on the executing call differs from the approved payload. */
function ignoredArguments(stored: GateArgs, given: GateArgs, pinned: AttachmentDigest[]): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(actionArgs(given))) {
    if (JSON.stringify(v) !== JSON.stringify(stored[k])) out.push(k);
  }
  // Files only travel when the approval pinned them (checked above).
  if (!pinned.length && digestAttachments(given.attachments).length) out.push("attachments");
  return out.sort();
}

/**
 * Execute an approved preview: the STORED arguments, once. Pending, used,
 * expired, rejected or foreign previews are refused and nothing is sent.
 */
export async function executeApproved(
  tool: string,
  previewId: unknown,
  given: GateArgs,
  run: GateHandler,
  notSent: NotSentEnvelope = DEFAULT_NOT_SENT,
  opts: { linkToAgent?: boolean } = {}
): Promise<ToolResult> {
  const restart = `Call ${tool} without preview_id to get a new preview and approval link.`;
  if (!isApprovalId(previewId)) {
    return gateRefusal(
      "error_approval_not_found",
      `Unknown or expired preview_id. ${restart}`,
      {},
      notSent
    );
  }
  const rec = await getPreview(previewId);
  if (!rec) {
    return gateRefusal(
      "error_approval_not_found",
      `Unknown or expired preview_id. ${restart}`,
      {},
      notSent
    );
  }
  if (rec.tool !== tool) {
    return gateRefusal(
      "error_approval_tool_mismatch",
      `preview_id ${previewId} was created by ${rec.tool}, not ${tool}. Nothing was sent.`,
      {},
      notSent
    );
  }
  // AGT-02: only the device that asked for a preview may consume it.
  const requester = rec.requesterDeviceId ?? null;
  if (requester !== null && requester !== requesterDeviceIdOf(getCallerMeta())) {
    return gateRefusal(
      "error_approval_other_device",
      `preview_id ${previewId} was requested by another client; only that client can use it. Nothing was sent. ${restart}`,
      {},
      notSent
    );
  }
  if (rec.status === "pending") {
    if (opts.linkToAgent === false) {
      return gateRefusal(
        "error_approval_pending",
        `The owner has not approved this action yet. ${APPROVALS_TAB_HINT} Call again with preview_id once they approved it. Nothing was sent.`,
        { preview_id: rec.id },
        notSent
      );
    }
    const url = await buildApprovalUrl(rec.id);
    return gateRefusal(
      "error_approval_pending",
      `The user has not approved this action yet. Give them the approval link (${url}) and call again with preview_id once they approved it. Nothing was sent.`,
      { approval_url: url, preview_id: rec.id },
      notSent
    );
  }
  if (rec.status === "consumed") {
    return gateRefusal(
      "error_approval_already_used",
      `This approval was already used (each approval executes once). ${restart}`,
      {},
      notSent
    );
  }

  const pinned = Array.isArray(rec.payload.attachments)
    ? (rec.payload.attachments as AttachmentDigest[])
    : [];
  if (pinned.length && !sameDigests(pinned, digestAttachments(given.attachments))) {
    return gateRefusal(
      "error_attachments_mismatch",
      `The approved action carries ${pinned.length} attachment(s) pinned by SHA-256 (${pinned
        .map((a) => a.filename)
        .join(
          ", "
        )}). Files are not stored on the server: resend exactly the same attachments with the preview_id. Nothing was sent.`,
      {},
      notSent
    );
  }

  const taken = await consume(rec.id, tool);
  if (!taken.ok) {
    return gateRefusal(
      taken.reason === "already_consumed"
        ? "error_approval_already_used"
        : "error_approval_not_found",
      taken.reason === "already_consumed"
        ? `This approval was already used (each approval executes once). ${restart}`
        : `Unknown, rejected or expired preview_id. ${restart}`,
      {},
      notSent
    );
  }

  const stored = isRecord(taken.record.payload.args) ? taken.record.payload.args : {};
  const ignored = ignoredArguments(stored, given, pinned);
  const finalArgs: GateArgs = {
    ...stored,
    ...(pinned.length ? { attachments: given.attachments } : {}),
  };
  const res = await approvedExecution.run(
    { tool, argsHash: argumentsHash(finalArgs), used: false },
    () => run(finalArgs)
  );

  const env = readEnvelope(res);
  const approval = {
    preview_id: rec.id,
    executed_payload: "stored (as approved by the user)",
    ...(ignored.length
      ? {
          ignored_arguments: ignored,
          notice: `Arguments passed on this call differ from the approved payload and were ignored: ${ignored.join(", ")}. What the user approved is what was executed.`,
        }
      : {}),
  };
  if (!env) {
    return { ...res, content: [...res.content, { type: "text", text: JSON.stringify(approval) }] };
  }
  return {
    ...res,
    content: [{ type: "text", text: JSON.stringify({ ...env, approval }, null, 2) }],
  };
}

// ── In-client approval (profiles-cdc §2.4): the answer ──────────────

/**
 * The "waiting for your approval" answer for a preview the human did not
 * decide in the client (no answer, timeout, channel changed): the same
 * envelope as a first call, so the owner decides in the Inbox.
 */
async function inClientFallback(
  tool: string,
  rec: ApprovalRecord,
  why: string,
  notSent: NotSentEnvelope
): Promise<ToolResult> {
  const minutes = Math.max(1, Math.round((rec.expiresAt - Date.now()) / 60_000));
  // AGT-02: an Asks first caller never gets the link (it is the one that
  // would relay it); the owner decides from the Inbox, as in `offerApproval`.
  if (getCallerMeta()?.access === "assist") {
    return gateJsonResult({
      ...notSent,
      approval_required: true,
      preview_id: rec.id,
      expires_at: new Date(rec.expiresAt).toISOString(),
      next_step:
        `Nothing was done: ${why} ${APPROVALS_TAB_HINT} ` +
        `Once the owner says they approved it, call ${tool} again with preview_id: "${rec.id}" — the approved arguments stored on the server are executed as is (other arguments are ignored). ` +
        `The approval works once and expires in about ${minutes} minutes.`,
    });
  }
  const url = await buildApprovalUrl(rec.id);
  return gateJsonResult({
    ...notSent,
    approval_required: true,
    preview_id: rec.id,
    approval_url: url,
    expires_at: new Date(rec.expiresAt).toISOString(),
    next_step:
      `Nothing was done: ${why} ` +
      `Ask the owner to approve it in Doggybrain → Inbox (or at this link: ${url} ), then call ${tool} again with preview_id: "${rec.id}" — the approved arguments stored on the server are executed as is (other arguments are ignored). ` +
      `The approval works once and expires in about ${minutes} minutes.`,
  });
}

/**
 * The retry of a call whose approval was asked in the AI client (MRTR:
 * the client re-sends the same `tools/call` with the human's answer and the
 * signed `requestState`). `null` when this call is not such a retry: the
 * gate continues as usual.
 *
 *   - accepted (`approve: true`) → the preview is approved ("in client"),
 *     then executed through `executeApproved`: the STORED arguments, once,
 *     for this client only, within its lifetime;
 *   - declined / cancelled / accepted without `approve: true` → rejected
 *     ("in client"), and the model is told nothing was done;
 *   - no usable answer, past IN_CLIENT_WINDOW_SECONDS, or the profile now
 *     approves in the Inbox → the "waiting for approval" envelope (Inbox);
 *   - a state that is not ours, another client, other arguments → refused.
 */
export async function resolveInClientRetry(
  tool: string,
  given: GateArgs,
  run: GateHandler,
  notSent: NotSentEnvelope = DEFAULT_NOT_SENT
): Promise<ToolResult | null> {
  const retry = inClientRetry();
  if (!retry) return null;
  const meta = getCallerMeta();
  const deviceId = requesterDeviceIdOf(meta);
  const restart = `Call ${tool} again (without preview_id) to ask for a new approval.`;
  const state = await verifyInClientState(retry.state, deviceId, getCurrentTenantId());
  if (!state) {
    return gateRefusal(
      "error_approval_state_invalid",
      `This approval answer could not be verified (it was not issued for this client, or it was changed). Nothing was done. ${restart}`,
      {},
      notSent
    );
  }
  const rec = await getPreview(state.previewId);
  if (!rec) {
    return gateRefusal(
      "error_approval_not_found",
      `This approval request expired or was rejected. Nothing was done. ${restart}`,
      {},
      notSent
    );
  }
  if (rec.tool !== tool) {
    return gateRefusal(
      "error_approval_tool_mismatch",
      `This approval was asked for ${rec.tool}, not ${tool}. Nothing was done.`,
      {},
      notSent
    );
  }
  if ((rec.requesterDeviceId ?? null) !== deviceId) {
    return gateRefusal(
      "error_approval_other_device",
      `This approval was requested by another client. Nothing was done. ${restart}`,
      {},
      notSent
    );
  }
  if (argumentsHash(given) !== state.argsHash) {
    return gateRefusal(
      "error_approval_arguments_changed",
      `The arguments of this call differ from the ones the owner was shown. Nothing was done. ${restart}`,
      {},
      notSent
    );
  }
  // Decided elsewhere meanwhile (Inbox), or already executed: the usual rules.
  if (rec.status !== "pending") return executeApproved(tool, rec.id, given, run, notSent);
  if (approvalChannelOf(meta) !== "client" || NEVER_IN_CLIENT_TOOLS.has(tool)) {
    return inClientFallback(tool, rec, "this client's profile is approved in the Inbox.", notSent);
  }
  if (Date.now() - state.issuedAt > IN_CLIENT_WINDOW_SECONDS * 1000) {
    return inClientFallback(tool, rec, "the owner did not answer in time in the client.", notSent);
  }
  const answer = inputResponse(retry.responses, IN_CLIENT_INPUT_KEY);
  if (answer.kind !== "elicit") {
    return inClientFallback(tool, rec, "the owner was not asked in the client.", notSent);
  }
  if (answer.action === "accept" && answer.content?.approve === true) {
    const decided = await decide(rec.id, "approve", { channel: IN_CLIENT_CHANNEL });
    if (!decided.ok && decided.reason !== "already_consumed") {
      // Rejected in the Inbox (or expired) while the client was asking.
      return gateRefusal(
        "error_approval_not_found",
        `This approval request was rejected or expired before the answer arrived. Nothing was done. ${restart}`,
        {},
        notSent
      );
    }
    return executeApproved(tool, rec.id, given, run, notSent);
  }
  await decide(rec.id, "reject", { channel: IN_CLIENT_CHANNEL });
  return gateRefusal(
    "error_approval_declined",
    answer.action === "cancel"
      ? "The owner dismissed this request in the AI client. Nothing was done. Do not try again unless the owner asks you to."
      : "The owner declined this action in the AI client. Nothing was done. Do not try again unless the owner asks you to.",
    { preview_id: rec.id, decided_in: "client" },
    notSent
  );
}

// ── AGT-02 / Profiles v3 §2: the transport's gate ───────────────────

/** Sentence appended to the description of a transport-gated tool (for that caller only). */
export const TRANSPORT_APPROVAL_HINT =
  "APPROVAL: for this client nothing is done on the first call — it returns a preview_id and the owner approves the action in Doggybrain → Inbox; then call again with preview_id (the approved arguments are executed exactly once). When the AI client can ask the owner itself, the owner may be asked in the conversation instead and the call returns the result directly.";

/** `preview_id` of a transport-gated tool, added to its schema for that caller only. */
export const transportPreviewIdField = z
  .string()
  .max(64)
  .optional()
  .describe(
    "Approval id returned by the first call. Call again with it once the owner approved the action in Doggybrain → Inbox: the approved arguments stored on the server are executed, other arguments are ignored."
  );

/**
 * The arguments of a call as the owner reads them in the Inbox: exactly one
 * line per argument, `name: <JSON value>`. Strings are JSON-encoded too
 * (`title: "Board meeting"`), so a newline or a control character inside a
 * value is shown escaped (`\n`) and can never fake another argument line.
 * Never truncated: the owner approves exactly what runs.
 */
export function readableArguments(args: GateArgs): string {
  const lines = Object.entries(args).map(([k, v]) => `${oneLineName(k)}: ${oneLineJson(v)}`);
  return lines.length ? lines.join("\n") : "(no arguments)";
}

/** What the transport's gate shows and how it answers. */
export interface TransportGateSpec {
  tool: string;
  /** Connector label (shown with the tool). */
  connector: string;
  /** The tool reaches other people: the preview counts against the `outbound` budget. Default true. */
  outbound?: boolean;
  /**
   * Give the agent the approval link too. `false` for an `assist` caller
   * (it is the one relaying links, AGT-02): the owner decides in the Inbox.
   * Default false.
   */
  linkToAgent?: boolean;
}

/**
 * AGT-02 (spec §7.3), generalized by Profiles v3 (§2) — the ONE gate the
 * TRANSPORT applies to every call the access gate marks `approval: true`,
 * whatever the caller's level and the tool's effect:
 *   - first call: the arguments are stored as they are, and the agent gets
 *     a preview (tool, connector, readable arguments) and its `preview_id`;
 *     the owner decides in the Inbox (the link is given to the agent only
 *     when `linkToAgent`);
 *   - call with `preview_id`: once approved, the STORED arguments run once,
 *     for the device that asked only (arguments passed then are ignored).
 * The preview's lifetime is the caller's `approvalTtlSeconds`, else 15
 * minutes; its creation is traced in the audit before it is stored.
 */
export async function gateTransportCall(
  spec: TransportGateSpec,
  args: GateArgs,
  run: GateHandler
): Promise<ToolResult> {
  const linkToAgent = spec.linkToAgent === true;
  const { preview_id: previewId, ...rest } = args;
  if (previewId !== undefined) {
    return executeApproved(spec.tool, previewId, rest, run, DEFAULT_NOT_SENT, { linkToAgent });
  }
  const answered = await resolveInClientRetry(spec.tool, rest, run);
  if (answered) return answered;
  const shown = actionArgs(rest);
  return offerApproval({
    tool: spec.tool,
    args: rest,
    summary: {
      account: null,
      recipient: `${spec.tool} (${spec.connector})`,
      text: readableArguments(shown),
      details: { arguments: shown },
    },
    base: { preview: { tool: spec.tool, connector: spec.connector } },
    linkToAgent,
    outboundBudget: spec.outbound !== false,
    traceRequired: true,
    nextStep: ({ tool, id, url, expires }) =>
      `Nothing was done: this client's profile needs the owner's approval for ${tool}. ` +
      `Ask the owner to approve it in Doggybrain → Inbox (or at this link: ${url} ), then call ${tool} again with preview_id: "${id}" — the approved arguments stored on the server are executed as is (other arguments are ignored). ` +
      `The approval works once and expires in ${expires}.`,
  });
}

// ── generic gate for send tools without a preview step of their own ──

/** What a send tool will do, described before anything is sent. */
export interface OutgoingPreview {
  summary: ApprovalSummary;
  /** Shown to the model (and the approve view) as `preview`. Primitives only. */
  preview: Record<string, string | number | boolean | null>;
  /** Arguments pinned into the stored payload (e.g. the resolved account). */
  pinned?: GateArgs;
}

export interface OutgoingGateSpec {
  tool: string;
  /**
   * Read-only: resolve the sending account and recipients and describe the
   * exact message. Return a ToolResult to refuse (returned as is, nothing
   * stored, nothing sent).
   */
  summarize: (args: GateArgs) => Promise<OutgoingPreview | ToolResult>;
}

function isToolResult(v: OutgoingPreview | ToolResult): v is ToolResult {
  return Array.isArray((v as ToolResult).content);
}

/**
 * Wrap a send tool's handler so the message only leaves after the user
 * approved it at the approval link (see the module comment).
 */
export async function gateOutgoingSend(
  spec: OutgoingGateSpec,
  args: GateArgs,
  handler: GateHandler
): Promise<ToolResult> {
  const { preview_id: previewId, confirm, ...rest } = args;
  if (getApprovalMode() === "confirm") return handler(rest);
  if (previewId === undefined && confirm !== true && takeApprovedExecution(spec.tool, rest)) {
    return handler(rest);
  }
  if (previewId !== undefined) return executeApproved(spec.tool, previewId, rest, handler);
  if (confirm === true) return confirmOnlyRefusal(spec.tool);
  const answered = await resolveInClientRetry(spec.tool, rest, handler);
  if (answered) return answered;

  let described: OutgoingPreview | ToolResult;
  try {
    described = await spec.summarize(rest);
  } catch (err) {
    return gateRefusal(
      "error_preview_failed",
      `Could not prepare the preview (${toMsg(err)}). Nothing was sent.`
    );
  }
  if (isToolResult(described)) return described;
  return offerApproval({
    tool: spec.tool,
    args: rest,
    ...(described.pinned ? { pinned: described.pinned } : {}),
    summary: described.summary,
    base: { preview: described.preview },
  });
}
