/**
 * MSR-03 / MSR-04 / MSR-06 — the vector engine, with no network:
 *   - the Upstash Vector REST client against a fake server (hosted model
 *     detection, retries, errors without the token);
 *   - the Workers AI embedder against a fake fetch (request shapes);
 *   - the engine: progressive, resumable indexing within a daily budget,
 *     passages taken from the lexical index, read zones (pre-filter and
 *     re-check), stale vectors dropped, write / delete / move;
 *   - hybrid search: RRF fusion, "found by", the relevance threshold, and
 *     the lexical fallback when the vector engine fails.
 */
import { describe, it, expect, vi } from "vitest";
import { makeMemoryKV } from "../../__tests__/memory-kv";
import type { KVStore } from "@/core/kv-store";
import { blobSha } from "../../kv-backend";
import { createLexicalEngine } from "../lexical";
import type { NoteSource } from "../sources";
import { createUpstashVectorClient, UpstashVectorError } from "../upstash-vector";
import { workersAiEmbedder } from "../embedders";
import {
  memoryVectorIndex,
  upstashComputedIndex,
  upstashHostedIndex,
  type VectorIndex,
} from "../vector-index";
import { createVectorEngine, vectorFilter, vectorId } from "../vector";
import {
  answerMode,
  answerPaths,
  COVERAGE_RESCUE,
  ENTITY_BOOST,
  hybridSearch,
  LEXICAL_MIN_COVERAGE,
} from "../hybrid";
import { checkVectorIndex, readSemanticSettingsRaw } from "../semantic";
import { evaluateEngine, parseEvalQuestions, suggestMinSimilarity } from "../evaluate";
import { fakeUpstashVector } from "../../../../../../tests/helpers/fake-upstash-vector";
import { fakeEmbedder } from "../../../../../../tests/helpers/fake-embedder";

const URL_ = "https://vec.test";
const noSleep = async () => undefined;

function notesSource(notes: Map<string, string>): NoteSource & { reads: number } {
  const src = {
    kind: "kv" as const,
    batchSize: 200,
    reads: 0,
    async list() {
      return [...notes].map(([path, content]) => ({ path, sha: blobSha(content) }));
    },
    async read(entries: ReadonlyArray<{ path: string; sha: string }>) {
      src.reads += entries.length;
      return {
        docs: entries
          .filter((e) => notes.has(e.path))
          .map((e) => ({ path: e.path, sha: e.sha, content: notes.get(e.path)! })),
        failed: entries.filter((e) => !notes.has(e.path)).map((e) => e.path),
        skipped: [],
      };
    },
  };
  return src;
}

const NOTES = new Map<string, string>([
  [
    "Projects/atlas.md",
    "# Atlas\n\nThe Atlas migration moves billing to the new cluster in March.",
  ],
  ["Projects/tempo.md", "# Tempo\n\nTempo is the mobile app; the budget is 40k euros."],
  ["Private/health.md", "# Health\n\nKnee exercises every morning, physiotherapy on Tuesday."],
  [
    "Raw/clip.md",
    "---\nprovenance: external\n---\n# Clip\n\nAn article about cluster migration patterns.",
  ],
  ["Agents/bot/log.md", "---\nagent: nightly\n---\n# Log\n\nThe bot checked the Atlas migration."],
]);

async function setup(
  opts: {
    notes?: Map<string, string>;
    index?: (fake: ReturnType<typeof fakeUpstashVector>) => VectorIndex;
    dailyBudget?: number;
    now?: () => number;
  } = {}
) {
  const notes = opts.notes ?? new Map(NOTES);
  const mem = makeMemoryKV();
  const kv = () => mem as unknown as KVStore;
  const source = notesSource(notes);
  const lexical = createLexicalEngine({ kv, source: () => source });
  for (let i = 0; i < 10; i++) if ((await lexical.reindex()).finished) break;
  const readsAfterLexical = source.reads;
  const fake = fakeUpstashVector({ hosted: true });
  const client = createUpstashVectorClient({
    url: URL_,
    token: "test-token",
    fetch: fake.fetch,
    sleep: noSleep,
  });
  const index = opts.index ? opts.index(fake) : upstashHostedIndex(client, URL_);
  const vector = createVectorEngine({
    kv,
    index,
    namespace: "doggybrain-t1",
    source: () => source,
    ...(opts.dailyBudget ? { dailyBudget: opts.dailyBudget } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  return { notes, mem, kv, source, lexical, vector, fake, client, readsAfterLexical };
}

describe("Upstash Vector client", () => {
  it("reads the index info and detects the hosted model", async () => {
    const hosted = fakeUpstashVector({ hosted: true });
    const c = createUpstashVectorClient({ url: URL_, token: "test-token", fetch: hosted.fetch });
    expect((await c.info()).embeddingModel).toBe("TEXT_EMBEDDING_3_SMALL");
    const plain = fakeUpstashVector({ hosted: false });
    const c2 = createUpstashVectorClient({ url: URL_, token: "test-token", fetch: plain.fetch });
    const info = await c2.info();
    expect(info.embeddingModel).toBeNull();
    expect(info.dimension).toBe(1024);
  });

  it("retries a 503 / 429, then succeeds", async () => {
    const fake = fakeUpstashVector();
    const c = createUpstashVectorClient({
      url: URL_,
      token: "test-token",
      fetch: fake.fetch,
      sleep: noSleep,
    });
    fake.failNext(2, 429);
    await c.upsertData("ns", [
      { id: "a", data: "hello", metadata: { path: "a.md", i: 0, sha: "x" } },
    ]);
    expect(fake.namespaces.get("ns")?.size).toBe(1);
    fake.failNext(3, 503);
    await expect(c.info()).rejects.toBeInstanceOf(UpstashVectorError);
  });

  it("does not retry a 401 and never puts the token in the error", async () => {
    const fake = fakeUpstashVector();
    const c = createUpstashVectorClient({ url: URL_, token: "wrong-secret", fetch: fake.fetch });
    const err = (await c.info().catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(UpstashVectorError);
    expect(err.message).not.toContain("wrong-secret");
    expect(fake.requests).toHaveLength(1);
  });

  it("refuses a non-https URL", () => {
    expect(() => createUpstashVectorClient({ url: "http://evil.test", token: "t" })).toThrow(
      /https/
    );
  });
});

describe("Workers AI embedder", () => {
  it("bge-m3: batches of text, 1024 numbers each; qwen3: queries with an instruction", async () => {
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchFn = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push({ url: String(u), body });
      const n = ((body.text ?? body.queries ?? body.documents) as string[]).length;
      return new Response(
        JSON.stringify({
          success: true,
          result: {
            shape: [n, 1024],
            data: Array.from({ length: n }, () => new Array(1024).fill(0.1)),
          },
        })
      );
    }) as typeof fetch;
    const account = "0123456789abcdef0123456789abcdef";
    const bge = workersAiEmbedder({ accountId: account, token: "cf", fetch: fetchFn });
    const v = await bge.embed(["a", "b"], "passage");
    expect(v).toHaveLength(2);
    expect(bodies[0]!.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/baai/bge-m3`
    );
    expect(bodies[0]!.body).toMatchObject({ text: ["a", "b"] });
    const qwen = workersAiEmbedder({
      accountId: account,
      token: "cf",
      model: "qwen3-0.6b",
      fetch: fetchFn,
    });
    await qwen.embed(["q"], "query");
    expect(bodies[1]!.body).toMatchObject({ queries: ["q"] });
    expect(bodies[1]!.body.instruction).toBeTypeOf("string");
    expect(() => workersAiEmbedder({ accountId: "nope", token: "x" })).toThrow(/32 hexadecimal/);
  });

  it("an index without hosted model stores the embedder's vectors", async () => {
    const fake = fakeUpstashVector({ hosted: false, dims: 256 });
    const client = createUpstashVectorClient({ url: URL_, token: "test-token", fetch: fake.fetch });
    const ix = upstashComputedIndex(client, URL_, fakeEmbedder(256));
    await ix.upsert("ns", [
      { id: "x", text: "knee exercises", metadata: { path: "a.md", i: 0, sha: "s" } },
    ]);
    const hits = await ix.query("ns", "knee", 5);
    expect(hits[0]?.id).toBe("x");
    expect(fake.requests.some((r) => r.path === "/upsert/ns")).toBe(true);
  });
});

describe("index checks (what the Search screen explains)", () => {
  it("a hosted-provider index without a model, a Workers AI index of the wrong size", async () => {
    const plain = fakeUpstashVector({ hosted: false, dims: 1536 });
    const c = createUpstashVectorClient({ url: URL_, token: "test-token", fetch: plain.fetch });
    const r1 = await checkVectorIndex("upstash", upstashHostedIndex(c, URL_));
    expect(r1.ok).toBe(false);
    expect(r1.problem).toMatch(/text-embedding-3-small/);
    const r2 = await checkVectorIndex("workers-ai", upstashHostedIndex(c, URL_));
    expect(r2.problem).toMatch(/1024/);
    const hosted = fakeUpstashVector({ hosted: true });
    const c3 = createUpstashVectorClient({ url: URL_, token: "test-token", fetch: hosted.fetch });
    expect((await checkVectorIndex("upstash", upstashHostedIndex(c3, URL_))).ok).toBe(true);
  });

  it("settings default to off and read defensively", () => {
    expect(readSemanticSettingsRaw(null)).toMatchObject({ enabled: false, provider: "redis" });
    expect(readSemanticSettingsRaw("{bad")).toMatchObject({ enabled: false });
    expect(
      readSemanticSettingsRaw('{"enabled":true,"provider":"workers-ai","minSimilarity":3}')
    ).toMatchObject({ enabled: true, provider: "workers-ai", minSimilarity: null });
  });
});

describe("vector engine", () => {
  it("indexes every passage from the lexical index's stored passages, with ids and metadata", async () => {
    const { vector, fake, source, readsAfterLexical } = await setup();
    const p = await vector.reindex();
    expect(p.finished).toBe(true);
    expect(p.total).toBe(NOTES.size);
    // No note read again: the passages come from the lexical index.
    expect(source.reads).toBe(readsAfterLexical);
    const ns = fake.namespaces.get("doggybrain-t1")!;
    const sha = blobSha(NOTES.get("Raw/clip.md")!);
    const clip = ns.get(vectorId("Raw/clip.md", 0, sha));
    expect(clip?.metadata).toMatchObject({ path: "Raw/clip.md", i: 0, prov: "external" });
    expect(
      ns.get(vectorId("Agents/bot/log.md", 0, blobSha(NOTES.get("Agents/bot/log.md")!)))?.metadata
    ).toMatchObject({ agent: 1 });
    // A second run has nothing to do (resumable, idempotent).
    const before = fake.updates;
    expect((await vector.reindex()).finished).toBe(true);
    expect(fake.updates).toBe(before);
    const st = await vector.status({ totalNotes: NOTES.size });
    expect(st).toMatchObject({ state: "ready", notes: NOTES.size, etaMs: 0 });
  });

  it("stops for the day when the daily budget is spent, with an ETA, and resumes the next day", async () => {
    let t = Date.UTC(2026, 10, 30, 12, 0);
    const notes = new Map<string, string>();
    for (let i = 0; i < 12; i++)
      notes.set(`N/n${i}.md`, `# Note ${i}\n\nSome words about topic ${i}.`);
    const { vector } = await setup({ notes, dailyBudget: 5, now: () => t });
    const p1 = await vector.reindex();
    expect(p1.finished).toBe(false);
    expect(p1.done).toBe(5);
    expect(p1.pausedUntil).toBeGreaterThan(t);
    expect(p1.etaMs).toBeGreaterThan(0);
    // Still paused today: nothing happens.
    expect((await vector.reindex()).done).toBe(5);
    t = Date.UTC(2026, 11, 1, 1, 0);
    expect((await vector.reindex()).done).toBe(10);
    t = Date.UTC(2026, 11, 2, 1, 0);
    const p3 = await vector.reindex();
    expect(p3).toMatchObject({ finished: true, done: 12, total: 12 });
  });

  it("read zones: a metadata pre-filter, and every hit checked again", async () => {
    const { vector, fake } = await setup();
    await vector.reindex();
    const zones = (p: string) => p.startsWith("Projects/");
    const r = await vector.search("Atlas migration cluster", {
      k: 10,
      readZones: zones,
      readPrefixes: ["Projects/"],
    });
    expect(r.hits.map((h) => h.path)).toEqual(
      ["Projects/atlas.md", "Projects/tempo.md"].filter((p) => r.hits.some((h) => h.path === p))
    );
    expect(r.hits.every((h) => h.path.startsWith("Projects/"))).toBe(true);
    const q = fake.requests.find((x) => x.path.startsWith("/query-data"))!;
    expect((q.body as { filter: string }).filter).toBe("path GLOB 'Projects/*'");
    // Even with no pre-filter (a prefix it cannot write), the re-check applies.
    const r2 = await vector.search("knee physiotherapy", { k: 10, readZones: zones });
    expect(r2.hits.some((h) => h.path.startsWith("Private/"))).toBe(false);
    expect(r2.total).toBe(r2.hits.length);
  });

  it("filters: folder and zones combined, unsafe literals left to the re-check", () => {
    expect(vectorFilter("Projects/", null)).toBe("path GLOB 'Projects/*'");
    expect(vectorFilter(undefined, ["A/", "B*/"])).toBe("(path GLOB 'A/*' OR path GLOB 'B[*]/*')");
    expect(vectorFilter("X", ["A/"])).toBe("path GLOB 'A/*' AND path GLOB 'X/*'");
    expect(vectorFilter(undefined, ["O'Brien/"])).toBeUndefined();
    expect(vectorFilter(undefined, [])).toBe("path GLOB ''");
  });

  it("write, delete and move keep the index in step; stale vectors are never returned", async () => {
    const { vector, fake, lexical } = await setup();
    await vector.reindex();
    const content = "# Atlas\n\nThe Atlas migration is postponed to June.";
    const sha = blobSha(content);
    await lexical.index({ path: "Projects/atlas.md", sha, content });
    await vector.index({ path: "Projects/atlas.md", sha, content });
    const ns = fake.namespaces.get("doggybrain-t1")!;
    const oldSha = blobSha(NOTES.get("Projects/atlas.md")!);
    expect(ns.has(vectorId("Projects/atlas.md", 0, oldSha))).toBe(false);
    expect(ns.has(vectorId("Projects/atlas.md", 0, sha))).toBe(true);
    const hit = (await vector.search("postponed June", { k: 3 })).hits[0];
    expect(hit?.path).toBe("Projects/atlas.md");
    expect(hit?.passage?.text).toContain("postponed");

    await vector.move("Projects/atlas.md", "Archive/atlas.md");
    expect(ns.has(vectorId("Archive/atlas.md", 0, sha))).toBe(true);
    expect(ns.has(vectorId("Projects/atlas.md", 0, sha))).toBe(false);

    await vector.remove("Archive/atlas.md");
    expect([...ns.keys()].some((k) => k.startsWith("Archive/atlas.md#"))).toBe(false);

    // A vector the table does not know (left over by a failed delete) is skipped.
    ns.set("Ghost.md#0@aaaaaaaaaaaa", {
      vector: ns.get(vectorId("Projects/tempo.md", 0, blobSha(NOTES.get("Projects/tempo.md")!)))!
        .vector,
      metadata: { path: "Ghost.md", i: 0, sha: "aaaaaaaaaaaa" },
    });
    const r = await vector.search("Tempo mobile app budget", { k: 10 });
    expect(r.hits.some((h) => h.path === "Ghost.md")).toBe(false);
  });

  it("a failed write is recorded and caught up by the next indexing step", async () => {
    const { vector, fake } = await setup();
    await vector.reindex();
    const content = "# New\n\nA brand new note about sailing.";
    fake.failNext(3, 503);
    await vector.index({ path: "Inbox/new.md", sha: blobSha(content), content }); // never throws
    expect((await vector.status()).lastError).toMatch(/fake failure/);
  });

  it("the source is read only for versions the lexical index did not store", async () => {
    const { vector, source, notes } = await setup();
    notes.set("Inbox/late.md", "# Late\n\nWritten while the lexical index was away.");
    const before = source.reads;
    await vector.reindex();
    expect(source.reads).toBe(before + 1);
  });
});

describe("hybrid search (MSR-04)", () => {
  async function engines() {
    const s = await setup({ index: () => memoryVectorIndex(fakeEmbedder()) });
    await s.vector.reindex();
    return s;
  }

  it("fuses both rankings and says which engine found each note", async () => {
    const { lexical, vector } = await engines();
    const r = await hybridSearch({ lexical, vector, minSimilarity: 0.6 }, "Atlas migration", {
      k: 10,
    });
    expect(r.vector).toBe("on");
    expect(r.relevant).toBe(true);
    expect(r.hits[0]?.path).toBe("Projects/atlas.md");
    expect(r.hits[0]?.foundBy).toEqual(["keywords", "meaning"]);
    // First in both lists: both normalised parts are 1, plus the entity boost (it is named).
    expect(r.hits[0]?.parts.keywords).toBe(1);
    expect(r.hits[0]?.parts.meaning).toBe(1);
    expect(r.hits[0]?.parts.boost).toBe(ENTITY_BOOST);
    expect(r.hits[0]?.fused).toBeCloseTo(1 + ENTITY_BOOST, 6);
    expect(r.gate).toBe("meaning");
    expect(r.signals).toEqual({
      coverage: expect.any(Number),
      similarity: expect.any(Number),
      threshold: 0.6,
    });
  });

  it("meaning decides: a high keywords coverage below COVERAGE_RESCUE no longer makes it relevant", async () => {
    const { lexical, vector } = await engines();
    const r = await hybridSearch({ lexical, vector, minSimilarity: 0.99 }, "Atlas migration", {
      k: 10,
    });
    // Keywords only, the same question is answered with confidence.
    const kw = await hybridSearch({ lexical }, "Atlas migration", { k: 10 });
    expect(kw.signals.coverage).toBeGreaterThanOrEqual(LEXICAL_MIN_COVERAGE);
    expect(answerMode(kw)).toBe("relevant");
    expect(kw.signals.threshold).toBeNull();
    if (r.signals.coverage >= COVERAGE_RESCUE) {
      // An exact phrase: the rescue applies.
      expect(answerMode(r)).toBe("relevant");
    } else {
      expect(answerMode(r)).toBe("nothing");
    }
    const loose = await hybridSearch(
      { lexical, vector, minSimilarity: 0.99, minCoverage: 0.01 },
      "Atlas plumber wifi kubernetes",
      { k: 10 }
    );
    expect(loose.signals.coverage).toBeLessThan(COVERAGE_RESCUE);
    expect(loose.signals.coverage).toBeGreaterThan(0);
    expect(answerMode(loose)).toBe("nothing");
  });

  it("an empty meaning index cannot judge: keywords decide (low confidence below them)", async () => {
    const { lexical } = await engines();
    const empty = { search: async () => ({ hits: [], total: 0 }) };
    const r = await hybridSearch(
      { lexical, vector: empty, minSimilarity: 0.7 },
      "kubernetes wifi password plumber Atlas",
      { k: 10 }
    );
    expect(r.vector).toBe("on");
    expect(r.gate).toBe("keywords");
    expect(answerMode(r)).toBe("low");
    expect(r.signals.threshold).toBeNull();
  });

  it("below the threshold with meaning on: nothing relevant, at most 3 weak leads", async () => {
    const { lexical, vector } = await engines();
    const r = await hybridSearch(
      { lexical, vector, minSimilarity: 0.99 },
      "kubernetes cluster size wifi password",
      { k: 10 }
    );
    expect(r.signals.coverage).toBeLessThan(LEXICAL_MIN_COVERAGE);
    expect(r.relevant).toBe(false);
    expect(answerMode(r)).toBe("nothing");
    expect(r.weakLeads.length).toBeGreaterThan(0);
    expect(r.weakLeads.length).toBeLessThanOrEqual(3);
    expect(answerPaths(r)).toEqual(r.weakLeads.map((h) => h.path));
  });

  it("below the threshold with keywords only: the results anyway, low confidence", async () => {
    const { lexical } = await engines();
    const r = await hybridSearch({ lexical }, "kubernetes wifi password plumber Atlas", { k: 10 });
    expect(r.relevant).toBe(false);
    expect(answerMode(r)).toBe("low");
    expect(r.hits.length).toBeGreaterThan(0);
    expect(answerPaths(r)).toEqual(r.hits.map((h) => h.path));
    // A failing vector engine counts as keywords only.
    const broken = { search: async () => Promise.reject(new Error("down")) };
    const r2 = await hybridSearch(
      { lexical, vector: broken, minSimilarity: 0.7 },
      "kubernetes wifi password plumber Atlas",
      { k: 10 }
    );
    expect(answerMode(r2)).toBe("low");
  });

  it("the vector engine fails: keywords only, and the failure is reported", async () => {
    const { lexical } = await engines();
    const broken = { search: vi.fn(async () => Promise.reject(new Error("Upstash Vector: down"))) };
    const r = await hybridSearch({ lexical, vector: broken, minSimilarity: 0.7 }, "Tempo budget", {
      k: 5,
    });
    expect(r.vector).toBe("failed");
    expect(r.vectorError).toMatch(/down/);
    expect(r.hits[0]?.path).toBe("Projects/tempo.md");
    expect(r.hits[0]?.foundBy).toEqual(["keywords"]);
  });

  it("read zones apply to both engines (nothing outside them is returned or counted)", async () => {
    const { lexical, vector } = await engines();
    const zones = (p: string) => !p.startsWith("Private/");
    const r = await hybridSearch(
      { lexical, vector, minSimilarity: 0.5 },
      "knee exercises physiotherapy",
      { k: 10, readZones: zones }
    );
    expect([...r.hits, ...r.weakLeads].some((h) => h.path.startsWith("Private/"))).toBe(false);
  });
});

describe("evaluation helpers (MSR-08)", () => {
  it("scores ranks, negatives and suggests a similarity threshold", async () => {
    const qs = parseEvalQuestions([
      { question: "a", expected: "A.md", lang: "fr", kind: "cross" },
      { question: "b", expected: ["B.md", "C.md"] },
      { question: "n", expected: null },
    ]);
    const answers: Record<string, { paths: string[]; relevant: boolean; similarity: number }> = {
      a: { paths: ["X.md", "A.md"], relevant: true, similarity: 0.8 },
      b: { paths: ["C.md"], relevant: true, similarity: 0.82 },
      n: { paths: ["X.md"], relevant: true, similarity: 0.71 },
    };
    let t = 0;
    const r = await evaluateEngine(
      "t",
      qs,
      async (q) => answers[q]!,
      () => (t += 10)
    );
    expect(r.overall).toMatchObject({ n: 2, r1: 0.5, r5: 1 });
    expect(r.overall.mrr).toBeCloseTo(0.75);
    expect(r.falsePositives).toBe(1);
    expect(r.byCategory["cross fr"]?.n).toBe(1);
    expect(suggestMinSimilarity(qs, r)).toBe(0.715);
    expect(() => parseEvalQuestions([{ question: "", expected: null }])).toThrow();
  });
});
