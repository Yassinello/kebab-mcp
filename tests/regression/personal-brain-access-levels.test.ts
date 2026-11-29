/**
 * Personal brain CDC §7.7 — non-regression of the three historical access
 * levels (written BEFORE the `assist` level and the tool `effect` field).
 *
 * "Appareil existant en read, memory ou full : mêmes outils listés et
 * appelables qu'avant, un par un."
 *
 * Drives the real app/api/[transport]/route.ts over the WHOLE real registry
 * (every connector manifest loaded, handlers replaced by stubs so nothing
 * leaves the process), with real device entries in a real KV store and the
 * real token-scope resolution. For each level the list of registered tool
 * names is snapshotted, and every tool is then called: it must run when it
 * was listed and be refused when it was not.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const registered = new Set<string>();
const handlerMap: Record<string, (params: Record<string, unknown>) => Promise<unknown>> = {};

vi.mock("mcp-handler", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const createMcpHandler = (initFn: (server: any) => void) => {
    const server = {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      registerTool: (name: string, _config: unknown, cb: any) => {
        registered.add(name);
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

type AnyTool = { name: string; handler: unknown };
type AnyManifest = { id: string; tools: AnyTool[] };

vi.mock("@/core/registry", async (orig) => {
  const real = (await orig()) as {
    ALL_CONNECTOR_LOADERS: { id: string; loader: () => Promise<AnyManifest> }[];
  };
  // Every connector enabled, whatever the environment; handlers stubbed.
  const getEnabledPacksLazy = async () => {
    const manifests = await Promise.all(real.ALL_CONNECTOR_LOADERS.map((e) => e.loader()));
    return manifests.map((m) => ({
      enabled: true,
      reason: "active",
      manifest: {
        id: m.id,
        tools: m.tools.map((t) => ({
          ...t,
          handler: async () => ({ content: [{ type: "text" as const, text: `ran:${t.name}` }] }),
        })),
      },
    }));
  };
  return { ...real, getEnabledPacksLazy, logRegistryState: async () => undefined };
});

vi.mock("@/core/logging", async (orig) => ({
  ...((await orig()) as object),
  withLogging: vi.fn((_name: string, fn: (p: Record<string, unknown>) => Promise<unknown>) => fn),
}));

let currentTokenId = "00000000";

vi.mock("@/core/pipeline", () => ({
  composeRequestPipeline: vi.fn(
    (_steps: unknown[], handler: (ctx: Record<string, unknown>) => Promise<Response>) =>
      (req: Request) =>
        handler({ request: req, tokenId: currentTokenId, tenantId: null, requestId: "req1" })
  ),
  rehydrateStep: vi.fn(),
  firstRunGateStep: vi.fn(),
  authStep: vi.fn(() => vi.fn()),
  rateLimitStep: vi.fn(() => vi.fn()),
  hydrateCredentialsStep: vi.fn(),
}));

vi.mock("@/core/events", () => ({ on: vi.fn() }));
vi.mock("@/core/resources", () => ({ registerResources: vi.fn() }));
vi.mock("@/core/usage", async (orig) => ({
  ...((await orig()) as object),
  recordToolCall: vi.fn(),
}));

/** Device ids (8 hex) and the entry each one has in the root KV. */
const DEVICES: Record<string, Record<string, unknown> | null> = {
  // Static token never labelled: no entry at all.
  "0000aaaa": null,
  "0000bbbb": { label: "Reader", createdAt: "2026-11-01T00:00:00Z", access: "read" },
  "0000cccc": { label: "Notes", createdAt: "2026-11-01T00:00:00Z", access: "memory" },
  "0000dddd": { label: "Everything", createdAt: "2026-11-01T00:00:00Z", access: "full" },
  // Labelled static token without a level: full.
  "0000eeee": { label: "Laptop", createdAt: "2026-11-01T00:00:00Z" },
  // Legacy OAuth clients (before access levels): writeAllowed decides.
  "0000ff01": {
    label: "Old OAuth reader",
    createdAt: "2026-11-01T00:00:00Z",
    oauth: { clientId: "kc_a", clientName: "Claude" },
  },
  "0000ff02": {
    label: "Old OAuth writer",
    createdAt: "2026-11-01T00:00:00Z",
    oauth: { clientId: "kc_b", clientName: "Claude" },
    writeAllowed: true,
  },
};

type CallResult = { isError?: boolean; content: { text: string }[] };

const ENV: Record<string, string> = {};
const savedEnv: Record<string, string | undefined> = {};
let tmp: string;

async function listFor(id: string): Promise<string[]> {
  currentTokenId = id;
  registered.clear();
  for (const k of Object.keys(handlerMap)) delete handlerMap[k];
  const { GET, __resetPrimeCacheForTests } = await import("../../app/api/[transport]/route");
  __resetPrimeCacheForTests();
  await GET(new Request("https://kebab.example.com/api/mcp", { method: "GET" }));
  return [...registered].sort();
}

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-pb-levels-"));
  ENV.MYMCP_KV_PATH = path.join(tmp, "kv.json");
  for (const [k, v] of Object.entries(ENV)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const { resetKVStoreCache, getKVStore } = await import("@/core/kv-store");
  resetKVStoreCache();
  const kv = getKVStore();
  for (const [id, entry] of Object.entries(DEVICES)) {
    if (entry) await kv.set(`devices:${id}`, JSON.stringify(entry));
  }
}, 60_000);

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

describe("personal brain §7.7 — read / memory / full list and call the same tools as before", () => {
  let everyTool: string[] = [];

  it("full: lists every tool of the registry (snapshot)", async () => {
    everyTool = await listFor("0000dddd");
    expect(everyTool.length).toBeGreaterThan(100);
    expect(everyTool).toMatchSnapshot();
  }, 60_000);

  it("memory: lists the read tools and the memory writes (snapshot)", async () => {
    expect(await listFor("0000cccc")).toMatchSnapshot();
  }, 60_000);

  it("read: lists the read tools only (snapshot)", async () => {
    expect(await listFor("0000bbbb")).toMatchSnapshot();
  }, 60_000);

  it("a static token without a device entry, or with a label only, is full", async () => {
    expect(await listFor("0000aaaa")).toEqual(everyTool);
    expect(await listFor("0000eeee")).toEqual(everyTool);
  }, 60_000);

  it("legacy OAuth clients: writeAllowed true is full, absent is read", async () => {
    const read = await listFor("0000bbbb");
    expect(await listFor("0000ff01")).toEqual(read);
    expect(await listFor("0000ff02")).toEqual(everyTool);
  }, 60_000);

  it.each([
    ["read", "0000bbbb"],
    ["memory", "0000cccc"],
    ["full", "0000dddd"],
  ])(
    "%s: every tool runs when listed and is refused when not, one by one",
    async (_level, id) => {
      const listed = new Set(await listFor(id));
      // Handlers of the tools hidden at this level: register at full, then
      // call as this device (the gate re-reads the level at each call).
      await listFor("0000dddd");
      const { runWithCallerMeta, resolveCallerMeta } = await import("@/core/token-scope");
      const meta = await resolveCallerMeta(id);
      for (const name of everyTool) {
        const res = (await runWithCallerMeta(meta, () => handlerMap[name]!({}))) as CallResult;
        const text = res.content[0]!.text;
        if (listed.has(name)) {
          expect(res.isError, name).not.toBe(true);
          expect(text, name).toContain(`ran:${name}`);
        } else {
          expect(res.isError, name).toBe(true);
          expect(text, name).toMatch(/Kebab House → AI clients/);
        }
      }
    },
    60_000
  );
});
