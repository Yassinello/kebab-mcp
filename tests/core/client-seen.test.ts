/**
 * AI clients (2026-11) — the clients detected per key (src/core/client-seen.ts):
 *   - the name comes from `initialize` clientInfo (2025), `_meta` clientInfo
 *     (2026), else the User-Agent;
 *   - a 2025 client's later calls (same key, same User-Agent, no clientInfo)
 *     are attributed to it, also from a fresh lambda through KV;
 *   - one record per key in the ROOT namespace, with a 90-day TTL, at most 8
 *     clients and 8 User-Agents (least recent dropped);
 *   - the "assistant on the main key" signal only when it is clear.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { makeMemoryKV, type MemoryKV } from "../helpers/memory-kv";
import type { KVStore } from "@/core/kv-store";
import {
  SEEN_KEY_PREFIX,
  SEEN_MAX_CLIENTS,
  SEEN_MAX_UA,
  SEEN_TTL_SECONDS,
  __resetClientSeenForTests,
  identifyRequestClient,
  mergeSeen,
  noteClientRequest,
  parseSeenRecord,
  readSeenClients,
  resolveClientName,
  toolCallCount,
  unattendedSignal,
  type SeenClient,
} from "@/core/client-seen";

let mem: MemoryKV;
let kv: KVStore;

const ua = (s: string) => new Headers({ "user-agent": s });
const init = (name: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } },
});
const call = (tool = "my_context") => ({
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: { name: tool, arguments: {} },
});

/** noteClientRequest runs detached outside a request: wait for it. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  mem = makeMemoryKV();
  kv = mem.kv as unknown as KVStore;
  __resetClientSeenForTests();
});

describe("identifying the client of a request", () => {
  it("2025: the initialize clientInfo, remembered for the key and User-Agent", () => {
    const first = identifyRequestClient(
      "aaaa1111",
      ua("node"),
      init("claude-ai (via mcp-remote 0.1.29)")
    );
    expect(first).toMatchObject({ name: "Claude Desktop", kind: "app", declared: true });
    const later = identifyRequestClient("aaaa1111", ua("node"), call());
    expect(later).toMatchObject({ name: "Claude Desktop", declared: false });
    // Another key with the same User-Agent learns nothing from it.
    expect(identifyRequestClient("bbbb2222", ua("node"), call()).name).toBeNull();
  });

  it("2026: the _meta clientInfo on any request", () => {
    const body = {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "my_context",
        arguments: {},
        _meta: { "io.modelcontextprotocol/clientInfo": { name: "openai-mcp", version: "1.0.0" } },
      },
    };
    expect(identifyRequestClient("aaaa1111", ua("x"), body)).toMatchObject({
      name: "ChatGPT",
      declared: true,
    });
  });

  it("no clientInfo: the User-Agent's name, resolved later", async () => {
    const c = identifyRequestClient("aaaa1111", ua("python-httpx/0.27"), call());
    expect(c.name).toBeNull();
    expect(await resolveClientName("aaaa1111", c, kv)).toEqual({
      name: "Python script",
      kind: "unattended",
    });
    expect(await resolveClientName(null, null, kv)).toEqual({
      name: "Unknown client",
      kind: "unknown",
    });
  });

  it("a headless Claude Code says so in its User-Agent: unattended", () => {
    const c = identifyRequestClient(
      "aaaa1111",
      ua("claude-cli/2.1.331 (external, sdk-cli)"),
      init("claude-code")
    );
    expect(c).toMatchObject({ name: "Claude Code", kind: "unattended" });
  });

  it("counts the tool calls of a (batched) body", () => {
    expect(toolCallCount([call(), call(), init("x")])).toBe(2);
    expect(toolCallCount(undefined)).toBe(0);
  });
});

describe("the seen-clients record", () => {
  it("is written after the response, in the root namespace, with a 90-day TTL", async () => {
    const c = identifyRequestClient("aaaa1111", ua("node"), init("claude-ai (via mcp-remote 0.1)"));
    noteClientRequest({ keyId: "aaaa1111", client: c, toolCalls: 0, kv });
    await settle();
    const key = `${SEEN_KEY_PREFIX}aaaa1111`;
    expect(mem.map.has(key)).toBe(true);
    expect(mem.ttls.get(key)).toBe(SEEN_TTL_SECONDS);
    const [seen] = await readSeenClients("aaaa1111", kv);
    expect(seen).toMatchObject({ name: "Claude Desktop", kind: "app", calls: 0 });
  });

  it("a fresh lambda attributes the later calls of a 2025 client through KV", async () => {
    const c = identifyRequestClient("aaaa1111", ua("node"), init("Visual Studio Code"));
    noteClientRequest({ keyId: "aaaa1111", client: c, toolCalls: 0, kv });
    await settle();
    __resetClientSeenForTests(); // another lambda: nothing in memory
    const later = identifyRequestClient("aaaa1111", ua("node"), call());
    expect(later.name).toBeNull();
    expect((await resolveClientName("aaaa1111", later, kv)).name).toBe("VS Code");
    noteClientRequest({ keyId: "aaaa1111", client: later, toolCalls: 1, kv });
    await settle();
    const seen = await readSeenClients("aaaa1111", kv);
    expect(seen.map((s) => [s.name, s.calls])).toEqual([["VS Code", 1]]);
  });

  it("writes a new client and its first call at once, then at most once a minute", async () => {
    const t = Date.UTC(2026, 10, 29, 10, 0);
    const c = identifyRequestClient("aaaa1111", ua("Cursor/1.7"), init("cursor-vscode"));
    noteClientRequest({ keyId: "aaaa1111", client: c, toolCalls: 0, kv, now: t });
    await settle();
    const later = identifyRequestClient("aaaa1111", ua("Cursor/1.7"), call());
    noteClientRequest({ keyId: "aaaa1111", client: later, toolCalls: 1, kv, now: t + 1000 });
    await settle();
    expect((await readSeenClients("aaaa1111", kv))[0]?.calls).toBe(1);
    noteClientRequest({ keyId: "aaaa1111", client: later, toolCalls: 1, kv, now: t + 2000 });
    await settle();
    expect((await readSeenClients("aaaa1111", kv))[0]?.calls).toBe(1);
    noteClientRequest({ keyId: "aaaa1111", client: later, toolCalls: 1, kv, now: t + 70_000 });
    await settle();
    expect((await readSeenClients("aaaa1111", kv))[0]?.calls).toBe(3);
  });

  it("keeps at most 8 clients and 8 User-Agents, the least recent dropped", () => {
    let rec = parseSeenRecord(null);
    for (let i = 0; i < 12; i++) {
      rec = mergeSeen(
        rec,
        new Map([
          [`client-${i}`, { kind: "unknown" as const, calls: 1, first: i * 1000, last: i * 1000 }],
        ]),
        new Map([
          [`h${i}`, { h: `h${i}`, name: `client-${i}`, kind: "unknown" as const, at: i * 1000 }],
        ])
      );
    }
    expect(rec.clients).toHaveLength(SEEN_MAX_CLIENTS);
    expect(rec.ua).toHaveLength(SEEN_MAX_UA);
    expect(rec.clients[0]!.name).toBe("client-11");
    expect(rec.clients.map((c) => c.name)).not.toContain("client-0");
  });

  it("adds a session start after 30 minutes of silence, and sums the calls", () => {
    const t0 = Date.UTC(2026, 10, 20, 7, 30);
    let rec = mergeSeen(
      parseSeenRecord(null),
      new Map([["Claude Code", { kind: "cli" as const, calls: 2, first: t0, last: t0 + 60_000 }]]),
      new Map()
    );
    rec = mergeSeen(
      rec,
      new Map([
        [
          "Claude Code",
          { kind: "cli" as const, calls: 1, first: t0 + 5 * 60_000, last: t0 + 5 * 60_000 },
        ],
      ]),
      new Map()
    );
    rec = mergeSeen(
      rec,
      new Map([
        [
          "Claude Code",
          { kind: "cli" as const, calls: 3, first: t0 + 3_600_000, last: t0 + 3_600_000 },
        ],
      ]),
      new Map()
    );
    expect(rec.clients[0]).toMatchObject({ calls: 6, starts: [t0, t0 + 3_600_000] });
  });

  it("a malformed record is read as empty, never thrown", () => {
    expect(parseSeenRecord("{not json")).toEqual({ v: 1, clients: [], ua: [] });
    expect(parseSeenRecord(JSON.stringify({ clients: [{ nope: 1 }], ua: "x" })).clients).toEqual(
      []
    );
  });
});

describe("the 'assistant on the main key' signal", () => {
  const day = 86_400_000;
  const base = Date.UTC(2026, 10, 20, 7, 30);
  const client = (over: Partial<SeenClient>): SeenClient => ({
    name: "x",
    kind: "unknown",
    firstSeen: base,
    lastSeen: base,
    calls: 10,
    starts: [base],
    ...over,
  });

  it("chat apps and editors never raise it, even on a schedule", () => {
    expect(
      unattendedSignal([
        client({ name: "Claude Desktop", kind: "app", starts: [base, base + day, base + 2 * day] }),
      ])
    ).toBeNull();
  });

  it("a client that declares it runs headless (after a few calls)", () => {
    expect(unattendedSignal([client({ name: "Claude Code", kind: "unattended" })])).toEqual({
      client: "Claude Code",
      reason: "declared",
    });
    expect(
      unattendedSignal([client({ name: "Claude Code", kind: "unattended", calls: 1 })])
    ).toBeNull();
  });

  it("a script's User-Agent alone is no signal; on a schedule it is", () => {
    // Test clients and the owner's own scripts send node / undici / curl too.
    for (const name of ["Python script", "Node.js script", "curl", "Go program"]) {
      expect(unattendedSignal([client({ name, kind: "unattended", calls: 50 })]), name).toBeNull();
    }
    const starts = [base, base + day + 60_000, base + 2 * day];
    expect(
      unattendedSignal([client({ name: "Python script", kind: "unattended", starts })])
    ).toEqual({ client: "Python script", reason: "server" });
  });

  it("a command-line agent that starts at the same time on three days", () => {
    const starts = [base, base + day + 2 * 60_000, base + 2 * day - 60_000];
    expect(unattendedSignal([client({ name: "Claude Code", kind: "cli", starts })])).toEqual({
      client: "Claude Code",
      reason: "schedule",
    });
    // Two days only, or random times: no signal.
    expect(
      unattendedSignal([client({ name: "Claude Code", kind: "cli", starts: starts.slice(0, 2) })])
    ).toBeNull();
    expect(
      unattendedSignal([
        client({
          name: "Claude Code",
          kind: "cli",
          starts: [base, base + day + 3 * 3_600_000, base + 2 * day + 7_200_000],
        }),
      ])
    ).toBeNull();
  });
});
