/**
 * In-client approval (docs/specs/profiles-cdc.md §2.4) through the REAL
 * transport: `app/api/[transport]/route.ts` → mcp-handler 2.x → the SDK's
 * multi round-trip requests (2026-07-28).
 *
 *  1. a 2026 client that declares form elicitation calls a send tool with
 *     its own approval step ("Review before sending"): the answer is an
 *     `input_required` result carrying one `elicitation/create` and a signed
 *     `requestState`; nothing is sent;
 *  2. it retries the same `tools/call` with the human's answer: accepted →
 *     sent once, with the stored arguments; a replay → refused;
 *  3. a 2025-era client (stateless, no server→client requests) gets the
 *     Inbox envelope, as before.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const TOKEN = "in-client-test-token";
const MCP_URL = "https://kebab.test/api/mcp";
const sent: Record<string, unknown>[] = [];

vi.mock("@/core/registry", async () => {
  const { z: zod } = await import("zod");
  const spec = {
    tool: "test_send",
    summarize: async (a: Record<string, unknown>) => ({
      summary: {
        account: "me@example.com",
        recipient: String(a.to),
        text: String(a.body),
        details: {},
      },
      preview: { to: String(a.to), text: String(a.body) },
    }),
  };
  const pack = {
    id: "inclient",
    label: "In-client test pack",
    description: "test",
    requiredEnvVars: [] as string[],
    tools: [
      {
        name: "test_send",
        description: "Send a test message.",
        schema: {
          to: zod.string(),
          body: zod.string(),
          preview_id: zod.string().optional(),
        },
        // Loaded on call: importing the gate from the mock factory would
        // wait on the registry it is mocking.
        handler: async (args: Record<string, unknown>) => {
          const { gateOutgoingSend } = await import("@/core/approval-gate");
          return gateOutgoingSend(spec, args, async (a) => {
            sent.push(a);
            return { content: [{ type: "text" as const, text: JSON.stringify({ sent: true }) }] };
          });
        },
        destructive: true,
        effect: "outbound" as const,
        approval: "own" as const,
      },
    ],
  };
  const packs = [{ manifest: pack, enabled: true, reason: "active" }];
  return {
    getEnabledPacksLazy: async () => packs,
    logRegistryState: async () => undefined,
    resolveRegistryAsync: async () => packs,
    isCoreConnector: () => false,
    ALL_CONNECTOR_LOADERS: [],
  };
});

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

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return POST(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
    })
  );
}

const MODERN = "2026-07-28";
function envelope(caps: Record<string, unknown>) {
  return {
    "io.modelcontextprotocol/protocolVersion": MODERN,
    "io.modelcontextprotocol/clientInfo": { name: "elicit-test", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": caps,
  };
}

function modernCall(id: number, params: Record<string, unknown>, caps: Record<string, unknown>) {
  return post(
    { jsonrpc: "2.0", id, method: "tools/call", params: { ...params, _meta: envelope(caps) } },
    { "mcp-protocol-version": MODERN, "mcp-method": "tools/call", "mcp-name": "test_send" }
  );
}

const ARGS = { to: "paul@example.com", body: "Lunch tomorrow?" };
const ENV: Record<string, string> = {
  MCP_AUTH_TOKEN: TOKEN,
  MYMCP_RATE_LIMIT_ENABLED: "false",
  KEBAB_PUBLIC_URL: "https://kebab.test",
};
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-inclient-"));
  ENV.MYMCP_KV_PATH = path.join(tmp, "kv.json");
  for (const [k, v] of Object.entries(ENV)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const { resetKVStoreCache } = await import("@/core/kv-store");
  resetKVStoreCache();
  const { __resetFirstRunForTests } = await import("@/core/first-run");
  __resetFirstRunForTests();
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

describe("in-client approval over the real transport", () => {
  it("2026 client with elicitation: input_required, then sent once on accept", async () => {
    const caps = { elicitation: { form: {} } };
    const first = await readRpc(await modernCall(1, { name: "test_send", arguments: ARGS }, caps));
    expect(first.error).toBeUndefined();
    expect(first.result?.resultType).toBe("input_required");
    const requests = first.result?.inputRequests as Record<
      string,
      { method: string; params: { message: string; requestedSchema: unknown } }
    >;
    const ask = requests["doggybrain_approval"]!;
    expect(ask.method).toBe("elicitation/create");
    expect(ask.params.message).toContain('To: "paul@example.com"');
    expect(ask.params.message).toContain("Lunch tomorrow?");
    const requestState = first.result?.requestState as string;
    expect(requestState).toMatch(/^dbap1\./);
    expect(sent).toHaveLength(0);

    const retry = {
      name: "test_send",
      arguments: ARGS,
      inputResponses: { doggybrain_approval: { action: "accept", content: { approve: true } } },
      requestState,
    };
    const second = await readRpc(await modernCall(2, retry, caps));
    expect(second.error).toBeUndefined();
    expect(JSON.stringify(second.result)).toContain('\\"sent\\": true');
    expect(sent).toEqual([ARGS]);

    const replay = await readRpc(await modernCall(3, retry, caps));
    expect(JSON.stringify(replay.result)).toContain("error_approval_already_used");
    expect(sent).toHaveLength(1);
  });

  it("2026 client without elicitation: the Inbox envelope", async () => {
    const msg = await readRpc(await modernCall(4, { name: "test_send", arguments: ARGS }, {}));
    expect(msg.result?.resultType).not.toBe("input_required");
    expect(JSON.stringify(msg.result)).toContain("approval_required");
  });

  it("2025-era client (stateless): the Inbox envelope, never a server→client request", async () => {
    const msg = await readRpc(
      await post(
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "test_send", arguments: ARGS },
        },
        { "mcp-protocol-version": "2025-06-18" }
      )
    );
    expect(msg.error).toBeUndefined();
    expect(JSON.stringify(msg.result)).toContain("approval_required");
    expect(sent).toHaveLength(1);
  });
});
