/**
 * MSR-03 / MSR-04 / MSR-06 through the vault_search tool, with search by
 * meaning on (fake Upstash Vector server, hosted model):
 *   - results say which engine found each note, and the engine label;
 *   - a write reaches the vector index after the response;
 *   - read zones apply to vector results: the query carries a path filter
 *     and nothing outside the zone is returned or counted;
 *   - below the threshold: "Nothing relevant found." and ≤ 3 weak leads;
 *   - the provider fails: keywords only, with a note;
 *   - search by meaning off: no call to the provider at all.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "../../__tests__/memory-kv";
import type { KVStore } from "@/core/kv-store";

const kvRef: { current: KVStore } = { current: makeMemoryKV() };

vi.mock("@/core/request-context", async () => {
  const actual =
    await vi.importActual<typeof import("@/core/request-context")>("@/core/request-context");
  return { ...actual, getContextKVStore: () => kvRef.current };
});

import { handleVaultSearch } from "../../../tools/vault-search";
import { handleVaultWrite } from "../../../tools/vault-write";
import { getVaultSearchEngine, getVaultSemantic } from "../../select";
import { clearSearchIndexCache } from "../lexical";
import { SEMANTIC_SETTINGS_KEY } from "../semantic";
import { runWithCallerMeta, type CallerMeta } from "@/core/token-scope";
import { fakeUpstashVector } from "../../../../../../tests/helpers/fake-upstash-vector";

interface Row {
  path: string;
  foundBy?: string[];
  weak?: boolean;
}
interface Out {
  totalCount: number;
  confidence?: string;
  engine?: string;
  note?: string;
  relevant?: boolean;
  message?: string;
  results: Row[];
  weakLeads?: Row[];
  signals?: { coverage: number; similarity: number | null; threshold: number | null };
}
const out = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text) as Out;

const ENV = [
  "UPSTASH_VECTOR_REST_URL",
  "UPSTASH_VECTOR_REST_TOKEN",
  "KEBAB_VAULT_BACKEND",
  "GITHUB_PAT",
  "GITHUB_REPO",
];
const saved: Record<string, string | undefined> = {};
let fake: ReturnType<typeof fakeUpstashVector>;

async function ready() {
  const e = getVaultSearchEngine();
  for (let i = 0; i < 20; i++) if ((await e.reindex()).finished) break;
  const s = await getVaultSemantic();
  if (s.state === "on") for (let i = 0; i < 20; i++) if ((await s.engine.reindex()).finished) break;
}

beforeEach(async () => {
  kvRef.current = makeMemoryKV();
  clearSearchIndexCache();
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.UPSTASH_VECTOR_REST_URL = "https://vec.test";
  process.env.UPSTASH_VECTOR_REST_TOKEN = "test-token";
  fake = fakeUpstashVector({ hosted: true });
  vi.stubGlobal("fetch", fake.fetch);
  await kvRef.current.set(
    SEMANTIC_SETTINGS_KEY,
    JSON.stringify({ enabled: true, provider: "upstash", acceptedAt: "2026-11-30T00:00:00Z" })
  );
  await handleVaultWrite({
    path: "Work/atlas.md",
    content: "# Atlas\n\nThe Atlas migration happens in March.",
  });
  await handleVaultWrite({
    path: "Private/knee.md",
    content: "# Knee\n\nPhysiotherapy for the knee, Atlas exercises.",
  });
  await handleVaultWrite({
    path: "Work/tempo.md",
    content: "# Tempo\n\nThe mobile app budget is 40k.",
  });
  await ready();
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("vault_search with search by meaning", () => {
  it("fuses both engines and says which found each note", async () => {
    const o = out(await handleVaultSearch({ query: "Atlas migration" }));
    expect(o.engine).toBe("keywords+meaning");
    expect(o.results[0]).toMatchObject({ path: "Work/atlas.md", foundBy: ["keywords", "meaning"] });
    expect(o.note).toBeUndefined();
    // v0.1.34: the decision signals, numbers only (the provider's default threshold).
    expect(o.signals).toEqual({
      coverage: expect.any(Number),
      similarity: expect.any(Number),
      threshold: 0.7,
    });
    expect(o.signals!.similarity!).toBeGreaterThanOrEqual(0.7);
  });

  it("a write reaches the vector index after the response", async () => {
    await handleVaultWrite({ path: "Work/sailing.md", content: "# Sailing\n\nRegatta in Brest." });
    await vi.waitFor(() =>
      expect(
        [...(fake.namespaces.get("doggybrain-default")?.keys() ?? [])].some((k) =>
          k.startsWith("Work/sailing.md#")
        )
      ).toBe(true)
    );
  });

  it("read zones: path filter sent, nothing outside the zone returned or counted", async () => {
    const meta = {
      tokenId: "abcd1234",
      label: "laptop",
      profile: null,
      access: "read",
      writeAllowed: false,
      vaultRead: ["Work/"],
    } as CallerMeta;
    fake.requests.length = 0;
    const o = out(
      await runWithCallerMeta(meta, () => handleVaultSearch({ query: "Atlas exercises" }))
    );
    expect(o.results.every((r) => r.path.startsWith("Work/"))).toBe(true);
    expect(o.totalCount).toBe(o.results.length);
    const q = fake.requests.find((r) => r.path.startsWith("/query-data"));
    expect((q?.body as { filter?: string }).filter).toBe("path GLOB 'Work/*'");
  });

  it("below the threshold: Nothing relevant found, at most 3 weak leads", async () => {
    const o = out(await handleVaultSearch({ query: "kubernetes wifi password plumber" }));
    expect(o).toMatchObject({
      relevant: false,
      message: "Nothing relevant found.",
      results: [],
      totalCount: 0,
    });
    expect((o.weakLeads ?? []).length).toBeLessThanOrEqual(3);
    for (const w of o.weakLeads ?? []) expect(w.weak).toBe(true);
    expect(o.signals!.threshold).toBe(0.7);
    expect(o.signals!.similarity!).toBeLessThan(0.7);
  });

  it("meaning decides: words found in a note no longer make an answer relevant on their own", async () => {
    // "Atlas" and "March" are both in a note (coverage ≥ 0.35), but meaning is not close.
    await kvRef.current.set(
      SEMANTIC_SETTINGS_KEY,
      JSON.stringify({
        enabled: true,
        provider: "upstash",
        acceptedAt: "2026-11-30T00:00:00Z",
        minSimilarity: 0.99,
      })
    );
    const o = out(await handleVaultSearch({ query: "Atlas March holidays" }));
    expect(o.signals!.coverage).toBeGreaterThanOrEqual(0.35);
    expect(o.signals!.coverage).toBeLessThan(0.8);
    expect(o.signals!.threshold).toBe(0.99);
    expect(o.message).toBe("Nothing relevant found.");
  });

  it("the provider fails: keywords only, with a note", async () => {
    fake.failNext(10, 503);
    const o = out(await handleVaultSearch({ query: "Tempo budget" }));
    expect(o.engine).toBe("keywords");
    expect(o.note).toMatch(/keywords only/);
    expect(o.results[0]?.path).toBe("Work/tempo.md");
  });

  it("off, below the threshold: the results anyway, flagged low confidence, each weak", async () => {
    await kvRef.current.set(
      SEMANTIC_SETTINGS_KEY,
      JSON.stringify({ enabled: false, provider: "upstash" })
    );
    const o = out(await handleVaultSearch({ query: "Atlas kubernetes wifi password plumber" }));
    expect(o.engine).toBe("keywords");
    expect(o.confidence).toBe("low");
    expect(o.note).toMatch(/^Low confidence: no note matches most words of this question/);
    expect(o.note).toMatch(/try rephrasing in that language\.$/);
    expect(o.results.length).toBeGreaterThan(0);
    expect(o.totalCount).toBe(o.results.length);
    for (const r of o.results) expect(r.weak).toBe(true);
    expect(o.weakLeads).toBeUndefined();
    expect(o.signals).toEqual({ coverage: expect.any(Number), similarity: null, threshold: null });
    // Above the threshold: no flag.
    const sure = out(await handleVaultSearch({ query: "Atlas migration" }));
    expect(sure.confidence).toBeUndefined();
    expect(sure.results[0]?.weak).toBeUndefined();
  });

  it("off: no call to the provider", async () => {
    await kvRef.current.set(
      SEMANTIC_SETTINGS_KEY,
      JSON.stringify({ enabled: false, provider: "upstash" })
    );
    fake.requests.length = 0;
    const o = out(await handleVaultSearch({ query: "Atlas migration" }));
    expect(o.engine).toBe("keywords");
    expect(fake.requests).toHaveLength(0);
  });
});
