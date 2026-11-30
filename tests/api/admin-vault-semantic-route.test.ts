/**
 * Memory spec v2 (MSR-03 / MSR-07): search by meaning from the dashboard —
 * /api/admin/vault/semantic (state, opt-in after the notice, credentials
 * allow-list, never a secret in the answer), /vector-reindex (progressive
 * indexing), /search-test (engines per result), /search-eval (metrics only),
 * against a fake Upstash Vector server.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";
import { fakeUpstashVector } from "../helpers/fake-upstash-vector";

const mem = makeMemoryKV();
const config: Record<string, string> = {};
const saved: Array<Record<string, string>> = [];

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

vi.mock("@/connectors/vault/lib/search/credentials", () => ({
  saveDashboardCredentials: async (vars: Record<string, string>) => {
    saved.push(vars);
    Object.assign(config, vars);
    return { ok: true, storage: "kv" };
  },
}));

import { GET, POST } from "../../app/api/admin/vault/semantic/route";
import { POST as STEP } from "../../app/api/admin/vault/vector-reindex/route";
import { GET as TEST } from "../../app/api/admin/vault/search-test/route";
import { POST as EVAL } from "../../app/api/admin/vault/search-eval/route";
import { kvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import { getVaultSearchEngine } from "@/connectors/vault/lib/select";
import { clearSearchIndexCache } from "@/connectors/vault/lib/search/lexical";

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

let fake: ReturnType<typeof fakeUpstashVector>;

beforeEach(async () => {
  mem.reset();
  clearSearchIndexCache();
  for (const k of Object.keys(config)) delete config[k];
  saved.length = 0;
  fake = fakeUpstashVector({ hosted: true });
  vi.stubGlobal("fetch", fake.fetch);
  await kvVaultBackend.write("Health/knee.md", "# Knee\n\nPhysiotherapy exercises for the knee.");
  await kvVaultBackend.write("Projects/atlas.md", "# Atlas\n\nThe Atlas migration is in March.");
  const e = getVaultSearchEngine();
  for (let i = 0; i < 5; i++) if ((await e.reindex()).finished) break;
});

afterEach(() => vi.unstubAllGlobals());

describe("/api/admin/vault/semantic", () => {
  it("off by default; credentials are an allow-list and never come back", async () => {
    const s0 = (await (await GET(req("/api/admin/vault/semantic", "GET"))).json()) as Record<
      string,
      unknown
    >;
    expect(s0).toMatchObject({
      ok: true,
      settings: { enabled: false, provider: "upstash" },
      credentials: { upstash: false, workersAi: false },
      vector: null,
      lexical: { notes: 2 },
    });

    expect((await semantic({ action: "credentials", vars: { GITHUB_PAT: "x" } })).status).toBe(400);
    expect(
      (
        await semantic({
          action: "credentials",
          vars: { UPSTASH_VECTOR_REST_URL: "http://plain.test" },
        })
      ).status
    ).toBe(400);
    const ok = await semantic({
      action: "credentials",
      vars: {
        UPSTASH_VECTOR_REST_URL: "https://vec.test",
        UPSTASH_VECTOR_REST_TOKEN: "test-token",
      },
    });
    expect(ok.status).toBe(200);
    expect(saved).toHaveLength(1);

    const s1 = await GET(req("/api/admin/vault/semantic", "GET"));
    const text = await s1.text();
    expect(text).not.toContain("test-token");
    expect(JSON.parse(text)).toMatchObject({
      credentials: { upstash: true },
      index: { ok: true, model: "TEXT_EMBEDDING_3_SMALL" },
    });
  });

  it("turns on only after the notice, indexes, searches with both engines, measures", async () => {
    Object.assign(config, {
      UPSTASH_VECTOR_REST_URL: "https://vec.test",
      UPSTASH_VECTOR_REST_TOKEN: "test-token",
    });
    expect((await semantic({ action: "enable", provider: "upstash" })).status).toBe(400);
    expect(mem.map.has("settings:semanticSearch")).toBe(false);
    const on = await semantic({ action: "enable", provider: "upstash", accept: true });
    expect(on.status).toBe(200);
    expect(JSON.parse(mem.map.get("settings:semanticSearch")!)).toMatchObject({
      enabled: true,
      provider: "upstash",
    });

    const step = await STEP(req("/api/admin/vault/vector-reindex", "POST", {}));
    expect(await step.json()).toMatchObject({
      ok: true,
      progress: { finished: true, done: 2, total: 2 },
      status: { state: "ready", notes: 2 },
    });
    expect(fake.namespaces.get("doggybrain-default")?.size).toBe(2);

    const t = (await (
      await TEST(req("/api/admin/vault/search-test?q=knee%20physiotherapy", "GET"))
    ).json()) as { engine: string; results: Array<{ path: string; foundBy: string[] }> };
    expect(t.engine).toBe("keywords+meaning");
    expect(t.results[0]).toMatchObject({
      path: "Health/knee.md",
      foundBy: ["keywords", "meaning"],
    });

    const ev = await EVAL(
      req("/api/admin/vault/search-eval", "POST", {
        questions: [
          { question: "knee physiotherapy", expected: "Health/knee.md" },
          { question: "wifi password office", expected: null },
        ],
      })
    );
    const evb = (await ev.json()) as { engines: Array<{ engine: string }> };
    expect(evb.engines.map((e) => e.engine)).toEqual(["keywords", "keywords + meaning"]);
    expect(JSON.stringify(evb)).not.toContain("Physiotherapy exercises");
    expect(mem.map.has("vsearch:eval:last")).toBe(true);

    // The provider fails: keywords only, said in the answer.
    fake.failNext(10, 503);
    const t2 = (await (await TEST(req("/api/admin/vault/search-test?q=Atlas", "GET"))).json()) as {
      vector: string;
      results: Array<{ path: string }>;
    };
    expect(t2.vector).toBe("failed");
    expect(t2.results[0]?.path).toBe("Projects/atlas.md");

    fake.failNext(0);
    const off = await semantic({ action: "disable", forget: true });
    expect(await off.json()).toMatchObject({ ok: true, enabled: false, forgotten: true });
    expect(fake.namespaces.has("doggybrain-default")).toBe(false);
    expect([...mem.map.keys()].some((k) => k.startsWith("vsearch:vec:"))).toBe(false);
  });

  it("refuses an index without hosted model, with a plain explanation", async () => {
    fake = fakeUpstashVector({ hosted: false, dims: 1024 });
    vi.stubGlobal("fetch", fake.fetch);
    Object.assign(config, {
      UPSTASH_VECTOR_REST_URL: "https://vec.test",
      UPSTASH_VECTOR_REST_TOKEN: "test-token",
    });
    const r = await semantic({ action: "enable", provider: "upstash", accept: true });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({
      error: "index_unsuitable",
      message: expect.stringMatching(/no embedding model/),
    });
  });

  it("POST refuses an app key (browser session only)", async () => {
    const r = await POST(
      new Request(`${ORIGIN}/api/admin/vault/semantic`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "kebab.test",
          authorization: "Bearer x",
        },
        body: JSON.stringify({ action: "enable", accept: true }),
      })
    );
    expect(r.status).toBe(403);
  });
});
