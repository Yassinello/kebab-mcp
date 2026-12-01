/**
 * "Ask me in the AI client" — approving a held call inside the conversation,
 * through MCP elicitation, with the Inbox as fallback
 * (docs/specs/profiles-cdc.md §2.4, docs/SECURITY.md "In-client approval").
 *
 * How it rides this transport. `/api/mcp` is stateless (one server per HTTP
 * request, serverless). A 2025-era server→client `elicitation/create` would
 * need the client's answer to come back to the SAME server instance, which
 * per-request serving cannot do (the SDK says so: "per-request legacy
 * serving cannot receive server-to-client requests"). The 2026-07-28
 * protocol solves it with multi round-trip requests (MRTR): the tool call
 * returns an `input_required` result carrying the elicitation, the client
 * shows it to the human, then RETRIES the same `tools/call` with
 * `inputResponses` and the opaque `requestState` the server minted. Any
 * instance can serve the retry. So:
 *
 *   - 2026-07-28 client that declares `elicitation` (form) on the request's
 *     `_meta` envelope → the held call is stored as an approval preview
 *     exactly as for the Inbox, and the client is asked;
 *   - any other client (2025-era, no elicitation, unattended) → the Inbox /
 *     approval-link flow, unchanged.
 *
 * This module holds the pieces that do not depend on the approval gate:
 * the per-call context set by the transport (`runInClientCall`), who may
 * be asked in the client (`approvalChannelOf`, `canAskInClient`), the
 * signed `requestState` (`signInClientState` / `verifyInClientState`) and
 * the text the human reads (`inClientMessage`). The decision itself is
 * applied by `resolveInClientRetry` in src/core/approval-gate.ts, through
 * the same store and single-use consumption as an Inbox approval.
 *
 * Trust assumption: the elicitation answer is produced by the client
 * application's UI, not by the model — but Doggybrain cannot tell a
 * well-behaved client from a compromised one that auto-accepts. Hence the
 * per-profile choice (`approvalChannel`), and "Asks first" profiles, meant
 * for clients nobody watches, are always approved in the Inbox.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  CLIENT_CAPABILITIES_META_KEY,
  inputRequired,
  type InputRequiredResult,
} from "@modelcontextprotocol/server";
import type { ApprovalSummary } from "./approvals";
import { getProtocolGeneration } from "./protocol-generation";
import { oneLineJson, oneLineName, revealSegments } from "./proposal-text";
import { getSigningSecret } from "./signing-secret";
import type { CallerMeta } from "./token-scope";

/** Where the owner approves the held calls of a profile. */
export type ApprovalChannel = "client" | "inbox";

/** The audit channel of a decision made in the AI client. */
export const IN_CLIENT_CHANNEL = "in client";

/** Key of the one input request Doggybrain sends. */
export const IN_CLIENT_INPUT_KEY = "doggybrain_approval";

/**
 * How long an elicitation answer is accepted after it was asked. Past it,
 * the call falls back to the Inbox (the preview keeps its own lifetime).
 */
export const IN_CLIENT_WINDOW_SECONDS = 10 * 60;

/**
 * Owner-only decisions that need a browser session, never asked in the
 * client: settings changes proposed by an agent (`kebab_config`, applied
 * from `/approve/<id>` only). Brain proposals (profile, facts, skills) are
 * not approval previews and never reach this path either.
 */
export const NEVER_IN_CLIENT_TOOLS: ReadonlySet<string> = new Set(["kebab_config"]);

/**
 * Where this caller's held calls are approved: "inbox" for an Asks first
 * caller (always — it is meant for clients nobody watches) and without a
 * caller; else the profile's choice, "client" by default.
 */
export function approvalChannelOf(meta: CallerMeta | null | undefined): ApprovalChannel {
  if (!meta || meta.access === "assist") return "inbox";
  return meta.approvalChannel === "inbox" ? "inbox" : "client";
}

// ── the per-call context, set by the transport ──────────────────────

/** The slice of the SDK's handler context this module reads. */
export interface McpCallContextLike {
  mcpReq?: {
    envelope?: Record<string, unknown> | undefined;
    inputResponses?: Record<string, unknown> | undefined;
    requestState?: (() => unknown) | undefined;
  };
}

interface InClientCall {
  /** The request may carry an `input_required` elicitation (2026 era, form elicitation declared). */
  capable: boolean;
  inputResponses: Record<string, unknown> | undefined;
  requestState: string | undefined;
  /** Set once by the gate: what the transport answers instead of the tool's envelope. */
  ask?: InputRequiredResult;
}

const callStore = new AsyncLocalStorage<InClientCall>();

/**
 * Whether declared client capabilities allow a form elicitation: an
 * `elicitation.form` member, or a bare `elicitation: {}` (the pre-mode
 * meaning). A URL-only declaration does not.
 */
export function declaresFormElicitation(caps: unknown): boolean {
  if (!caps || typeof caps !== "object") return false;
  const e = (caps as { elicitation?: unknown }).elicitation;
  if (!e || typeof e !== "object" || Array.isArray(e)) return false;
  const modes = e as Record<string, unknown>;
  if (modes.form !== undefined) return true;
  return modes.url === undefined;
}

/**
 * Run one tool call with its in-client context. When the approval gate
 * decided to ask the human in the client, the call answers the
 * `input_required` result instead of the "waiting for approval" envelope
 * the inner layers (audit, logging) saw.
 */
export async function runInClientCall<T>(
  ctx: McpCallContextLike | undefined,
  fn: () => Promise<T>
): Promise<T | InputRequiredResult> {
  const req = ctx?.mcpReq;
  const rawState = typeof req?.requestState === "function" ? req.requestState() : undefined;
  const call: InClientCall = {
    capable:
      getProtocolGeneration() === "2026" &&
      declaresFormElicitation(req?.envelope?.[CLIENT_CAPABILITIES_META_KEY]),
    inputResponses: req?.inputResponses,
    requestState: typeof rawState === "string" ? rawState : undefined,
  };
  const result = await callStore.run(call, fn);
  return call.ask ?? result;
}

/** Whether the gate may ask the human in the client for this held call. */
export function canAskInClient(tool: string, meta: CallerMeta | null | undefined): boolean {
  const call = callStore.getStore();
  return (
    call !== undefined &&
    call.capable &&
    call.ask === undefined &&
    !NEVER_IN_CLIENT_TOOLS.has(tool) &&
    approvalChannelOf(meta) === "client"
  );
}

/** Ask the human in the client: the transport answers this elicitation. */
export function askInClient(message: string, requestState: string): void {
  const call = callStore.getStore();
  if (!call) return;
  call.ask = inputRequired({
    inputRequests: {
      [IN_CLIENT_INPUT_KEY]: inputRequired.elicit({
        message,
        requestedSchema: {
          type: "object",
          properties: {
            approve: {
              type: "boolean",
              title: "Approve",
              description: "Run exactly this, once.",
            },
          },
          required: ["approve"],
        },
      }),
    },
    requestState,
  });
}

/**
 * This call is the retry of an in-client approval: the state Doggybrain
 * minted and the client's answers. `null` for any other call.
 */
export function inClientRetry(): {
  state: string;
  responses: Record<string, unknown> | undefined;
} | null {
  const call = callStore.getStore();
  if (!call?.requestState || !call.requestState.startsWith(`${STATE_VERSION}.`)) return null;
  return { state: call.requestState, responses: call.inputResponses };
}

// ── requestState: signed, bound to the preview, the client and the args ──

const STATE_VERSION = "dbap1";
const STATE_DOMAIN = "doggybrain-in-client-approval:v1";

export interface InClientState {
  previewId: string;
  /** SHA-256 of the arguments shown to the human (src/core/approval-gate.ts `argumentsHash`). */
  argsHash: string;
  /** Epoch ms when the human was asked. */
  issuedAt: number;
}

function stateMac(
  secret: string,
  s: InClientState,
  deviceId: string | null,
  tenantId: string | null
): string {
  return createHmac("sha256", secret)
    .update(
      `${STATE_DOMAIN}\n${tenantId ?? ""}\n${deviceId ?? ""}\n${s.previewId}\n${s.argsHash}\n${s.issuedAt}`
    )
    .digest("hex");
}

/**
 * The `requestState` of an in-client approval. It round-trips through the
 * client, so it is HMAC-signed with the instance signing secret, over the
 * preview id, the arguments' hash, the time and the requesting client.
 */
export async function signInClientState(
  s: InClientState,
  deviceId: string | null,
  tenantId: string | null
): Promise<string> {
  const mac = stateMac(await getSigningSecret(), s, deviceId, tenantId);
  return `${STATE_VERSION}.${s.previewId}.${s.argsHash}.${s.issuedAt}.${mac}`;
}

/** Verify a `requestState` for this client; `null` when it is not ours, altered or foreign. */
export async function verifyInClientState(
  raw: string,
  deviceId: string | null,
  tenantId: string | null
): Promise<InClientState | null> {
  const m = /^dbap1\.([a-f0-9]{32})\.([a-f0-9]{64})\.(\d{13})\.([a-f0-9]{64})$/.exec(raw);
  if (!m) return null;
  const s: InClientState = { previewId: m[1]!, argsHash: m[2]!, issuedAt: Number(m[3]) };
  let expected: string;
  try {
    expected = stateMac(await getSigningSecret(), s, deviceId, tenantId);
  } catch {
    return null;
  }
  return timingSafeEqual(Buffer.from(m[4]!, "hex"), Buffer.from(expected, "hex")) ? s : null;
}

// ── what the human reads ─────────────────────────────────────────────

/**
 * Text made safe to show: invisible and direction characters become
 * `[U+XXXX]` (as in the Inbox), and an HTML comment — hidden once a client
 * renders the message as Markdown — is marked and its `<!--` escaped so it
 * stays visible.
 */
function reveal(s: string): string {
  return revealSegments(s)
    .map((x) => (x.mark === "comment" ? `[hidden comment] ${x.text}` : x.text))
    .join("")
    .replace(/<!--/g, "<\\!--");
}

/** A single-line field: one line of JSON (quoted, newlines escaped), revealed. */
function field(v: unknown): string {
  return reveal(oneLineJson(v));
}

/** Who asks: the client and the profile, as the human should read them. */
export interface InClientRequester {
  client: string | null;
  profile: string | null;
}

/**
 * The elicitation message: the same fields as the approval page (tool,
 * sending account, target, every detail, exact text), never truncated —
 * the human approves exactly what runs. Every value that came from the
 * request (recipient, account, details, client and profile names) is one
 * line of JSON, so it can never fake another field line; the exact text is
 * shown as a quote (every line starts with `> `), never as the message's
 * own lines.
 */
export function inClientMessage(
  tool: string,
  summary: ApprovalSummary,
  who: InClientRequester | null
): string {
  const asker = [
    who?.client ? `the AI client ${field(who.client)}` : "your AI client",
    who?.profile ? `(profile ${field(who.profile)})` : null,
  ]
    .filter(Boolean)
    .join(" ");
  const lines: string[] = [
    `Doggybrain: ${asker} asks your approval to use ${reveal(oneLineName(tool))}.`,
    "",
    `To: ${summary.recipient ? field(summary.recipient) : "(see below)"}`,
  ];
  if (summary.account) lines.push(`From: ${field(summary.account)}`);
  for (const [k, v] of Object.entries(summary.details)) {
    // The transport gate's `arguments` are already the text below.
    if (k === "arguments" && summary.text !== null) continue;
    lines.push(`${reveal(oneLineName(k))}: ${field(v)}`);
  }
  if (summary.text !== null && summary.text !== "") {
    lines.push("", 'Exact text (quoted, each line starts with "> "):');
    for (const line of summary.text.split(/\r\n|\r|\n|\u2028|\u2029/)) {
      lines.push(`> ${reveal(line)}`);
    }
  }
  lines.push(
    "",
    "Approve to run exactly this, once. Decline to cancel it: nothing is done until you approve."
  );
  return lines.join("\n");
}
