/**
 * AGT-02 / AGT-06b / AGT-07 — the transport's generic approval gate, at the
 * REAL transport (real auth step, token scope, KV, access gate, approval
 * store). Only the registry is replaced by a deterministic pack:
 *   - `pb_invite`: an `outbound` tool WITHOUT its own gate (like
 *     calendar_create, github_create_issue, linear_create_issue);
 *   - `pb_read`: a plain read.
 *
 * For an `assist` device: preview, no link to the agent, nothing executed;
 * once approved, the STORED arguments run once; another device is refused;
 * confirm mode refuses; `preview_id` is in its tools/list only; the
 * device's approvalTtlSeconds; the outbound budget; the audit trail.
 * For `full`: direct execution and an unchanged schema.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const MCP_URL = "https://kebab.test/api/mcp";

const TOKENS = {
  assist: "gate-suite-assist-token",
  otherAssist: "gate-suite-other-assist-token",
  full: "gate-suite-full-token",
};

/** Arguments each handler ran with, in order. */
const ran: { tool: string; args: Record<string, unknown> }[] = [];

vi.mock("@/core/registry", async () => {
  const tool = (name: string, extra: Record<string, unknown>) => ({
    name,
    description: `Test tool ${name}.`,
    schema: { title: z.string().optional(), when: z.string().optional() },
    handler: async (args: Record<string, unknown>) => {
      ran.push({ tool: name, args });
      return { content: [{ type: "text" as const, text: JSON.stringify({ created: true }) }] };
    },
    destructive: false,
    ...extra,
  });
  const main = {
    id: "google",
    label: "Google Workspace",
    description: "test",
    requiredEnvVars: [] as string[],
    tools: [tool("pb_read", {}), tool("pb_invite", { destructive: true, effect: "outbound" })],
  };
  const packs = async () => [{ manifest: main, enabled: true, reason: "active" }];
  return {
    getEnabledPacksLazy: packs,
    logRegistryState: async () => undefined,
    resolveRegistryAsync: packs,
    isCoreConnector: (id: string) => ["skills", "admin"].includes(id),
    getKnownConnectorIds: () => ["google", "skills", "admin"],
    CORE_CONNECTOR_IDS: ["skills", "admin"],
    ALL_CONNECTOR_LOADERS: [],
  };
});

type JsonRpc = { result?: Record<string, unknown>; error?: { code: number; message: string } };

let POST: (req: Request) => Promise<Response>;
let tmp: string;
let kv: {
  get(k: string): Promise<string | null>;
  set(k: string, v: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
};
let idOf: (token: string) => string;
let approvals: typeof import("@/core/approvals");
let audit: typeof import("@/core/audit");

async function readRpc(res: Response): Promise<JsonRpc> {
  const body = await res.text();
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const data = body
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    return JSON.parse(data[data.length - 1]!) as JsonRpc;
  }
  return JSON.parse(body) as JsonRpc;
}

let nextId = 1;
function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  return POST(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    })
  );
}

type ListedTool = {
  name: string;
  description: string;
  inputSchema: { properties?: Record<string, unknown> };
};

async function listTools(token: string): Promise<ListedTool[]> {
  const msg = await readRpc(await rpc(token, "tools/list"));
  return (msg.result?.tools ?? []) as ListedTool[];
}

async function call(
  token: string,
  name: string,
  args: Record<string, unknown> = {}
): Promise<{ isError: boolean; body: Record<string, unknown>; text: string }> {
  const res = await rpc(token, "tools/call", { name, arguments: args });
  const msg = await readRpc(res);
  const result = (msg.result ?? {}) as { isError?: boolean; content?: { text?: string }[] };
  const text = result.content?.[0]?.text ?? msg.error?.message ?? "";
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { isError: result.isError === true || msg.error !== undefined, body, text };
}

const AT = "2026-11-01T00:00:00.000Z";

async function setEntry(token: string, entry: Record<string, unknown>): Promise<void> {
  await kv.set(
    `devices:${idOf(token)}`,
    JSON.stringify({ label: "Agent", createdAt: AT, ...entry })
  );
}

const ENV: Record<string, string> = {
  MCP_AUTH_TOKEN: Object.values(TOKENS).join(","),
  ADMIN_AUTH_TOKEN: "gate-suite-admin-token",
  MYMCP_RATE_LIMIT_ENABLED: "false",
  KEBAB_PUBLIC_URL: "https://kebab.test",
};
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-gate-"));
  ENV.MYMCP_KV_PATH = path.join(tmp, "kv.json");
  for (const [k, v] of Object.entries(ENV)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const kvStore = await import("@/core/kv-store");
  kvStore.resetKVStoreCache();
  kv = kvStore.getKVStore();
  const { __resetFirstRunForTests } = await import("@/core/first-run");
  __resetFirstRunForTests();
  idOf = (await import("@/core/auth")).tokenId;
  approvals = await import("@/core/approvals");
  audit = await import("@/core/audit");
  const route = await import("../../app/api/[transport]/route");
  POST = route.POST as (req: Request) => Promise<Response>;
}, 30_000);

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
});

beforeEach(async () => {
  ran.length = 0;
  delete process.env.KEBAB_APPROVAL_MODE;
  await setEntry(TOKENS.assist, { access: "assist", deviceId: "dev_gate_one" });
  await setEntry(TOKENS.otherAssist, { access: "assist", deviceId: "dev_gate_two" });
  await setEntry(TOKENS.full, { access: "full" });
});

describe("AGT-02 — the transport's approval gate for an assist device", () => {
  it("AGT-02 — preview_id is added to the schema in an assist device's tools/list only", async () => {
    const assist = (await listTools(TOKENS.assist)).find((t) => t.name === "pb_invite")!;
    expect(Object.keys(assist.inputSchema.properties ?? {}).sort()).toEqual([
      "preview_id",
      "title",
      "when",
    ]);
    expect(assist.description).toMatch(/Kebab House → Inbox/);
    // full: the schema and description are unchanged.
    const full = (await listTools(TOKENS.full)).find((t) => t.name === "pb_invite")!;
    expect(Object.keys(full.inputSchema.properties ?? {}).sort()).toEqual(["title", "when"]);
    expect(full.description).toBe("Test tool pb_invite.");
    // A read is never touched.
    const read = (await listTools(TOKENS.assist)).find((t) => t.name === "pb_read")!;
    expect(Object.keys(read.inputSchema.properties ?? {})).not.toContain("preview_id");
  });

  it("AGT-02 — first call: a preview and its id, no link for the agent, nothing executed", async () => {
    const r = await call(TOKENS.assist, "pb_invite", { title: "Board meeting", when: "Monday" });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ approval_required: true, executed: false });
    expect(r.body.preview_id).toMatch(/^[a-f0-9]{32}$/);
    expect(r.body).not.toHaveProperty("approval_url");
    expect(r.text).not.toMatch(/\/approve\//);
    expect(String(r.body.next_step)).toMatch(/Kebab House → Inbox/);
    expect(ran).toEqual([]);
    // The stored record pins the exact arguments and the requesting device.
    const rec = (await approvals.getPreview(String(r.body.preview_id)))!;
    expect(rec.payload.args).toEqual({ title: "Board meeting", when: "Monday" });
    expect(rec.requesterDeviceId).toBe("dev_gate_one");
    // The owner side has the link (Approvals tab).
    const pending = await approvals.listApprovalIndex();
    expect(pending.find((e) => e.id === rec.id)).toMatchObject({
      status: "pending",
      deviceId: "dev_gate_one",
      tool: "pb_invite",
    });
  });

  it("AGT-02 — once approved, the STORED arguments run exactly once", async () => {
    const first = await call(TOKENS.assist, "pb_invite", { title: "Lunch", when: "noon" });
    const id = String(first.body.preview_id);
    // Not approved yet: refused, still no link.
    const early = await call(TOKENS.assist, "pb_invite", { preview_id: id });
    expect(early.body.error).toBe("error_approval_pending");
    expect(early.text).not.toMatch(/\/approve\//);
    expect(ran).toEqual([]);

    await approvals.decide(id, "approve");
    const exec = await call(TOKENS.assist, "pb_invite", {
      preview_id: id,
      title: "Something else entirely",
    });
    expect(exec.isError).toBe(false);
    expect(ran).toEqual([{ tool: "pb_invite", args: { title: "Lunch", when: "noon" } }]);
    expect(exec.body).toMatchObject({
      created: true,
      approval: { preview_id: id, ignored_arguments: ["title"] },
    });

    const again = await call(TOKENS.assist, "pb_invite", { preview_id: id });
    expect(again.body.error).toBe("error_approval_already_used");
    expect(ran).toHaveLength(1);
  });

  it("AGT-02 — a preview can only be consumed by the device that created it", async () => {
    const first = await call(TOKENS.assist, "pb_invite", { title: "Mine" });
    const id = String(first.body.preview_id);
    await approvals.decide(id, "approve");
    const other = await call(TOKENS.otherAssist, "pb_invite", { preview_id: id });
    expect(other.body.error).toBe("error_approval_other_device");
    // The full token neither (it is another device too).
    // A full device runs pb_invite directly: preview_id is not in its schema,
    // so the call executes its own (empty) arguments — never the stored ones.
    await call(TOKENS.full, "pb_invite", { preview_id: id });
    expect(ran.filter((r) => r.args.title === "Mine")).toEqual([]);
    // The owner's device can.
    const mine = await call(TOKENS.assist, "pb_invite", { preview_id: id });
    expect(mine.isError).toBe(false);
    expect(ran.some((r) => r.args.title === "Mine")).toBe(true);
  });

  it("AGT-02 — assist + KEBAB_APPROVAL_MODE=confirm ⇒ refused (absent and refused on call)", async () => {
    process.env.KEBAB_APPROVAL_MODE = "confirm";
    expect((await listTools(TOKENS.assist)).map((t) => t.name)).toEqual(["pb_read"]);
    const r = await call(TOKENS.assist, "pb_invite", { title: "x" });
    expect(r.isError).toBe(true);
    // Not registered for this request, but the transport answers the gate's
    // own refusal (Profiles v3), not the SDK's "not found".
    expect(r.text).not.toMatch(/not found/);
    expect(r.text).toMatch(/KEBAB_APPROVAL_MODE=confirm/);
    expect(ran).toEqual([]);
  });

  it("AGT-02 — full ⇒ direct execution, as before (no preview)", async () => {
    const r = await call(TOKENS.full, "pb_invite", { title: "Direct" });
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ created: true });
    expect(ran).toEqual([{ tool: "pb_invite", args: { title: "Direct" } }]);
  });

  it("AGT-02 — the device's approvalTtlSeconds is the lifetime of its previews", async () => {
    await setEntry(TOKENS.assist, {
      access: "assist",
      deviceId: "dev_gate_one",
      approvalTtlSeconds: 14_400,
    });
    const r = await call(TOKENS.assist, "pb_invite", { title: "Long" });
    const rec = (await approvals.getPreview(String(r.body.preview_id)))!;
    expect(rec.expiresAt - rec.createdAt).toBe(14_400 * 1000);
    expect(String(r.body.next_step)).toMatch(/expires in 4 hours/);
  });
});

describe("AGT-06b — the outbound budget counts previews", () => {
  it("AGT-06b — over the ceiling, no preview is created and the refusal says why", async () => {
    await setEntry(TOKENS.assist, {
      access: "assist",
      deviceId: "dev_gate_budget",
      budgets: { outbound: 1 },
    });
    expect((await call(TOKENS.assist, "pb_invite", { title: "one" })).body.preview_id).toBeTruthy();
    const second = await call(TOKENS.assist, "pb_invite", { title: "two" });
    expect(second.body.error).toBe("error_budget_exhausted");
    expect(second.text).toMatch(/daily budget of messages to other people \(1 per UTC day\)/);
    const mine = (await approvals.listApprovalIndex()).filter(
      (e) => e.deviceId === "dev_gate_budget"
    );
    expect(mine).toHaveLength(1);
  });
});

describe("AGT-07 — the audit of the gate at the transport", () => {
  it("AGT-07 — tool calls and preview events, keyed by deviceId, without any argument", async () => {
    await setEntry(TOKENS.assist, { access: "assist", deviceId: "dev_gate_audit" });
    const first = await call(TOKENS.assist, "pb_invite", { title: "CONFIDENTIAL TITLE" });
    const id = String(first.body.preview_id);
    await approvals.decide(id, "approve");
    await call(TOKENS.assist, "pb_invite", { preview_id: id });
    await call(TOKENS.assist, "pb_read", { title: "query words" });
    const events = await audit.listAuditEvents({ deviceId: "dev_gate_audit" });
    const summary = events.map((e) => `${e.kind}:${e.tool ?? ""}:${e.outcome}`).sort();
    expect(summary).toEqual(
      [
        "approval:pb_invite:approved",
        "approval:pb_invite:consumed",
        "approval:pb_invite:created",
        "tool_call:pb_invite:approval_requested",
        "tool_call:pb_invite:executed",
        "tool_call:pb_read:executed",
      ].sort()
    );
    expect(events.filter((e) => e.target === `preview:${id}`).length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(events)).not.toMatch(/CONFIDENTIAL|query words/);
    const keys = await kv.list("audit:dev_gate_audit:");
    expect(keys).toHaveLength(events.length);
  });
});
