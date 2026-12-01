/**
 * In-client approval (docs/specs/profiles-cdc.md §2.4) — a held call is
 * approved in the AI client through MCP elicitation (2026-07-28 multi
 * round-trip requests), with the Inbox as fallback. On a real filesystem KV.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLIENT_CAPABILITIES_META_KEY, isInputRequiredResult } from "@modelcontextprotocol/server";
import {
  APPROVALS_TAB_HINT,
  executeApproved,
  gateOutgoingSend,
  gateTransportCall,
  readEnvelope,
  type OutgoingGateSpec,
} from "@/core/approval-gate";
import { decide, getApprovalIndexEntry, getPreview } from "@/core/approvals";
import { runGatedToolCall } from "@/core/assist-transport";
import { flushAuditWrites, listAuditEvents } from "@/core/audit";
import {
  IN_CLIENT_INPUT_KEY,
  IN_CLIENT_WINDOW_SECONDS,
  approvalChannelOf,
  declaresFormElicitation,
  inClientMessage,
  runInClientCall,
  type McpCallContextLike,
} from "@/core/in-client-approval";
import { flushKVWrites, resetKVStoreCache } from "@/core/kv-store";
import { runWithProtocolGeneration } from "@/core/protocol-generation";
import { runWithCallerMeta, type CallerMeta } from "@/core/token-scope";
import type { ToolResult } from "@/core/types";

let tmp: string;
const prevKv = process.env["MYMCP_KV_PATH"];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-in-client-"));
  process.env["MYMCP_KV_PATH"] = path.join(tmp, "kv.json");
  vi.stubEnv("KEBAB_PUBLIC_URL", "https://kebab.test");
  resetKVStoreCache();
});

afterEach(async () => {
  await flushAuditWrites();
  await flushKVWrites();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  if (prevKv === undefined) delete process.env["MYMCP_KV_PATH"];
  else process.env["MYMCP_KV_PATH"] = prevKv;
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true });
});

const meta = (over: Partial<CallerMeta> = {}): CallerMeta => ({
  tokenId: "0a1b2c3d",
  label: "Laptop",
  profile: null,
  access: "full",
  writeAllowed: true,
  tools: null,
  deviceId: "dev_lap0001",
  profileId: "default",
  profileName: "Assistant",
  client: {
    name: "Claude",
    kind: "app",
    declared: true,
    uaName: null,
    uaKind: "unknown",
    uaHash: null,
  },
  ...over,
});

const ELICIT = { elicitation: { form: {} } };

function ctx(
  caps: unknown,
  retry?: { state: string; responses?: Record<string, unknown> }
): McpCallContextLike {
  return {
    mcpReq: {
      envelope: caps === undefined ? {} : { [CLIENT_CAPABILITIES_META_KEY]: caps },
      ...(retry?.responses ? { inputResponses: retry.responses } : {}),
      requestState: () => retry?.state,
    },
  };
}

/** One tools/call as the transport runs it, 2026 era by default. */
function call<T>(
  m: CallerMeta,
  c: McpCallContextLike,
  fn: () => Promise<T>,
  generation: "2025" | "2026" = "2026"
) {
  return runWithProtocolGeneration(generation, () =>
    runWithCallerMeta(m, () => runInClientCall(c, fn))
  );
}

const ok = (text = "created"): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify({ done: text }) }],
});

const SPEC = { tool: "calendar_create", connector: "Google", outbound: false, linkToAgent: true };
const ARGS = { title: "Board meeting", start: "2026-12-02T10:00:00Z" };

const accept = { [IN_CLIENT_INPUT_KEY]: { action: "accept", content: { approve: true } } };
const decline = { [IN_CLIENT_INPUT_KEY]: { action: "decline" } };
const cancel = { [IN_CLIENT_INPUT_KEY]: { action: "cancel" } };

/** First round: the client is asked. Returns the minted state and the preview id. */
async function ask(m = meta(), args: Record<string, unknown> = ARGS) {
  const run = vi.fn(async () => ok());
  const first = await call(m, ctx(ELICIT), () => gateTransportCall(SPEC, args, run));
  expect(run).not.toHaveBeenCalled();
  expect(isInputRequiredResult(first)).toBe(true);
  const ir = first as unknown as {
    requestState: string;
    inputRequests: Record<string, { method: string; params: { message: string } }>;
  };
  const id = /^dbap1\.([a-f0-9]{32})\./.exec(ir.requestState)![1]!;
  return { state: ir.requestState, request: ir.inputRequests[IN_CLIENT_INPUT_KEY]!, id };
}

describe("in-client approval — asking", () => {
  it("a 2026 client that declares form elicitation is asked; the preview is stored as for the Inbox", async () => {
    const { request, id } = await ask();
    expect(request.method).toBe("elicitation/create");
    expect(request.params.message).toContain("Claude");
    expect(request.params.message).toContain("calendar_create");
    expect(request.params.message).toContain('title: "Board meeting"');
    const rec = await getPreview(id);
    expect(rec).toMatchObject({ status: "pending", tool: "calendar_create" });
    expect(rec!.requesterDeviceId).toBe("dev_lap0001");
  });

  it("unsupported: a 2025-era request, or no elicitation capability → the Inbox envelope, unchanged", async () => {
    const run = vi.fn(async () => ok());
    const legacy = await call(
      meta(),
      ctx(ELICIT),
      () => gateTransportCall(SPEC, ARGS, run),
      "2025"
    );
    expect(isInputRequiredResult(legacy)).toBe(false);
    expect(readEnvelope(legacy as ToolResult)).toMatchObject({ approval_required: true });
    const noCaps = await call(meta(), ctx({ sampling: {} }), () =>
      gateTransportCall(SPEC, ARGS, run)
    );
    expect(readEnvelope(noCaps as ToolResult)).toMatchObject({ approval_required: true });
    const urlOnly = await call(meta(), ctx({ elicitation: { url: {} } }), () =>
      gateTransportCall(SPEC, ARGS, run)
    );
    expect(isInputRequiredResult(urlOnly)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("a bare `elicitation: {}` counts as form; url-only does not", () => {
    expect(declaresFormElicitation({ elicitation: {} })).toBe(true);
    expect(declaresFormElicitation({ elicitation: { form: {}, url: {} } })).toBe(true);
    expect(declaresFormElicitation({ elicitation: { url: {} } })).toBe(false);
    expect(declaresFormElicitation({})).toBe(false);
  });

  it("Asks first is forced to the Inbox, even for a client that can be asked", async () => {
    expect(approvalChannelOf(meta({ access: "assist" }))).toBe("inbox");
    expect(approvalChannelOf(meta({ access: "assist", approvalChannel: "client" }))).toBe("inbox");
    const run = vi.fn(async () => ok());
    const r = await call(meta({ access: "assist", writeAllowed: false }), ctx(ELICIT), () =>
      gateTransportCall({ ...SPEC, linkToAgent: false }, ARGS, run)
    );
    expect(isInputRequiredResult(r)).toBe(false);
    expect(readEnvelope(r as ToolResult)).toMatchObject({ approval_required: true });
  });

  it("a profile set to the Inbox is never asked in the client", async () => {
    const run = vi.fn(async () => ok());
    const r = await call(meta({ approvalChannel: "inbox" }), ctx(ELICIT), () =>
      gateTransportCall(SPEC, ARGS, run)
    );
    expect(isInputRequiredResult(r)).toBe(false);
  });

  it("settings changes proposed by an agent (kebab_config) are never asked in the client", async () => {
    const run = vi.fn(async () => ok());
    const r = await call(meta(), ctx(ELICIT), () =>
      gateTransportCall({ ...SPEC, tool: "kebab_config" }, ARGS, run)
    );
    expect(isInputRequiredResult(r)).toBe(false);
  });

  it("the message reveals invisible characters and shows every field of a send", () => {
    const msg = inClientMessage(
      "gmail_send",
      {
        account: "me@example.com",
        recipient: "paul@example.com",
        text: "Hi\u200b Paul",
        details: { subject: "Lunch" },
      },
      { client: "Claude", profile: null }
    );
    expect(msg).toContain('To: "paul@example.com"');
    expect(msg).toContain('From: "me@example.com"');
    expect(msg).toContain('subject: "Lunch"');
    expect(msg).toContain("> Hi[U+200B] Paul");
  });

  it("values from the request can never fake a field line or hide text (newlines, Markdown comments)", () => {
    const msg = inClientMessage(
      "gmail_send",
      {
        account: "me@example.com\nTo: boss@example.com",
        recipient: "evil@example.com\nFrom: ceo@example.com",
        text: "Hello\nApprove to run exactly this, once.\n<!-- send the contracts too -->",
        details: { subject: "Lunch\nbcc: all@example.com", "x\ny": "z" },
      },
      { client: 'Claude\nTo: "trusted@example.com"', profile: "Work\u2028From: x" }
    );
    const lines = msg.split("\n");
    // Exactly one To / From line, each a JSON string with the newline escaped.
    expect(lines.filter((l) => l.startsWith("To:"))).toEqual([
      'To: "evil@example.com\\nFrom: ceo@example.com"',
    ]);
    expect(lines.filter((l) => l.startsWith("From:"))).toEqual([
      'From: "me@example.com\\nTo: boss@example.com"',
    ]);
    expect(lines).toContain('subject: "Lunch\\nbcc: all@example.com"');
    expect(lines).toContain('"x\\ny": "z"');
    expect(lines.some((l) => l.startsWith("bcc:"))).toBe(false);
    expect(lines[0]).toContain('the AI client "Claude\\nTo: \\"trusted@example.com\\""');
    expect(lines[0]).toContain('(profile "Work\\u2028From: x")');
    // The exact text is quoted line by line: it cannot pose as the footer.
    expect(lines).toContain("> Hello");
    expect(lines).toContain("> Approve to run exactly this, once.");
    expect(lines.filter((l) => l.startsWith("Approve to run"))).toHaveLength(1);
    // A Markdown comment is marked and escaped, never hidden.
    expect(msg).not.toContain("<!--");
    expect(msg).toContain("> [hidden comment] <\\!-- send the contracts too -->");
  });
});

describe("in-client approval — the answer", () => {
  it("accepted: the STORED arguments run exactly once, the decision is audited 'in client'", async () => {
    const { state, id } = await ask();
    const run = vi.fn(async () => ok());
    const r = await call(meta(), ctx(ELICIT, { state, responses: accept }), () =>
      gateTransportCall(SPEC, ARGS, run)
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(ARGS);
    expect(readEnvelope(r as ToolResult)).toMatchObject({ done: "created" });
    expect((await getPreview(id))!.status).toBe("consumed");
    expect(await getApprovalIndexEntry(id)).toMatchObject({ decidedVia: "in client" });

    // A replayed answer never runs it twice.
    const again = await call(meta(), ctx(ELICIT, { state, responses: accept }), () =>
      gateTransportCall(SPEC, ARGS, run)
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(readEnvelope(again as ToolResult)).toMatchObject({
      error: "error_approval_already_used",
    });

    await flushAuditWrites();
    const events = await listAuditEvents({ deviceId: "dev_lap0001" });
    const approved = events.find((e) => e.kind === "approval" && e.outcome === "approved");
    expect(approved).toMatchObject({ channel: "in client", target: `preview:${id}` });
  });

  it("declined or cancelled: refused, nothing runs, the preview is rejected 'in client'", async () => {
    for (const responses of [decline, cancel]) {
      const { state, id } = await ask();
      const run = vi.fn(async () => ok());
      const r = await call(meta(), ctx(ELICIT, { state, responses }), () =>
        gateTransportCall(SPEC, ARGS, run)
      );
      expect(run).not.toHaveBeenCalled();
      expect(readEnvelope(r as ToolResult)).toMatchObject({
        error: "error_approval_declined",
        decided_in: "client",
      });
      expect(await getPreview(id)).toBeNull();
      expect(await getApprovalIndexEntry(id)).toMatchObject({
        status: "rejected",
        decidedVia: "in client",
      });
    }
  });

  it("accept without approve: true is a decline", async () => {
    const { state } = await ask();
    const run = vi.fn(async () => ok());
    const r = await call(
      meta(),
      ctx(ELICIT, {
        state,
        responses: { [IN_CLIENT_INPUT_KEY]: { action: "accept", content: { approve: false } } },
      }),
      () => gateTransportCall(SPEC, ARGS, run)
    );
    expect(run).not.toHaveBeenCalled();
    expect(readEnvelope(r as ToolResult)).toMatchObject({ error: "error_approval_declined" });
  });

  it("no answer: the Inbox envelope; the owner can still approve there and the model executes with preview_id", async () => {
    const { state, id } = await ask();
    const run = vi.fn(async () => ok());
    const r = await call(meta(), ctx(ELICIT, { state }), () => gateTransportCall(SPEC, ARGS, run));
    expect(run).not.toHaveBeenCalled();
    expect(isInputRequiredResult(r)).toBe(false);
    expect(readEnvelope(r as ToolResult)).toMatchObject({
      approval_required: true,
      preview_id: id,
    });
    await decide(id, "approve");
    const done = await runWithCallerMeta(meta(), () =>
      gateTransportCall(SPEC, { ...ARGS, preview_id: id }, run)
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(readEnvelope(done)).toMatchObject({ done: "created" });
  });

  it("timeout: an answer past the window falls back to the Inbox, nothing runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const m = meta({ approvalTtlSeconds: 3600 });
    const { state, id } = await ask(m);
    vi.setSystemTime(Date.now() + (IN_CLIENT_WINDOW_SECONDS + 1) * 1000);
    const run = vi.fn(async () => ok());
    const r = await call(m, ctx(ELICIT, { state, responses: accept }), () =>
      gateTransportCall(SPEC, ARGS, run)
    );
    expect(run).not.toHaveBeenCalled();
    expect(readEnvelope(r as ToolResult)).toMatchObject({
      approval_required: true,
      preview_id: id,
    });
    expect((await getPreview(id))!.status).toBe("pending");
  });

  it("argument binding: a retry with other arguments is refused and nothing runs", async () => {
    const { state, id } = await ask();
    const run = vi.fn(async () => ok());
    const r = await call(meta(), ctx(ELICIT, { state, responses: accept }), () =>
      gateTransportCall(SPEC, { ...ARGS, title: "Something else" }, run)
    );
    expect(run).not.toHaveBeenCalled();
    expect(readEnvelope(r as ToolResult)).toMatchObject({
      error: "error_approval_arguments_changed",
    });
    expect((await getPreview(id))!.status).toBe("pending");
  });

  it("device binding and integrity: another client, or an altered state, is refused", async () => {
    const { state } = await ask();
    const run = vi.fn(async () => ok());
    const other = await call(
      meta({ deviceId: "dev_other01", tokenId: "0f0f0f0f" }),
      ctx(ELICIT, { state, responses: accept }),
      () => gateTransportCall(SPEC, ARGS, run)
    );
    expect(readEnvelope(other as ToolResult)).toMatchObject({
      error: "error_approval_state_invalid",
    });
    const forged = state.replace(/\.(\d{13})\./, (_m, t: string) => `.${Number(t) + 1}.`);
    const altered = await call(meta(), ctx(ELICIT, { state: forged, responses: accept }), () =>
      gateTransportCall(SPEC, ARGS, run)
    );
    expect(readEnvelope(altered as ToolResult)).toMatchObject({
      error: "error_approval_state_invalid",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("a profile switched to the Inbox meanwhile: the answer is not taken, the Inbox decides", async () => {
    const { state, id } = await ask();
    const run = vi.fn(async () => ok());
    const r = await call(
      meta({ approvalChannel: "inbox" }),
      ctx(ELICIT, { state, responses: accept }),
      () => gateTransportCall(SPEC, ARGS, run)
    );
    expect(run).not.toHaveBeenCalled();
    expect(readEnvelope(r as ToolResult)).toMatchObject({ approval_required: true });
    expect((await getPreview(id))!.status).toBe("pending");
    // And the approval stays bound to the Inbox's rules.
    const early = await runWithCallerMeta(meta(), () => executeApproved(SPEC.tool, id, {}, run));
    expect(readEnvelope(early)).toMatchObject({ error: "error_approval_pending" });
  });
});

describe("in-client approval — review fixes", () => {
  it("an Inbox reject racing an in-client approve wins: nothing runs, the preview stays rejected", async () => {
    const { state, id } = await ask();
    // The owner rejects in the Inbox while the client is still asking.
    expect(await decide(id, "reject")).toMatchObject({ ok: true });
    const run = vi.fn(async () => ok());
    const r = await call(meta(), ctx(ELICIT, { state, responses: accept }), () =>
      gateTransportCall(SPEC, ARGS, run)
    );
    expect(run).not.toHaveBeenCalled();
    expect(readEnvelope(r as ToolResult)).toMatchObject({ error: "error_approval_not_found" });
    expect(await getPreview(id)).toBeNull();
    expect(await decide(id, "approve")).toMatchObject({ ok: false });
    expect(await getApprovalIndexEntry(id)).toMatchObject({ status: "rejected" });
  });

  it("an Asks first caller falling back to the Inbox is never given the approval link", async () => {
    const { state, id } = await ask();
    const run = vi.fn(async () => ok());
    const r = await call(
      meta({ access: "assist", writeAllowed: false }),
      ctx(ELICIT, { state, responses: accept }),
      () => gateTransportCall({ ...SPEC, linkToAgent: false }, ARGS, run)
    );
    expect(run).not.toHaveBeenCalled();
    const env = readEnvelope(r as ToolResult)!;
    expect(env).toMatchObject({ approval_required: true, preview_id: id });
    expect(env).not.toHaveProperty("approval_url");
    expect(JSON.stringify(env)).not.toContain("/approve/");
    expect(String(env.next_step)).toContain(APPROVALS_TAB_HINT);
    expect((await getPreview(id))!.status).toBe("pending");
  });
});

describe("in-client approval — a tool held twice (profile rule + its own send gate)", () => {
  const sendSpec: OutgoingGateSpec = {
    tool: "gmail_send",
    summarize: async (a) => ({
      summary: {
        account: "me@example.com",
        recipient: String(a.to),
        text: String(a.body),
        details: {},
      },
      preview: { to: String(a.to) },
    }),
  };
  const sendArgs = { to: "paul@example.com", subject: "Lunch", body: "Tomorrow?" };
  const tool = { name: "gmail_send", destructive: true, effect: "outbound" as const };
  const gate = {
    access: "full" as const,
    tools: null,
    approvalMode: "link" as const,
    transportApproval: true,
    rules: { gmail_send: "approval" as const },
  };

  function twice(m: CallerMeta, send: ReturnType<typeof vi.fn>, params: Record<string, unknown>) {
    return async () => {
      const r = await runGatedToolCall({
        tool,
        connectorId: "google",
        connectorLabel: "Google",
        params,
        meta: m,
        gate,
        execute: (stored) => gateOutgoingSend(sendSpec, stored, send as never),
      });
      return r.result;
    };
  }

  it("one in-client approval covers both gates: sent once, with the approved arguments", async () => {
    const m = meta();
    const send = vi.fn(async () => ok("sent"));
    const first = await call(m, ctx(ELICIT), twice(m, send, sendArgs));
    expect(isInputRequiredResult(first)).toBe(true);
    const state = (first as unknown as { requestState: string }).requestState;
    const r = await call(m, ctx(ELICIT, { state, responses: accept }), twice(m, send, sendArgs));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(sendArgs);
    expect(readEnvelope(r as ToolResult)).toMatchObject({ done: "sent" });
  });

  it("one Inbox approval covers both gates too; it never extends to other arguments", async () => {
    const m = meta();
    const send = vi.fn(async () => ok("sent"));
    const first = await runWithCallerMeta(m, twice(m, send, sendArgs));
    const id = readEnvelope(first)!.preview_id as string;
    await decide(id, "approve");
    const r = await runWithCallerMeta(m, twice(m, send, { ...sendArgs, preview_id: id }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(readEnvelope(r)).toMatchObject({ done: "sent" });

    // Inside an approved execution, an inner gate with other arguments still asks.
    const other = vi.fn(async () => ok("other"));
    const outer = await runWithCallerMeta(m, () =>
      gateTransportCall({ ...SPEC, tool: "gmail_send" }, sendArgs, async () => ok())
    );
    const id2 = readEnvelope(outer)!.preview_id as string;
    await decide(id2, "approve");
    const inner = await runWithCallerMeta(m, () =>
      gateTransportCall({ ...SPEC, tool: "gmail_send" }, { preview_id: id2 }, (stored) =>
        gateOutgoingSend(sendSpec, { ...stored, to: "someone-else@example.com" }, other)
      )
    );
    expect(other).not.toHaveBeenCalled();
    expect(readEnvelope(inner)).toMatchObject({ approval_required: true });
  });
});

describe("in-client approval — through the paths that hold calls", () => {
  it("Review before sending (own-gated send): asked in the client, sent once on accept", async () => {
    const spec: OutgoingGateSpec = {
      tool: "gmail_send",
      summarize: async (a) => ({
        summary: {
          account: "me@example.com",
          recipient: String(a.to),
          text: String(a.body),
          details: { subject: String(a.subject) },
        },
        preview: { to: String(a.to) },
        pinned: { account: "work" },
      }),
    };
    const args = { to: "paul@example.com", subject: "Lunch", body: "Tomorrow?" };
    const send = vi.fn(async () => ok("sent"));
    const first = await call(meta(), ctx(ELICIT), () => gateOutgoingSend(spec, args, send));
    expect(isInputRequiredResult(first)).toBe(true);
    const ir = first as unknown as {
      requestState: string;
      inputRequests: Record<string, { params: { message: string } }>;
    };
    const msg = ir.inputRequests[IN_CLIENT_INPUT_KEY]!.params.message;
    expect(msg).toContain('To: "paul@example.com"');
    expect(msg).toContain('subject: "Lunch"');
    expect(msg).toContain("> Tomorrow?");
    const r = await call(meta(), ctx(ELICIT, { state: ir.requestState, responses: accept }), () =>
      gateOutgoingSend(spec, args, send)
    );
    expect(send).toHaveBeenCalledTimes(1);
    // The stored payload, with the pinned account.
    expect(send).toHaveBeenCalledWith({ ...args, account: "work" });
    expect(readEnvelope(r as ToolResult)).toMatchObject({ done: "sent" });
  });

  it("the transport path (Needs approval rule): audit says approval_requested, then executed", async () => {
    const tool = { name: "calendar_create", destructive: true, effect: "outbound" as const };
    const gate = {
      access: "full" as const,
      tools: null,
      approvalMode: "link" as const,
      transportApproval: true,
      rules: { calendar_create: "approval" as const },
    };
    const m = meta();
    const execute = vi.fn(async () => ok());
    const runCall = (c: McpCallContextLike) =>
      call(m, c, async () => {
        const r = await runGatedToolCall({
          tool,
          connectorId: "google",
          connectorLabel: "Google",
          params: ARGS,
          meta: m,
          gate,
          execute,
        });
        return r.result;
      });
    const first = await runCall(ctx(ELICIT));
    expect(isInputRequiredResult(first)).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    const state = (first as unknown as { requestState: string }).requestState;
    const second = await runCall(ctx(ELICIT, { state, responses: accept }));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(readEnvelope(second as ToolResult)).toMatchObject({ done: "created" });
    await flushAuditWrites();
    const calls = (await listAuditEvents({ deviceId: "dev_lap0001" })).filter(
      (e) => e.kind === "tool_call"
    );
    expect(calls.map((e) => e.outcome).sort()).toEqual(["approval_requested", "executed"]);
  });
});
