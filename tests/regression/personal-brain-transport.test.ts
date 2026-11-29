/**
 * Personal brain CDC §7.7 — non-regression at the REAL transport (written
 * BEFORE the `assist` level, tool lists and managed tokens).
 *
 *  - a static token without a device entry is `full`: every tool, no filter,
 *    tenant header accepted;
 *  - a legacy token with a device entry still accepts a tenant header;
 *  - an API tool already stored as `POST` + `destructive: false` stays listed
 *    and callable for `read`, `memory` and `full`.
 *
 * No mcp-handler / SDK / pipeline mock: real auth, real token-scope, real KV.
 * Only the registry is replaced by a deterministic pack plus the real
 * API-connections connector (its HTTP call is stubbed).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const MCP_URL = "https://kebab.test/api/mcp";

const TOKENS = {
  /** Never labelled: no device entry. */
  bare: "pb-regression-bare-token",
  /** Labelled only (the dashboard rename path). */
  labelled: "pb-regression-labelled-token",
  read: "pb-regression-read-token",
  memory: "pb-regression-memory-token",
  full: "pb-regression-full-token",
};

vi.mock("@/core/registry", async () => {
  const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  const pack = {
    id: "pbtest",
    label: "Personal brain regression pack",
    description: "test",
    requiredEnvVars: [] as string[],
    tools: [
      {
        name: "pb_read",
        description: "Reads something.",
        schema: {},
        handler: async () => text("ran:pb_read"),
        destructive: false,
      },
      {
        name: "pb_note",
        description: "Writes a note of the user.",
        schema: {},
        handler: async () => text("ran:pb_note"),
        destructive: true,
        memoryWrite: true,
        effect: "memory",
      },
      {
        name: "pb_send",
        description: "Sends something to someone.",
        schema: {},
        handler: async () => text("ran:pb_send"),
        destructive: true,
        effect: "outbound",
      },
      {
        name: "pb_operator",
        description: "Operator tool.",
        schema: {},
        handler: async () => text("ran:pb_operator"),
        destructive: false,
        adminOnly: true,
      },
    ],
  };
  const { apiConnectionsConnector } = await import("@/connectors/api/manifest");
  const packs = [
    { manifest: pack, enabled: true, reason: "active" },
    { manifest: apiConnectionsConnector, enabled: true, reason: "active" },
  ];
  return {
    getEnabledPacksLazy: async () => packs,
    logRegistryState: async () => undefined,
    resolveRegistryAsync: async () => packs,
    isCoreConnector: (id: string) => ["skills", "admin", "context"].includes(id),
    getKnownConnectorIds: () => ["pbtest", "api-connections", "skills", "admin"],
    CORE_CONNECTOR_IDS: ["skills", "admin"],
    ALL_CONNECTOR_LOADERS: [],
  };
});

// The API tool's outgoing HTTP call: never leaves the process.
vi.mock("@/connectors/api/lib/invoke", () => ({
  invokeApiTool: vi.fn(async () => ({
    ok: true,
    status: 200,
    url: "https://api.example.com/things",
    body: '{"created":true}',
    truncated: false,
  })),
}));

type JsonRpc = {
  jsonrpc: "2.0";
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

let POST: (req: Request) => Promise<Response>;
let tmp: string;

async function readRpc(res: Response): Promise<JsonRpc> {
  const body = await res.text();
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("text/event-stream")) {
    const data = body
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    return JSON.parse(data[data.length - 1]!) as JsonRpc;
  }
  return JSON.parse(body) as JsonRpc;
}

const VERSION = "2025-06-18";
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
        "mcp-protocol-version": VERSION,
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    })
  );
}

async function listTools(token: string, headers: Record<string, string> = {}): Promise<string[]> {
  const res = await rpc(token, "tools/list", {}, headers);
  expect(res.status).toBe(200);
  const msg = await readRpc(res);
  return ((msg.result?.tools ?? []) as { name: string }[]).map((t) => t.name).sort();
}

async function callTool(
  token: string,
  name: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; isError: boolean; text: string }> {
  const res = await rpc(token, "tools/call", { name, arguments: {} }, headers);
  const msg = await readRpc(res);
  const result = (msg.result ?? {}) as { isError?: boolean; content?: { text?: string }[] };
  return {
    status: res.status,
    isError: result.isError === true || msg.error !== undefined,
    text: result.content?.[0]?.text ?? msg.error?.message ?? "",
  };
}

const PACK_TOOLS = ["pb_note", "pb_operator", "pb_read", "pb_send"];
const ALL_TOOLS = [...PACK_TOOLS, "legacy_post_tool"].sort();
/**
 * With a tenant header the request runs in the tenant's namespace: the API
 * tools stored at the root are not visible there (existing behaviour).
 */
const TENANT = { "x-kebab-tenant": "acme" };

const ENV: Record<string, string> = {
  MCP_AUTH_TOKEN: Object.values(TOKENS).join(","),
  MYMCP_RATE_LIMIT_ENABLED: "false",
};
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-pb-transport-"));
  ENV.MYMCP_KV_PATH = path.join(tmp, "kv.json");
  for (const [k, v] of Object.entries(ENV)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const { resetKVStoreCache, getKVStore } = await import("@/core/kv-store");
  resetKVStoreCache();
  const { __resetFirstRunForTests } = await import("@/core/first-run");
  __resetFirstRunForTests();

  const kv = getKVStore();
  const { tokenId } = await import("@/core/auth");
  const at = "2026-11-01T00:00:00.000Z";
  await kv.set(
    `devices:${tokenId(TOKENS.labelled)}`,
    JSON.stringify({ label: "Laptop", createdAt: at })
  );
  for (const level of ["read", "memory", "full"] as const) {
    await kv.set(
      `devices:${tokenId(TOKENS[level])}`,
      JSON.stringify({ label: level, createdAt: at, access: level })
    );
  }
  // An API tool stored before AGT-03: POST, yet flagged non-destructive.
  await kv.set(
    "api:connections",
    JSON.stringify([
      {
        id: "conn_legacy",
        name: "Legacy API",
        baseUrl: "https://api.example.com",
        auth: { type: "none" },
        headers: {},
        timeoutMs: 30000,
        createdAt: at,
        updatedAt: at,
      },
    ])
  );
  await kv.set(
    "api:tools",
    JSON.stringify([
      {
        id: "tool_legacy",
        connectionId: "conn_legacy",
        name: "legacy_post_tool",
        description: "Creates a thing.",
        method: "POST",
        pathTemplate: "/things",
        arguments: [],
        queryTemplate: {},
        bodyTemplate: "",
        readOrWrite: "read",
        destructive: false,
        timeoutMs: 30000,
        createdAt: at,
        updatedAt: at,
      },
    ])
  );

  const route = await import("../../app/api/[transport]/route");
  POST = route.POST as (req: Request) => Promise<Response>;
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

describe("personal brain §7.7 — static token without a device entry", () => {
  it("is full: every tool is listed and callable, no filter", async () => {
    expect(await listTools(TOKENS.bare)).toEqual(ALL_TOOLS);
    for (const name of ["pb_read", "pb_note", "pb_send", "pb_operator"]) {
      const res = await callTool(TOKENS.bare, name);
      expect(res.isError, name).toBe(false);
      expect(res.text, name).toContain(`ran:${name}`);
    }
  });

  it("accepts a tenant header (both spellings) and stays full", async () => {
    for (const header of ["x-kebab-tenant", "x-mymcp-tenant"]) {
      expect(await listTools(TOKENS.bare, { [header]: "acme" })).toEqual(PACK_TOOLS);
      const res = await callTool(TOKENS.bare, "pb_send", { [header]: "acme" });
      expect(res.status).toBe(200);
      expect(res.isError).toBe(false);
    }
  });
});

describe("personal brain §7.7 — existing devices", () => {
  it("a labelled legacy token is full and accepts a tenant header", async () => {
    expect(await listTools(TOKENS.labelled)).toEqual(ALL_TOOLS);
    expect(await listTools(TOKENS.labelled, TENANT)).toEqual(PACK_TOOLS);
  });

  it("read / memory / full devices keep their tools, with or without a tenant header", async () => {
    const expected = {
      read: ["pb_read"],
      memory: ["pb_note", "pb_read"],
      full: PACK_TOOLS,
    };
    for (const level of ["read", "memory", "full"] as const) {
      expect(await listTools(TOKENS[level]), level).toEqual(
        [...expected[level], "legacy_post_tool"].sort()
      );
      expect(await listTools(TOKENS[level], TENANT), level).toEqual(expected[level]);
    }
  });

  it("a hidden tool is refused when called by name, with the same wording as before", async () => {
    const send = await callTool(TOKENS.memory, "pb_send");
    expect(send.isError).toBe(true);
    const note = await callTool(TOKENS.read, "pb_note");
    expect(note.isError).toBe(true);
    const ok = await callTool(TOKENS.memory, "pb_note");
    expect(ok.isError).toBe(false);
    expect(ok.text).toContain("ran:pb_note");
  });
});

describe("personal brain §7.7 — API tool stored as POST and non-destructive", () => {
  it("stays listed and callable for read, memory and full", async () => {
    const { invokeApiTool } = await import("@/connectors/api/lib/invoke");
    for (const level of ["read", "memory", "full"] as const) {
      vi.mocked(invokeApiTool).mockClear();
      expect(await listTools(TOKENS[level]), level).toContain("legacy_post_tool");
      const res = await callTool(TOKENS[level], "legacy_post_tool");
      expect(res.isError, level).toBe(false);
      expect(res.text, level).toContain("HTTP 200");
      expect(invokeApiTool, level).toHaveBeenCalledTimes(1);
    }
  });

  it("is not rewritten in the store", async () => {
    const { getKVStore } = await import("@/core/kv-store");
    const rows = JSON.parse((await getKVStore().get("api:tools")) ?? "[]") as {
      destructive: boolean;
      method: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ method: "POST", destructive: false });
  });
});
