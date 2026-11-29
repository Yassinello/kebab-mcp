/**
 * AI clients (2026-11) — through the MCP transport, for a key that is NOT an
 * `assist` device (the bootstrap key: no device entry, full access):
 *   - every tool call is audited after the response, with the client's
 *     name, the effect, the outcome, the duration and an error flag;
 *   - a 2025 client named on `initialize` is recognised on its later calls
 *     (same key, same User-Agent) and remembered in the seen-clients record;
 *   - a refused call is audited too.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const handlerMap: Record<string, (params: Record<string, unknown>) => Promise<unknown>> = {};

vi.mock("mcp-handler", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const createMcpHandler = (initFn: (server: any) => void) => {
    const server = {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      registerTool: (name: string, _config: unknown, cb: any) => {
        if (typeof cb === "function") handlerMap[name] = cb;
      },
      registerResource: vi.fn(),
      registerPrompt: vi.fn(),
    };
    initFn(server);
    return async () => new Response("ok");
  };
  return { createMcpHandler };
});

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

vi.mock("@/core/registry", () => ({
  getEnabledPacksLazy: vi.fn().mockResolvedValue([
    {
      manifest: {
        id: "context",
        tools: [
          {
            name: "my_context",
            description: "x",
            destructive: false,
            schema: {},
            handler: async () => text("profile"),
          },
          {
            name: "vault_write",
            description: "x",
            destructive: true,
            memoryWrite: true,
            schema: {},
            handler: async () => text(JSON.stringify({ error: "disk full" })),
          },
        ],
      },
    },
  ]),
  logRegistryState: vi.fn().mockResolvedValue(undefined),
  CORE_CONNECTOR_IDS: new Set<string>(),
}));

vi.mock("@/core/tool-toggles", () => ({ getDisabledTools: vi.fn().mockResolvedValue(new Set()) }));

let current: Record<string, unknown> | undefined;
let access = "full";
vi.mock("@/core/token-scope", () => ({
  resolveTokenAccess: async () => ({ kind: "full" }),
  runWithToolAccess: (_ctx: unknown, fn: () => unknown) => fn(),
  getToolAccessContext: () => undefined,
  resolveTokenSkillScope: async () => null,
  resolveCallerMeta: async (tokenId: string | null) => ({
    tokenId,
    deviceId: tokenId,
    label: null,
    profile: null,
    access,
    writeAllowed: access === "full",
  }),
  runWithCallerMeta: (meta: Record<string, unknown>, fn: () => unknown) => {
    current = meta;
    return fn();
  },
  getCallerMeta: () => current,
  runWithSkillScope: <T>(_t: unknown, fn: () => T) => fn(),
  getCurrentSkillScope: () => null,
  isSkillVisible: () => true,
  isConnectorAllowed: () => true,
}));
vi.mock("@/core/logging", () => ({
  withLogging: vi.fn((_name: string, fn: (p: Record<string, unknown>) => Promise<unknown>) => fn),
}));
vi.mock("@/core/pipeline", () => ({
  composeRequestPipeline: vi.fn(
    (_steps: unknown[], handler: (ctx: Record<string, unknown>) => Promise<Response>) =>
      (req: Request) =>
        handler({ request: req, tokenId: "b007b007", tenantId: null, requestId: "req1" })
  ),
  rehydrateStep: vi.fn(),
  firstRunGateStep: vi.fn(),
  authStep: vi.fn(() => vi.fn()),
  rateLimitStep: vi.fn(() => vi.fn()),
  hydrateCredentialsStep: vi.fn(),
}));
vi.mock("@/core/events", () => ({ on: vi.fn() }));
vi.mock("@/core/version", () => ({ VERSION: "test" }));
vi.mock("@/core/resources", () => ({ registerResources: vi.fn() }));
vi.mock("@/core/admin-token-use", () => ({ noteAdminTokenMcpUse: vi.fn() }));

let tmp: string;
const prevKv = process.env["MYMCP_KV_PATH"];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-client-audit-"));
  process.env["MYMCP_KV_PATH"] = path.join(tmp, "kv.json");
  const { resetKVStoreCache } = await import("@/core/kv-store");
  resetKVStoreCache();
  const { __resetClientSeenForTests } = await import("@/core/client-seen");
  __resetClientSeenForTests();
  access = "full";
  current = undefined;
});

afterEach(async () => {
  const { flushKVWrites, resetKVStoreCache } = await import("@/core/kv-store");
  await flushKVWrites();
  if (prevKv === undefined) delete process.env["MYMCP_KV_PATH"];
  else process.env["MYMCP_KV_PATH"] = prevKv;
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true });
});

const UA = "node";

async function post(body: unknown): Promise<void> {
  const { POST } = await import("../../app/api/[transport]/route");
  await POST(
    new Request("https://kebab.example.com/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": UA },
      body: JSON.stringify(body),
    })
  );
}

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  let v = await read();
  for (let i = 0; i < 50 && !ok(v); i++) {
    await new Promise((r) => setTimeout(r, 20));
    v = await read();
  }
  return v;
}

describe("transport — every call of every key is audited with its client", () => {
  it("a 2025 client named on initialize is recognised on its later calls", async () => {
    const { listAuditEvents } = await import("@/core/audit");
    const { readSeenClients } = await import("@/core/client-seen");
    await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "claude-ai (via mcp-remote 0.1.29)", version: "0.1.29" },
      },
    });
    await post({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "my_context", arguments: {} },
    });
    await handlerMap["my_context"]!({});

    const events = await waitFor(
      () => listAuditEvents({ deviceId: "b007b007" }),
      (e) => e.length >= 1
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      deviceId: "b007b007",
      kind: "tool_call",
      tool: "my_context",
      effect: "read",
      outcome: "executed",
      client: "Claude Desktop",
    });
    expect(typeof events[0]!.durationMs).toBe("number");
    expect(events[0]!.error).toBeUndefined();

    const seen = await waitFor(
      () => readSeenClients("b007b007"),
      (s) => s.length > 0
    );
    expect(seen.map((c) => c.name)).toEqual(["Claude Desktop"]);
  });

  it("a failed call is audited with the error flag; a refused one too", async () => {
    const { listAuditEvents } = await import("@/core/audit");
    await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "vault_write" } });
    await handlerMap["vault_write"]!({ path: "Notes/a.md", content: "secret body" });
    access = "read";
    await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "vault_write" } });
    await handlerMap["vault_write"]?.({ path: "Notes/b.md", content: "x" });

    const events = await waitFor(
      () => listAuditEvents({ deviceId: "b007b007" }),
      (e) => e.length >= 2
    );
    const failed = events.find((e) => e.outcome === "failed")!;
    expect(failed).toMatchObject({ tool: "vault_write", effect: "memory", error: true });
    expect(failed.target).toBe("Notes/a.md");
    // Never the arguments.
    expect(JSON.stringify(events)).not.toContain("secret body");
    const refused = events.find((e) => e.outcome === "refused");
    expect(refused).toMatchObject({ tool: "vault_write", error: true });
    // Without clientInfo, the User-Agent names the client.
    expect(failed.client).toBe("Node.js script");
  });
});
