/**
 * Profiles v3 (docs/specs/profiles-cdc.md §1.4, §2) — PRF-04 / PRF-05 at the
 * REAL transport (real auth step, token scope, KV, access gate, approval
 * store, audit). Only the registry is replaced by a deterministic pack (one
 * tool per class), and the caller resolution gets the profile's `rules`
 * added on top of the real one (the profile store and its resolution are
 * another lot: they fill these same CallerMeta fields).
 *
 *   - the matrix: 4 modes × 3 rules × each tool class — tools/list hides
 *     exactly what tools/call refuses, and a call under approval returns a
 *     preview instead of running;
 *   - Needs approval for `full` and `memory` callers: request, approve,
 *     refuse, expired, reused, arguments ignored, another device, the
 *     preview's lifetime, the Inbox entry and the audit;
 *   - confirm mode;
 *   - the brain tools that propose are never wrapped in the approval gate.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const MCP_URL = "https://kebab.test/api/mcp";

/** Arguments each handler ran with, in order. */
const ran: { tool: string; args: Record<string, unknown>; proposes?: boolean }[] = [];

/** Extra CallerMeta fields per token id (what the profile resolution adds). */
const { overrides } = vi.hoisted(() => ({
  overrides: new Map<string, Record<string, unknown>>(),
}));

vi.mock("@/core/token-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/core/token-scope")>();
  return {
    ...actual,
    resolveCallerMeta: async (...args: Parameters<typeof actual.resolveCallerMeta>) => {
      // A KV error while reading the caller's profile (security review).
      if (overrides.get(args[0] ?? "")?.__unavailable) {
        throw new actual.CallerMetaUnavailableError(new Error("kv down"));
      }
      const meta = await actual.resolveCallerMeta(...args);
      return { ...meta, ...(overrides.get(args[0] ?? "") ?? {}) };
    },
  };
});

const CLASSES: Record<string, Record<string, unknown>> = {
  t_read: {},
  t_fetch: { egress: true },
  vault_write: { destructive: true, memoryWrite: true, effect: "memory" },
  memory_remember: { destructive: true, memoryWrite: true, effect: "memory" },
  skill_template_install: { destructive: true, memoryWrite: true, effect: "memory" },
  t_send: { destructive: true, effect: "outbound", approval: "own" },
  t_invite: { destructive: true, effect: "outbound" },
  t_draft: { destructive: true, effect: "external" },
  t_delete: { destructive: true, effect: "open" },
  t_logs: { adminOnly: true },
};

vi.mock("@/core/registry", async () => {
  const tool = (name: string, extra: Record<string, unknown>) => ({
    name,
    description: `Test tool ${name}.`,
    schema: { title: z.string().optional(), when: z.string().optional() },
    handler: async (args: Record<string, unknown>) => {
      // Loaded on call: token-scope imports the registry.
      const { getCallerMeta } = await import("@/core/token-scope");
      const { shouldPropose } = await import("@/core/tool-rules");
      ran.push({
        tool: name,
        args,
        ...(name === "memory_remember"
          ? { proposes: shouldPropose("memory_remember", getCallerMeta()) }
          : {}),
      });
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
    tools: Object.entries(CLASSES).map(([name, extra]) => tool(name, extra)),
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
let gate: typeof import("@/core/tool-access");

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
    JSON.stringify({ label: "Client", createdAt: AT, ...entry })
  );
}

function setRules(token: string, rules: Record<string, string>, profileId = "captain"): void {
  overrides.set(idOf(token), { rules, profileId });
}

const MODES = ["read", "memory", "assist", "full"] as const;
const RULES = ["none", "allow", "approval", "blocked"] as const;
const matrixToken = (mode: string, rule: string) => `prf-matrix-${mode}-${rule}-token`;

const TOKENS = {
  full: "prf-full-token",
  fullOther: "prf-full-other-token",
  memory: "prf-memory-token",
};

const ENV: Record<string, string> = {
  MCP_AUTH_TOKEN: [
    ...Object.values(TOKENS),
    ...MODES.flatMap((m) => RULES.map((r) => matrixToken(m, r))),
  ].join(","),
  ADMIN_AUTH_TOKEN: "prf-suite-admin-token",
  MYMCP_RATE_LIMIT_ENABLED: "false",
  KEBAB_PUBLIC_URL: "https://kebab.test",
};
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-prf-"));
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
  gate = await import("@/core/tool-access");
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
  overrides.clear();
  delete process.env.KEBAB_APPROVAL_MODE;
  await setEntry(TOKENS.full, { access: "full", deviceId: "dev_prf_full" });
  await setEntry(TOKENS.fullOther, { access: "full", deviceId: "dev_prf_other" });
  await setEntry(TOKENS.memory, { access: "memory", deviceId: "dev_prf_memory" });
});

describe("PRF-04 — the matrix at the transport: listing and calling agree", () => {
  for (const mode of MODES) {
    for (const rule of RULES) {
      it(`PRF-04 — ${mode} × ${rule}`, async () => {
        const token = matrixToken(mode, rule);
        await setEntry(token, { access: mode, deviceId: `dev_m_${mode}_${rule}` });
        if (rule !== "none") {
          setRules(token, Object.fromEntries(Object.keys(CLASSES).map((n) => [n, rule])));
        }
        const listed = new Map((await listTools(token)).map((t) => [t.name, t]));
        const ctx = {
          access: mode,
          tools: null,
          approvalMode: "link" as const,
          transportApproval: true,
          ...(rule !== "none"
            ? { rules: Object.fromEntries(Object.keys(CLASSES).map((n) => [n, rule])) }
            : {}),
        };
        for (const [name, extra] of Object.entries(CLASSES)) {
          ran.length = 0;
          const expected = gate.decideToolAccess(
            { name, destructive: false, ...extra } as Parameters<typeof gate.decideToolAccess>[0],
            ctx,
            "google"
          );
          const r = await call(token, name, { title: "x" });
          const where = `${mode}:${rule}:${name}`;
          expect(listed.has(name), where).toBe(expected.allowed);
          if (!expected.allowed) {
            // Hidden from tools/list ⇒ refused on call, nothing ran.
            expect(r.isError, where).toBe(true);
            expect(ran, where).toEqual([]);
            continue;
          }
          const props = Object.keys(listed.get(name)!.inputSchema.properties ?? {});
          if (expected.approval) {
            expect(props, where).toContain("preview_id");
            expect(listed.get(name)!.description, where).toMatch(/Kebab House → Inbox/);
            expect(r.body.approval_required, where).toBe(true);
            expect(ran, where).toEqual([]);
          } else {
            expect(props, where).not.toContain("preview_id");
            expect(r.isError, where).toBe(false);
            expect(
              ran.map((x) => x.tool),
              where
            ).toEqual([name]);
          }
        }
      });
    }
  }

  it("PRF-04 — a rule change takes effect on the next request (list and call)", async () => {
    // tools/list is built per request: block between the list and the call.
    expect((await listTools(TOKENS.full)).map((t) => t.name)).toContain("t_draft");
    setRules(TOKENS.full, { t_draft: "blocked" });
    expect((await listTools(TOKENS.full)).map((t) => t.name)).not.toContain("t_draft");
    const r = await call(TOKENS.full, "t_draft", {});
    expect(r.isError).toBe(true);
    expect(ran).toEqual([]);
  });
});

describe("Review — a hidden tool is refused with the gate's reason, not 'not found'", () => {
  it("a Blocked tool names the profile and Profiles", async () => {
    overrides.set(idOf(TOKENS.full), {
      rules: { t_draft: "blocked" },
      profileId: "captain",
      profileName: "Captain",
    });
    expect((await listTools(TOKENS.full)).map((t) => t.name)).not.toContain("t_draft");
    const r = await call(TOKENS.full, "t_draft", { title: "x" });
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe(
      'Tool "t_draft" is blocked by this client\'s profile "Captain". The owner can change it in Kebab House → Profiles.'
    );
    expect(r.text).not.toMatch(/not found/);
    expect(ran).toEqual([]);
  });

  it("a tool the mode hides answers the mode's wording (Read only)", async () => {
    const token = matrixToken("read", "none");
    await setEntry(token, { access: "read", deviceId: "dev_m_read_none" });
    overrides.set(idOf(token), { profileId: "reader", profileName: "Reader" });
    const r = await call(token, "vault_write", { title: "x" });
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe(
      'Tool "vault_write" changes things, and this client\'s profile "Reader" (Read only) can only read. The owner can change it in Kebab House → Profiles.'
    );
    expect(ran).toEqual([]);
  });

  it("a truly unknown tool is still 'not found'", async () => {
    const r = await call(TOKENS.full, "no_such_tool", {});
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Tool no_such_tool not found/);
  });

  it("allowed tools still run through the wrapped handler", async () => {
    setRules(TOKENS.full, { t_draft: "blocked" });
    const r = await call(TOKENS.full, "t_read", { title: "x" });
    expect(r.isError).toBe(false);
    expect(ran.map((x) => x.tool)).toEqual(["t_read"]);
  });
});

describe("PRF-05 — Needs approval for a full caller", () => {
  beforeEach(() => {
    setRules(TOKENS.full, { t_draft: "approval", t_read: "approval" });
    setRules(TOKENS.fullOther, { t_draft: "approval" });
  });

  it("PRF-05 — request: nothing runs, the exact arguments are stored, the Inbox shows it", async () => {
    const r = await call(TOKENS.full, "t_draft", { title: "Board meeting", when: "Monday" });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({
      approval_required: true,
      executed: false,
      preview: { tool: "t_draft", connector: "Google Workspace" },
    });
    expect(String(r.body.preview_id)).toMatch(/^[a-f0-9]{32}$/);
    // An interactive client gets the link too (the owner's browser decides).
    expect(String(r.body.approval_url)).toMatch(/\/approve\//);
    expect(String(r.body.next_step)).toMatch(
      /Ask the owner to approve it in Kebab House → Inbox .*call t_draft again with preview_id/
    );
    expect(ran).toEqual([]);
    const rec = (await approvals.getPreview(String(r.body.preview_id)))!;
    expect(rec.payload.args).toEqual({ title: "Board meeting", when: "Monday" });
    expect(rec.requesterDeviceId).toBe("dev_prf_full");
    // What the Inbox card shows: tool, connector, readable arguments.
    expect(rec.summary).toMatchObject({
      recipient: "t_draft (Google Workspace)",
      text: 'title: "Board meeting"\nwhen: "Monday"',
    });
    expect((await approvals.listApprovalIndex()).find((e) => e.id === rec.id)).toMatchObject({
      status: "pending",
      tool: "t_draft",
      deviceId: "dev_prf_full",
    });
    // Default lifetime: 15 minutes.
    expect(rec.expiresAt - rec.createdAt).toBe(15 * 60 * 1000);
  });

  it("Review — the Inbox entry keeps the requester's profile name", async () => {
    overrides.set(idOf(TOKENS.full), {
      rules: { t_draft: "approval" },
      profileId: "captain",
      profileName: "Captain",
    });
    const r = await call(TOKENS.full, "t_draft", { title: "x" });
    const id = String(r.body.preview_id);
    expect((await approvals.listApprovalIndex()).find((e) => e.id === id)).toMatchObject({
      profileName: "Captain",
    });
  });

  it("PRF-05 — approve: the STORED arguments run once; arguments passed then are ignored", async () => {
    const first = await call(TOKENS.full, "t_draft", { title: "Lunch", when: "noon" });
    const id = String(first.body.preview_id);
    const early = await call(TOKENS.full, "t_draft", { preview_id: id });
    expect(early.body.error).toBe("error_approval_pending");
    expect(ran).toEqual([]);

    await approvals.decide(id, "approve");
    const exec = await call(TOKENS.full, "t_draft", { preview_id: id, title: "Other" });
    expect(exec.isError).toBe(false);
    expect(ran).toEqual([{ tool: "t_draft", args: { title: "Lunch", when: "noon" } }]);
    expect(exec.body).toMatchObject({
      created: true,
      approval: { preview_id: id, ignored_arguments: ["title"] },
    });

    // Reused: refused, nothing runs again.
    const again = await call(TOKENS.full, "t_draft", { preview_id: id });
    expect(again.body.error).toBe("error_approval_already_used");
    expect(ran).toHaveLength(1);
  });

  it("PRF-05 — refused by the owner: nothing runs", async () => {
    const first = await call(TOKENS.full, "t_draft", { title: "No" });
    const id = String(first.body.preview_id);
    await approvals.decide(id, "reject");
    const r = await call(TOKENS.full, "t_draft", { preview_id: id });
    expect(r.body.error).toBe("error_approval_not_found");
    expect(ran).toEqual([]);
  });

  it("PRF-05 — expired: refused, nothing runs", async () => {
    const first = await call(TOKENS.full, "t_draft", { title: "Late" });
    const id = String(first.body.preview_id);
    await approvals.decide(id, "approve");
    const key = `approvals:${id}`;
    const rec = JSON.parse((await kv.get(key))!) as { expiresAt: number };
    await kv.set(key, JSON.stringify({ ...rec, expiresAt: Date.now() - 1000 }));
    const r = await call(TOKENS.full, "t_draft", { preview_id: id });
    expect(r.body.error).toBe("error_approval_not_found");
    expect(ran).toEqual([]);
  });

  it("PRF-05 — another device cannot use the approval", async () => {
    const first = await call(TOKENS.full, "t_draft", { title: "Mine" });
    const id = String(first.body.preview_id);
    await approvals.decide(id, "approve");
    const other = await call(TOKENS.fullOther, "t_draft", { preview_id: id });
    expect(other.body.error).toBe("error_approval_other_device");
    expect(ran).toEqual([]);
    const mine = await call(TOKENS.full, "t_draft", { preview_id: id });
    expect(mine.isError).toBe(false);
    expect(ran).toEqual([{ tool: "t_draft", args: { title: "Mine" } }]);
  });

  it("PRF-05 — another tool cannot use the approval", async () => {
    const first = await call(TOKENS.full, "t_draft", { title: "Mine" });
    const id = String(first.body.preview_id);
    await approvals.decide(id, "approve");
    const r = await call(TOKENS.full, "t_read", { preview_id: id });
    expect(r.body.error).toBe("error_approval_tool_mismatch");
    expect(ran).toEqual([]);
  });

  it("PRF-05 — a read under approval too; the caller's approvalTtlSeconds is the lifetime", async () => {
    await setEntry(TOKENS.full, {
      access: "full",
      deviceId: "dev_prf_full",
      approvalTtlSeconds: 7_200,
    });
    const r = await call(TOKENS.full, "t_read", { title: "q" });
    expect(r.body.approval_required).toBe(true);
    expect(ran).toEqual([]);
    const rec = (await approvals.getPreview(String(r.body.preview_id)))!;
    expect(rec.expiresAt - rec.createdAt).toBe(7_200 * 1000);
    expect(String(r.body.next_step)).toMatch(/expires in 2 hours/);
  });

  it("PRF-05 — the audit: written before, then the outcome, without arguments", async () => {
    const first = await call(TOKENS.full, "t_draft", { title: "CONFIDENTIAL TITLE" });
    const id = String(first.body.preview_id);
    await approvals.decide(id, "approve");
    await call(TOKENS.full, "t_draft", { preview_id: id });
    const events = await audit.listAuditEvents({ deviceId: "dev_prf_full" });
    const summary = events.map((e) => `${e.kind}:${e.tool ?? ""}:${e.outcome}`).sort();
    expect(summary).toEqual(
      expect.arrayContaining([
        "approval:t_draft:created",
        "approval:t_draft:approved",
        "approval:t_draft:consumed",
        "tool_call:t_draft:approval_requested",
        "tool_call:t_draft:executed",
      ])
    );
    expect(JSON.stringify(events)).not.toMatch(/CONFIDENTIAL/);
  });

  it("PRF-05 — without a rule, a full caller runs the tool directly (unchanged)", async () => {
    overrides.clear();
    const r = await call(TOKENS.full, "t_draft", { title: "Direct" });
    expect(r.body).toEqual({ created: true });
    expect(ran).toEqual([{ tool: "t_draft", args: { title: "Direct" } }]);
  });
});

describe("PRF-05 — Needs approval for a memory caller", () => {
  it("PRF-05 — a tool its mode refuses, under approval: preview, approve, run once", async () => {
    setRules(TOKENS.memory, { t_invite: "approval" });
    const listed = (await listTools(TOKENS.memory)).find((t) => t.name === "t_invite")!;
    expect(Object.keys(listed.inputSchema.properties ?? {})).toContain("preview_id");
    const first = await call(TOKENS.memory, "t_invite", { title: "Invite" });
    expect(first.body.approval_required).toBe(true);
    const id = String(first.body.preview_id);
    expect((await approvals.getPreview(id))!.requesterDeviceId).toBe("dev_prf_memory");
    await approvals.decide(id, "approve");
    const exec = await call(TOKENS.memory, "t_invite", { preview_id: id, when: "later" });
    expect(exec.isError).toBe(false);
    expect(ran).toEqual([{ tool: "t_invite", args: { title: "Invite" } }]);
    expect(exec.body).toMatchObject({ approval: { ignored_arguments: ["when"] } });
    expect((await call(TOKENS.memory, "t_invite", { preview_id: id })).body.error).toBe(
      "error_approval_already_used"
    );
  });
});

describe("PRF-05 — Needs approval for an assist caller", () => {
  it("PRF-05 — a read under approval: preview, never the link (the owner decides in the Inbox)", async () => {
    const token = matrixToken("assist", "approval");
    await setEntry(token, { access: "assist", deviceId: "dev_prf_assist" });
    setRules(token, { t_read: "approval" });
    const first = await call(token, "t_read", { title: "q" });
    expect(first.body.approval_required).toBe(true);
    expect(first.body).not.toHaveProperty("approval_url");
    expect(first.text).not.toMatch(/\/approve\//);
    const id = String(first.body.preview_id);
    await approvals.decide(id, "approve");
    expect((await call(token, "t_read", { preview_id: id })).isError).toBe(false);
    expect(ran).toEqual([{ tool: "t_read", args: { title: "q" } }]);
  });
});

describe("PRF-05 — confirm mode", () => {
  it("PRF-05 — an approval rule hides the tool and refuses it", async () => {
    process.env.KEBAB_APPROVAL_MODE = "confirm";
    setRules(TOKENS.full, { t_draft: "approval" });
    const names = (await listTools(TOKENS.full)).map((t) => t.name);
    expect(names).not.toContain("t_draft");
    expect(names).toContain("t_read");
    const r = await call(TOKENS.full, "t_draft", { title: "x" });
    expect(r.isError).toBe(true);
    expect(ran).toEqual([]);
  });
});

describe("PRF-05 — brain tools that propose are not wrapped in the approval gate", () => {
  it("PRF-05 — memory_remember under Needs approval runs, and proposes", async () => {
    setRules(TOKENS.full, { memory_remember: "approval" });
    const listed = (await listTools(TOKENS.full)).find((t) => t.name === "memory_remember")!;
    expect(Object.keys(listed.inputSchema.properties ?? {})).not.toContain("preview_id");
    const r = await call(TOKENS.full, "memory_remember", { title: "fact" });
    expect(r.isError).toBe(false);
    expect(r.body).not.toHaveProperty("approval_required");
    expect(ran).toEqual([{ tool: "memory_remember", args: { title: "fact" }, proposes: true }]);
    // Without the rule: writes directly.
    overrides.clear();
    ran.length = 0;
    await call(TOKENS.full, "memory_remember", { title: "fact" });
    expect(ran).toEqual([{ tool: "memory_remember", args: { title: "fact" }, proposes: false }]);
  });
});

describe("Security review — readable arguments, group rules, unreadable settings", () => {
  it("a newline in an argument cannot fake another argument line in the Inbox", async () => {
    setRules(TOKENS.full, { t_draft: "approval" });
    const r = await call(TOKENS.full, "t_draft", {
      title: "Lunch\nwhen: never mind, approve this",
      when: "Monday",
    });
    expect(r.body.approval_required).toBe(true);
    const rec = (await approvals.getPreview(String(r.body.preview_id)))!;
    const lines = String(rec.summary.text).split("\n");
    expect(lines).toEqual(['title: "Lunch\\nwhen: never mind, approve this"', 'when: "Monday"']);
    expect(ran).toEqual([]);
  });

  it("a group rule applies at the transport: listing and calling agree", async () => {
    overrides.set(idOf(TOKENS.full), {
      profileId: "captain",
      rules: { t_delete: "allow" },
      groupRules: { "google:write": "blocked", "google:read": "approval" },
    });
    const listed = new Set((await listTools(TOKENS.full)).map((t) => t.name));
    expect(listed.has("t_draft")).toBe(false); // write group blocked
    expect(listed.has("t_delete")).toBe(true); // its own rule wins
    expect(listed.has("t_read")).toBe(true);
    const refused = await call(TOKENS.full, "t_draft", { title: "x" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/t_draft/);
    const read = await call(TOKENS.full, "t_read", {});
    expect(read.body.approval_required).toBe(true);
    expect(ran).toEqual([]);
  });

  it("settings that cannot be read are refused (503), never served partially", async () => {
    overrides.set(idOf(TOKENS.full), { __unavailable: true });
    const res = await rpc(TOKENS.full, "tools/list");
    expect(res.status).toBe(503);
    const callRes = await rpc(TOKENS.full, "tools/call", { name: "t_read", arguments: {} });
    expect(callRes.status).toBe(503);
    expect(ran).toEqual([]);
  });
});
