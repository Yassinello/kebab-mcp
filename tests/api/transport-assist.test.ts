/**
 * AGT-01 / AGT-03 / AGT-04 / AGT-06a — the `assist` level, tool lists,
 * managed tokens, tenant header refusal, suspension and expiry, at the REAL
 * transport (and at the skills bundle route).
 *
 * No mcp-handler / SDK / pipeline mock: real auth step, real token-scope,
 * real KV, real access gate. Only the registry is replaced, by deterministic
 * packs (one tool per row of personal brain spec §7.2) plus the real
 * API-connections and Custom Tools connectors.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const MCP_URL = "https://kebab.test/api/mcp";
const BUNDLE_URL = "https://kebab.test/api/skills/bundle";

const TOKENS = {
  /** Legacy static token, never labelled. */
  legacy: "assist-suite-legacy-token",
  /** Legacy token whose device entry says `assist`. */
  assist: "assist-suite-agent-token",
  /** Managed tokens (prefix). */
  managed: `kbm_${"1".repeat(64)}`,
  managedAssist: `kbm_${"2".repeat(64)}`,
  managedGone: `kbm_${"3".repeat(64)}`,
  full: "assist-suite-full-token",
};

/** Calls that reached a handler: `<tool>` in order. */
const ran: string[] = [];

vi.mock("@/core/registry", async () => {
  const tool = (name: string, extra: Record<string, unknown>) => ({
    name,
    description: `Test tool ${name}.`,
    schema: {},
    handler: async () => {
      ran.push(name);
      return { content: [{ type: "text" as const, text: `ran:${name}` }] };
    },
    destructive: false,
    ...extra,
  });
  // Connector ids are the ones Custom Tools may call (runner allowlist).
  const main = {
    id: "google",
    label: "Main test pack",
    description: "test",
    requiredEnvVars: [] as string[],
    tools: [
      tool("pb_read", {}),
      tool("pb_browse", { egress: true }),
      tool("pb_note", { destructive: true, memoryWrite: true, effect: "memory" }),
      tool("pb_send", { destructive: true, effect: "outbound", approval: "own" }),
      tool("pb_invite", { destructive: true, effect: "outbound" }),
      tool("pb_draft", { destructive: true, effect: "external" }),
      tool("pb_delete", { destructive: true, effect: "open" }),
      tool("pb_operator", { adminOnly: true }),
    ],
  };
  const other = {
    id: "slack",
    label: "Other test pack",
    description: "test",
    requiredEnvVars: [] as string[],
    tools: [tool("other_read", {}), tool("other_draft", { destructive: true, effect: "external" })],
  };
  // A scope-exempt core connector: a tool list never hides its tools.
  const core = {
    id: "skills",
    label: "Core test pack",
    description: "test",
    core: true,
    requiredEnvVars: [] as string[],
    tools: [tool("core_read", {}), tool("core_fetch", { egress: true })],
  };
  // The dynamic connectors are loaded at call time (not in this factory):
  // the Custom Tools manifest imports this mocked module itself.
  const packs = async () => {
    const { apiConnectionsConnector } = await import("@/connectors/api/manifest");
    const { customToolsConnector } = await import("@/connectors/custom-tools/manifest");
    return [main, other, core, apiConnectionsConnector, customToolsConnector].map((m) => ({
      manifest: m,
      enabled: true,
      reason: "active",
    }));
  };
  return {
    getEnabledPacksLazy: packs,
    logRegistryState: async () => undefined,
    resolveRegistryAsync: packs,
    isCoreConnector: (id: string) => ["skills", "admin"].includes(id),
    getKnownConnectorIds: () => ["google", "slack", "skills", "admin", "api-connections"],
    CORE_CONNECTOR_IDS: ["skills", "admin"],
    ALL_CONNECTOR_LOADERS: [],
  };
});

vi.mock("@/connectors/api/lib/invoke", () => ({
  invokeApiTool: vi.fn(async (_c: unknown, t: { name: string }) => {
    ran.push(t.name);
    return {
      ok: true,
      status: 200,
      url: "https://api.example.com/x",
      body: "{}",
      truncated: false,
    };
  }),
}));

type JsonRpc = {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

let POST: (req: Request) => Promise<Response>;
let BUNDLE: (req: Request) => Promise<Response>;
let tmp: string;
let kv: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> };
let idOf: (token: string) => string;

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
function rpc(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {}
): Promise<Response> {
  return POST(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    })
  );
}

async function listTools(token: string): Promise<string[]> {
  const res = await rpc(token, "tools/list");
  expect(res.status).toBe(200);
  const msg = await readRpc(res);
  return ((msg.result?.tools ?? []) as { name: string }[]).map((t) => t.name).sort();
}

async function callTool(
  token: string,
  name: string
): Promise<{ status: number; isError: boolean; text: string }> {
  const res = await rpc(token, "tools/call", { name, arguments: {} });
  if (res.status !== 200) return { status: res.status, isError: true, text: await res.text() };
  const msg = await readRpc(res);
  const result = (msg.result ?? {}) as { isError?: boolean; content?: { text?: string }[] };
  return {
    status: res.status,
    isError: result.isError === true || msg.error !== undefined,
    text: result.content?.[0]?.text ?? msg.error?.message ?? "",
  };
}

function bundle(token: string, headers: Record<string, string> = {}): Promise<Response> {
  return BUNDLE(
    new Request(BUNDLE_URL, { headers: { authorization: `Bearer ${token}`, ...headers } })
  );
}

const AT = "2026-11-01T00:00:00.000Z";

async function setEntry(token: string, entry: Record<string, unknown> | null): Promise<void> {
  const key = `devices:${idOf(token)}`;
  if (entry === null) await (kv as unknown as { delete(k: string): Promise<void> }).delete(key);
  else await kv.set(key, JSON.stringify({ label: "Agent", createdAt: AT, ...entry }));
}

const ENV: Record<string, string> = {
  MCP_AUTH_TOKEN: Object.values(TOKENS).join(","),
  // A separate admin token: the device keys do not open the dashboard.
  ADMIN_AUTH_TOKEN: "assist-suite-admin-token",
  MYMCP_RATE_LIMIT_ENABLED: "false",
};
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-assist-"));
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

  const tool = (name: string, method: string, destructive: boolean) => ({
    id: `tool_${name}`,
    connectionId: "conn_1",
    name,
    description: `API tool ${name}.`,
    method,
    pathTemplate: "/x",
    arguments: [],
    queryTemplate: {},
    bodyTemplate: "",
    readOrWrite: "read",
    destructive,
    timeoutMs: 30000,
    createdAt: AT,
    updatedAt: AT,
  });
  await kv.set(
    "api:connections",
    JSON.stringify([
      {
        id: "conn_1",
        name: "API",
        baseUrl: "https://api.example.com",
        auth: { type: "none" },
        headers: {},
        timeoutMs: 30000,
        createdAt: AT,
        updatedAt: AT,
      },
    ])
  );
  await kv.set(
    "api:tools",
    JSON.stringify([
      tool("api_get", "GET", false),
      // Stored before AGT-03: a POST flagged non-destructive.
      tool("api_post_legacy", "POST", false),
      tool("api_delete", "DELETE", true),
    ])
  );
  const custom = (id: string, destructive: boolean, steps: string[]) => ({
    id,
    description: `Custom tool ${id}.`,
    destructive,
    inputs: [],
    steps: steps.map((toolName) => ({ kind: "tool", toolName, args: {} })),
    estimatedCost: 0,
    createdAt: AT,
    updatedAt: AT,
  });
  await kv.set(
    "custom-tools:all",
    JSON.stringify([
      custom("ct_reads", false, ["pb_read", "other_read"]),
      // Stored non-destructive, yet one step writes to a third-party app.
      custom("ct_hidden_write", false, ["pb_read", "pb_draft"]),
      custom("ct_api_post", false, ["api_post_legacy"]),
      custom("ct_nested", false, ["ct_hidden_write"]),
      custom("ct_destructive", true, ["pb_read"]),
    ])
  );

  const route = await import("../../app/api/[transport]/route");
  POST = route.POST as (req: Request) => Promise<Response>;
  const bundleRoute = await import("../../app/api/skills/bundle/route");
  BUNDLE = bundleRoute.GET as (req: Request) => Promise<Response>;
}, 30_000);

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fs.rm(tmp, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

beforeEach(async () => {
  ran.length = 0;
  await setEntry(TOKENS.legacy, null);
  await setEntry(TOKENS.assist, { access: "assist" });
  await setEntry(TOKENS.managed, { access: "memory", managed: true });
  await setEntry(TOKENS.managedAssist, { access: "assist", managed: true });
  await setEntry(TOKENS.managedGone, null);
  await setEntry(TOKENS.full, { access: "full" });
});

const PACK_ALL = [
  "pb_read",
  "pb_browse",
  "pb_note",
  "pb_send",
  "pb_invite",
  "pb_draft",
  "pb_delete",
  "pb_operator",
  "other_read",
  "other_draft",
  "core_read",
  "core_fetch",
];
const DYNAMIC_ALL = [
  "api_get",
  "api_post_legacy",
  "api_delete",
  "ct_reads",
  "ct_hidden_write",
  "ct_api_post",
  "ct_nested",
  "ct_destructive",
];

describe("AGT-01 — an assist token at the transport", () => {
  it("AGT-01 — without a tool list, tools/list has no open, external, egress or memory tool", async () => {
    const tools = await listTools(TOKENS.assist);
    // Plain reads, and the sends that wait for the owner's approval: its own
    // gate (pb_send) or, since lot A3 (AGT-02), the transport's (pb_invite).
    expect(tools).toEqual(["core_read", "other_read", "pb_invite", "pb_read", "pb_send"].sort());
    for (const hidden of [
      "pb_browse", // egress read
      "core_fetch", // egress read of a core connector
      "pb_note", // memory
      "pb_draft", // external
      "other_draft",
      "pb_delete", // open
      "pb_operator", // adminOnly
      ...DYNAMIC_ALL, // API tools and Custom Tools: egress reads or open
    ]) {
      expect(tools, hidden).not.toContain(hidden);
    }
  });

  it("AGT-01 — every hidden tool is refused when called by name, and nothing runs", async () => {
    for (const name of ["pb_note", "pb_draft", "pb_delete", "pb_operator"]) {
      const res = await callTool(TOKENS.assist, name);
      expect(res.isError, name).toBe(true);
    }
    // Lot A3 (AGT-02): pb_invite is no longer refused — it is put under
    // approval, and still nothing runs.
    const invite = await callTool(TOKENS.assist, "pb_invite");
    expect(JSON.parse(invite.text)).toMatchObject({ approval_required: true, executed: false });
    expect(ran).toEqual([]);
    const ok = await callTool(TOKENS.assist, "pb_send");
    expect(ok.isError).toBe(false);
    expect(ran).toEqual(["pb_send"]);
  });

  it("AGT-01 — full keeps everything, including the newly classified outbound tools", async () => {
    expect(await listTools(TOKENS.full)).toEqual([...PACK_ALL, ...DYNAMIC_ALL].sort());
    const res = await callTool(TOKENS.full, "pb_invite");
    expect(res.isError).toBe(false);
    expect(ran).toEqual(["pb_invite"]);
  });

  it("AGT-01 — in KEBAB_APPROVAL_MODE=confirm an assist token gets no sending tool; full is unchanged", async () => {
    process.env.KEBAB_APPROVAL_MODE = "confirm";
    try {
      expect(await listTools(TOKENS.assist)).toEqual(["core_read", "other_read", "pb_read"]);
      expect(await listTools(TOKENS.full)).toContain("pb_send");
      const sent = await callTool(TOKENS.full, "pb_send");
      expect(sent.isError).toBe(false);
    } finally {
      delete process.env.KEBAB_APPROVAL_MODE;
    }
  });
});

describe("AGT-04 — the per-token tool list at the transport", () => {
  it("AGT-04 — a listed egress read and a listed external write appear for assist; open never does", async () => {
    await setEntry(TOKENS.assist, {
      access: "assist",
      tools: ["pb_read", "pb_browse", "pb_draft", "pb_delete", "pb_note", "pb_send", "pb_operator"],
    });
    expect(await listTools(TOKENS.assist)).toEqual(
      // core_read: scope-exempt core connector, never hidden by a list.
      ["core_read", "pb_browse", "pb_draft", "pb_read", "pb_send"].sort()
    );
    expect((await callTool(TOKENS.assist, "pb_draft")).isError).toBe(false);
    expect((await callTool(TOKENS.assist, "pb_browse")).isError).toBe(false);
    expect((await callTool(TOKENS.assist, "pb_delete")).isError).toBe(true);
    expect(ran).toEqual(["pb_draft", "pb_browse"]);
  });

  it("AGT-04 — a tool outside the list is absent and refused on call, at every level", async () => {
    for (const access of ["read", "memory", "assist", "full"] as const) {
      ran.length = 0;
      await setEntry(TOKENS.assist, { access, tools: ["pb_read"] });
      const tools = await listTools(TOKENS.assist);
      // The scope-exempt core connector is never hidden by a list; its
      // egress read still needs to be listed for an `assist` device.
      expect(tools, access).toEqual(
        access === "assist" ? ["core_read", "pb_read"] : ["core_fetch", "core_read", "pb_read"]
      );
      const res = await callTool(TOKENS.assist, "other_read");
      expect(res.isError, access).toBe(true);
      expect(ran, access).toEqual([]);
    }
  });

  it("AGT-04 — the list intersects with the connector allowlist", async () => {
    await setEntry(TOKENS.full, {
      access: "full",
      connectors: ["google"],
      tools: ["pb_read", "pb_draft", "other_read", "other_draft"],
    });
    // `slack` tools are listed but their connector is out of scope.
    expect(await listTools(TOKENS.full)).toEqual(
      ["core_read", "core_fetch", "pb_draft", "pb_read"].sort()
    );
    expect((await callTool(TOKENS.full, "other_read")).isError).toBe(true);
    expect(ran).toEqual([]);
  });

  it("AGT-04 — a core connector's egress tool still needs to be listed for assist", async () => {
    await setEntry(TOKENS.assist, { access: "assist", tools: [] });
    expect(await listTools(TOKENS.assist)).toEqual(["core_read"]);
    await setEntry(TOKENS.assist, { access: "assist", tools: ["core_fetch"] });
    expect(await listTools(TOKENS.assist)).toEqual(["core_fetch", "core_read"]);
  });

  it("AGT-04 — a corrupt entry (malformed tools) is closed: read tools only, as today", async () => {
    await kv.set(
      `devices:${idOf(TOKENS.assist)}`,
      JSON.stringify({ label: "Agent", createdAt: AT, access: "full", tools: "everything" })
    );
    // Fail closed: scoped to the scope-exempt core connector, read level.
    expect(await listTools(TOKENS.assist)).toEqual(["core_fetch", "core_read"]);
  });
});

describe("AGT-03 — dynamic tools at the transport", () => {
  it("AGT-03 — a stored POST tool flagged non-destructive is refused for assist, unchanged for read / memory / full", async () => {
    await setEntry(TOKENS.assist, {
      access: "assist",
      tools: ["api_get", "api_post_legacy", "api_delete"],
    });
    // Listed or not, a non-GET API tool is open for an unattended agent.
    expect(await listTools(TOKENS.assist)).toEqual(["api_get", "core_read"]);
    const refused = await callTool(TOKENS.assist, "api_post_legacy");
    expect(refused.isError).toBe(true);
    expect((await callTool(TOKENS.assist, "api_get")).isError).toBe(false);
    expect(ran).toEqual(["api_get"]);

    for (const access of ["read", "memory", "full"] as const) {
      ran.length = 0;
      await setEntry(TOKENS.assist, { access });
      expect(await listTools(TOKENS.assist), access).toContain("api_post_legacy");
      expect((await callTool(TOKENS.assist, "api_post_legacy")).isError, access).toBe(false);
      expect(ran, access).toEqual(["api_post_legacy"]);
    }
  });

  it("AGT-03 — a GET API tool is an egress read for assist: only when listed", async () => {
    expect(await listTools(TOKENS.assist)).not.toContain("api_get");
    expect((await callTool(TOKENS.assist, "api_get")).isError).toBe(true);
  });

  it("AGT-03 — a Custom Tool with a destructive step is open for assist, whatever its stored flag", async () => {
    await setEntry(TOKENS.assist, { access: "assist", tools: [...PACK_ALL, ...DYNAMIC_ALL] });
    const tools = await listTools(TOKENS.assist);
    // Only the Custom Tool made of plain reads is offered (as an egress read).
    expect(tools).toContain("ct_reads");
    for (const open of ["ct_hidden_write", "ct_api_post", "ct_nested", "ct_destructive"]) {
      expect(tools, open).not.toContain(open);
      expect((await callTool(TOKENS.assist, open)).isError, open).toBe(true);
    }
    expect(ran).toEqual([]);
    // read / memory / full: the stored flag decides, as before.
    await setEntry(TOKENS.assist, { access: "read" });
    const readTools = await listTools(TOKENS.assist);
    expect(readTools).toEqual(expect.arrayContaining(["ct_reads", "ct_hidden_write", "ct_nested"]));
    expect(readTools).not.toContain("ct_destructive");
  });

  it("AGT-03 — every step of a Custom Tool goes back through the gate with the caller's context", async () => {
    // Listed, and so is its first step — but not the second one.
    await setEntry(TOKENS.assist, { access: "assist", tools: ["ct_reads", "pb_read"] });
    const partial = await callTool(TOKENS.assist, "ct_reads");
    expect(partial.isError).toBe(true);
    expect(partial.text).toMatch(/other_read/);
    expect(partial.text).toMatch(/not on this client's tool list/);
    expect(ran).toEqual(["pb_read"]);

    ran.length = 0;
    await setEntry(TOKENS.assist, {
      access: "assist",
      tools: ["ct_reads", "pb_read", "other_read"],
    });
    const ok = await callTool(TOKENS.assist, "ct_reads");
    expect(ok.isError).toBe(false);
    expect(ran).toEqual(["pb_read", "other_read"]);

    // A `read` device calling a stored non-destructive Custom Tool whose step
    // writes: the step is refused (existing behaviour, same gate).
    ran.length = 0;
    await setEntry(TOKENS.assist, { access: "read" });
    const res = await callTool(TOKENS.assist, "ct_hidden_write");
    expect(res.isError).toBe(true);
    expect(ran).toEqual(["pb_read"]);
  });
});

describe("AGT-04 — managed tokens", () => {
  it("AGT-04 — a managed token with its entry is served at its level", async () => {
    expect(await listTools(TOKENS.managed)).toEqual(
      expect.arrayContaining(["pb_read", "pb_note", "pb_browse"])
    );
    expect(await listTools(TOKENS.managed)).not.toContain("pb_send");
  });

  it("AGT-04 — a managed token whose entry was deleted gets 401 (never full)", async () => {
    const res = await rpc(TOKENS.managedGone, "tools/list");
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/no settings on this instance/);
    await setEntry(TOKENS.managed, null);
    expect((await rpc(TOKENS.managed, "tools/list")).status).toBe(401);
    expect(
      (await rpc(TOKENS.managed, "tools/call", { name: "pb_delete", arguments: {} })).status
    ).toBe(401);
    expect((await bundle(TOKENS.managed)).status).toBe(401);
    expect(ran).toEqual([]);
  });

  it("AGT-04 — a managed token with an unreadable entry gets 401", async () => {
    await kv.set(`devices:${idOf(TOKENS.managed)}`, "{not json");
    expect((await rpc(TOKENS.managed, "tools/list")).status).toBe(401);
    await kv.set(
      `devices:${idOf(TOKENS.managed)}`,
      JSON.stringify({ label: "x", createdAt: AT, managed: true, budgets: { outbound: "many" } })
    );
    expect((await rpc(TOKENS.managed, "tools/list")).status).toBe(401);
  });

  it("AGT-04 — a legacy token without an entry is still full", async () => {
    expect(await listTools(TOKENS.legacy)).toEqual([...PACK_ALL, ...DYNAMIC_ALL].sort());
    const res = await callTool(TOKENS.legacy, "pb_delete");
    expect(res.isError).toBe(false);
    expect((await bundle(TOKENS.legacy)).status).toBe(200);
  });
});

describe("AGT-04 — tenant header", () => {
  const TENANT = { "x-kebab-tenant": "acme" };
  const LEGACY_TENANT = { "x-mymcp-tenant": "acme" };

  it("AGT-04 — an assist token with a tenant header is refused (403), on both spellings", async () => {
    for (const headers of [TENANT, LEGACY_TENANT]) {
      const res = await rpc(TOKENS.assist, "tools/list", {}, headers);
      expect(res.status).toBe(403);
      expect(await res.text()).toMatch(/tenant header/);
    }
    expect((await bundle(TOKENS.assist, TENANT)).status).toBe(403);
  });

  it("AGT-04 — a managed token with a tenant header is refused (403), whatever its level", async () => {
    expect((await rpc(TOKENS.managed, "tools/list", {}, TENANT)).status).toBe(403);
    expect((await rpc(TOKENS.managedAssist, "tools/list", {}, TENANT)).status).toBe(403);
    // Even when its entry is gone: 401 comes first.
    expect((await rpc(TOKENS.managedGone, "tools/list", {}, TENANT)).status).toBe(401);
  });

  it("AGT-04 — legacy tokens keep their tenant header", async () => {
    expect((await rpc(TOKENS.legacy, "tools/list", {}, TENANT)).status).toBe(200);
    expect((await rpc(TOKENS.full, "tools/list", {}, TENANT)).status).toBe(200);
    expect((await bundle(TOKENS.legacy, TENANT)).status).toBe(200);
  });

  it("AGT-04 — without a tenant header the assist and managed tokens are served", async () => {
    expect((await rpc(TOKENS.assist, "tools/list")).status).toBe(200);
    expect((await rpc(TOKENS.managedAssist, "tools/list")).status).toBe(200);
  });
});

describe("AGT-06a — suspension and expiry, on every route that accepts an MCP token", () => {
  it("AGT-06a — a suspended token gets 401 on the transport and on the skills bundle", async () => {
    await setEntry(TOKENS.full, { access: "full", suspendedAt: "2026-11-20T00:00:00.000Z" });
    const res = await rpc(TOKENS.full, "tools/list");
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/suspended/);
    expect((await rpc(TOKENS.full, "tools/call", { name: "pb_read", arguments: {} })).status).toBe(
      401
    );
    const b = await bundle(TOKENS.full);
    expect(b.status).toBe(401);
    expect(ran).toEqual([]);
  });

  it("AGT-06a — an expired token gets 401 on the transport and on the skills bundle", async () => {
    await setEntry(TOKENS.assist, { access: "assist", expiresAt: "2020-01-01T00:00:00.000Z" });
    const res = await rpc(TOKENS.assist, "tools/list");
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/expired/);
    expect((await bundle(TOKENS.assist)).status).toBe(401);
    // Not yet expired: served.
    await setEntry(TOKENS.assist, { access: "assist", expiresAt: "2099-01-01T00:00:00.000Z" });
    expect((await rpc(TOKENS.assist, "tools/list")).status).toBe(200);
    expect((await bundle(TOKENS.assist)).status).toBe(200);
  });

  it("AGT-06a — a revoked token still gets 401 on both routes", async () => {
    await setEntry(TOKENS.full, { revokedAt: "2026-11-20T00:00:00.000Z" });
    expect((await rpc(TOKENS.full, "tools/list")).status).toBe(401);
    expect((await bundle(TOKENS.full)).status).toBe(401);
  });

  it("AGT-06a — suspend then resume restores the same tools, with identical settings", async () => {
    const { suspendDevice, resumeDevice } = await import("@/core/devices");
    const id = idOf(TOKENS.assist);
    await setEntry(TOKENS.assist, {
      access: "assist",
      tools: ["pb_read", "pb_browse", "pb_draft"],
      connectors: ["google"],
    });
    const key = `devices:${id}`;
    const before = JSON.parse((await kv.get(key)) ?? "null") as unknown;
    const toolsBefore = await listTools(TOKENS.assist);
    expect(toolsBefore).toEqual(["core_read", "pb_browse", "pb_draft", "pb_read"]);

    await suspendDevice(id);
    expect((await rpc(TOKENS.assist, "tools/list")).status).toBe(401);
    expect((await bundle(TOKENS.assist)).status).toBe(401);

    await resumeDevice(id);
    expect(JSON.parse((await kv.get(key)) ?? "null")).toEqual(before);
    expect(await listTools(TOKENS.assist)).toEqual(toolsBefore);
    expect((await bundle(TOKENS.assist)).status).toBe(200);
  });
});

describe("A-04 — the skills bundle follows the skills library tools", () => {
  it("A-04 — a profile that blocks skill_load gets 403 on /api/skills/bundle", async () => {
    // Written as stored (the registry is mocked in this suite).
    const profile = {
      id: "no-skills",
      name: "No skills",
      mode: "full",
      rules: { skill_load: "blocked" },
      tools: null,
      connectors: null,
      accounts: {},
      skillTags: null,
      contextDocs: [],
      vaultRead: null,
      vaultWrite: null,
      budgets: null,
      approvalTtlSeconds: null,
      origin: "owner",
      createdAt: AT,
      updatedAt: AT,
    };
    await kv.set(`brainprofile:${profile.id}`, JSON.stringify(profile));
    await setEntry(TOKENS.full, { access: "full", profileId: profile.id });
    const res = await bundle(TOKENS.full);
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/skill_load/);
  });
});
