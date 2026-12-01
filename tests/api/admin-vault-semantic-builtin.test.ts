/**
 * Built-in search by meaning from the dashboard (provider "redis"): the
 * default whenever the instance's KV is Upstash Redis, turned on with one
 * switch (no credentials), a capability probe with a plain-English reason
 * when the database cannot search by meaning, health in GET, progressive
 * indexing, keywords + meaning in "Test a search", and "delete the stored
 * data" — against a fake Upstash Redis REST server (no network).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";
import { fakeUpstashRedis, type FakeUpstashRedis } from "../helpers/fake-upstash-redis";
import type { RawRedis } from "@/core/kv-store";

const mem = makeMemoryKV();
const config: Record<string, string> = {};
let raw: RawRedis | null = null;

vi.mock("@/core/auth", async (orig) => ({
  ...(await orig<typeof import("@/core/auth")>()),
  checkAdminAuth: async () => null,
}));

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => mem.kv,
  getCurrentTenantId: () => null,
}));

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (k: string) => config[k],
}));

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getRawRedis: () => raw,
}));

import { createUpstashRawRedis } from "@/core/kv-store";
import { GET, POST } from "../../app/api/admin/vault/semantic/route";
import { POST as STEP } from "../../app/api/admin/vault/vector-reindex/route";
import { GET as TEST } from "../../app/api/admin/vault/search-test/route";
import { kvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import { getVaultSearchEngine } from "@/connectors/vault/lib/select";
import { clearSearchIndexCache } from "@/connectors/vault/lib/search/lexical";
import { tenantKeyPrefix } from "@/connectors/vault/lib/search/redis-search";

const ORIGIN = "https://kebab.test";

function req(path: string, method: string, body?: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      host: "kebab.test",
      "sec-fetch-site": "same-origin",
      origin: ORIGIN,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const semantic = (body: unknown) => POST(req("/api/admin/vault/semantic", "POST", body));
const state = async () =>
  (await (await GET(req("/api/admin/vault/semantic", "GET"))).json()) as Record<string, unknown>;

let fake: FakeUpstashRedis;

function useRedis(opts: Parameters<typeof fakeUpstashRedis>[0] = {}) {
  fake = fakeUpstashRedis({ base: "https://redis.test", ...opts });
  vi.stubGlobal("fetch", fake.fetch);
  raw = createUpstashRawRedis("https://redis.test", "redis-token");
}

beforeEach(async () => {
  mem.reset();
  clearSearchIndexCache();
  for (const k of Object.keys(config)) delete config[k];
  useRedis();
  await kvVaultBackend.write("Health/knee.md", "# Knee\n\nPhysiotherapy exercises for the knee.");
  await kvVaultBackend.write("Projects/atlas.md", "# Atlas\n\nThe Atlas migration is in March.");
  const e = getVaultSearchEngine();
  for (let i = 0; i < 5; i++) if ((await e.reindex()).finished) break;
});

afterEach(() => vi.unstubAllGlobals());

describe("built-in search by meaning (/api/admin/vault/semantic)", () => {
  it("is the default on an Upstash KV: no credentials needed, off until switched on", async () => {
    const s = await state();
    expect(s).toMatchObject({
      settings: { enabled: false, provider: "redis" },
      defaultProvider: "redis",
      usable: true,
      builtin: { available: true, probe: null, capacity: 10_000 },
      vector: null,
    });
    // Nothing was sent to Upstash just by opening the screen.
    expect(fake.commands).toEqual([]);
  });

  it("one switch: probe, on, first indexing, keywords + meaning, health, then forget", async () => {
    expect((await semantic({ action: "enable", provider: "redis" })).status).toBe(400);
    const on = await semantic({ action: "enable", provider: "redis", accept: true });
    expect(on.status).toBe(200);
    expect(JSON.parse(mem.map.get("settings:semanticSearch")!)).toMatchObject({
      enabled: true,
      provider: "redis",
    });
    expect(fake.indexes.size).toBe(1);

    const step = await STEP(req("/api/admin/vault/vector-reindex", "POST", {}));
    expect(await step.json()).toMatchObject({
      ok: true,
      progress: { finished: true, done: 2, total: 2 },
      status: { state: "ready", notes: 2, provider: "redis", full: false },
    });

    const s = await state();
    expect(s).toMatchObject({
      settings: { enabled: true, provider: "redis" },
      builtin: { probe: { ok: true }, health: { exists: true, documents: 2, pending: 0 } },
      vector: { provider: "redis", notes: 2 },
      thresholds: { minSimilarity: 0.715 },
    });

    const t = (await (
      await TEST(req("/api/admin/vault/search-test?q=knee%20physiotherapy", "GET"))
    ).json()) as { engine: string; results: Array<{ path: string; foundBy: string[] }> };
    expect(t.engine).toBe("keywords+meaning");
    expect(t.results[0]).toMatchObject({
      path: "Health/knee.md",
      foundBy: ["keywords", "meaning"],
    });

    const off = await semantic({ action: "disable", forget: true });
    expect(await off.json()).toMatchObject({ ok: true, enabled: false, forgotten: true });
    expect(
      [...fake.strings.keys()].some((k) => k.startsWith(tenantKeyPrefix("doggybrain-default")))
    ).toBe(false);
    expect([...mem.map.keys()].some((k) => k.startsWith("vsearch:vec:"))).toBe(false);
  });

  it("a database without HYBRID fields: refused with a plain reason, shown in Memory → Search", async () => {
    useRedis({ hybrid: false });
    const r = await semantic({ action: "enable", provider: "redis", accept: true });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({
      error: "builtin_unavailable",
      reason: "no-hybrid",
      message: expect.stringMatching(/advanced options/),
    });
    expect(mem.map.has("settings:semanticSearch")).toBe(false);
    const s = await state();
    expect(s).toMatchObject({
      settings: { enabled: false },
      builtin: { available: true, probe: { ok: false, reason: "no-hybrid" } },
    });
    // "Check again" once the database supports it.
    useRedis();
    const again = await semantic({ action: "probe" });
    expect(await again.json()).toMatchObject({ ok: true, probe: { ok: true } });
  });

  it("a database without Redis Search at all", async () => {
    useRedis({ search: false });
    const r = await semantic({ action: "enable", provider: "redis", accept: true });
    expect(await r.json()).toMatchObject({ reason: "no-search" });
  });

  it("a file KV (local, Docker): not available, the advanced options are the default", async () => {
    raw = null;
    const s = await state();
    expect(s).toMatchObject({
      settings: { provider: "upstash" },
      defaultProvider: "upstash",
      builtin: { available: false },
    });
    const r = await semantic({ action: "enable", provider: "redis", accept: true });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({
      error: "builtin_unavailable",
      reason: "no-redis",
      message: expect.stringMatching(/local file/),
    });
  });
});
