/**
 * Built-in search by meaning (provider "redis"): the `VectorIndex` on the
 * instance's own Upstash Redis, with no network — a fake Upstash Redis REST
 * server (`tests/helpers/fake-upstash-redis.ts`) behind the real raw
 * command channel of `UpstashKV` (`createUpstashRawRedis`):
 *   - the documented command shapes (SEARCH.CREATE, JSON.SET pipeline,
 *     SEARCH.QUERY with `$ann` + tenant filter, DEL, SCAN);
 *   - the capability probe and its plain-English failures;
 *   - tenant isolation (filter, key prefix, stored tenant);
 *   - the engine on it: indexing, the wait for background indexing, the
 *     "index full" stop, deleteNamespace;
 *   - the relevance threshold with this provider's scores.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeMemoryKV } from "../../__tests__/memory-kv";
import { createUpstashRawRedis, type KVStore } from "@/core/kv-store";
import { blobSha } from "../../kv-backend";
import { createLexicalEngine } from "../lexical";
import type { NoteSource } from "../sources";
import {
  explainRedisSearchError,
  passageKey,
  REDIS_DOC_PREFIX,
  REDIS_SEARCH_INDEX,
  redisSearchIndex,
  tenantKeyPrefix,
} from "../redis-search";
import { createVectorEngine } from "../vector";
import { answerMode, hybridSearch } from "../hybrid";
import { DEFAULT_MIN_SIMILARITY, minSimilarityFor, readSemanticSettingsRaw } from "../semantic";
import {
  fakeUpstashRedis,
  type FakeUpstashRedis,
} from "../../../../../../tests/helpers/fake-upstash-redis";

const BASE = "https://redis.test";
const noSleep = async () => undefined;

let fake: FakeUpstashRedis;

function useFake(opts: Parameters<typeof fakeUpstashRedis>[0] = {}) {
  fake = fakeUpstashRedis({ base: BASE, ...opts });
  vi.stubGlobal("fetch", fake.fetch);
  return redisSearchIndex(createUpstashRawRedis(BASE, "redis-token"), { sleep: noSleep });
}

beforeEach(() => {
  useFake();
});
afterEach(() => vi.unstubAllGlobals());

const NOTES = new Map<string, string>([
  [
    "Projects/atlas.md",
    "# Atlas\n\nThe Atlas migration moves billing to the new cluster in March.",
  ],
  ["Projects/tempo.md", "# Tempo\n\nTempo is the mobile app; the budget is 40k euros."],
  ["Private/health.md", "# Health\n\nKnee exercises every morning, physiotherapy on Tuesday."],
]);

function notesSource(notes: Map<string, string>): NoteSource {
  return {
    kind: "kv" as const,
    batchSize: 200,
    async list() {
      return [...notes].map(([path, content]) => ({ path, sha: blobSha(content) }));
    },
    async read(entries) {
      return {
        docs: entries
          .filter((e) => notes.has(e.path))
          .map((e) => ({ path: e.path, sha: e.sha, content: notes.get(e.path)! })),
        failed: entries.filter((e) => !notes.has(e.path)).map((e) => e.path),
        skipped: [],
      };
    },
  };
}

async function engineOn(index: ReturnType<typeof redisSearchIndex>, ns: string, notes = NOTES) {
  const mem = makeMemoryKV();
  const kv = () => mem as unknown as KVStore;
  const source = notesSource(notes);
  const lexical = createLexicalEngine({ kv, source: () => source });
  for (let i = 0; i < 10; i++) if ((await lexical.reindex()).finished) break;
  const vector = createVectorEngine({ kv, index, namespace: ns, source: () => source });
  return { mem, lexical, vector };
}

describe("built-in index: command shapes (Upstash docs)", () => {
  it("creates one JSON index over vsem: with a HYBRID text and a KEYWORD tenant", async () => {
    const ix = useFake();
    await ix.ensure();
    expect(fake.commands[0]).toEqual([
      "SEARCH.CREATE",
      REDIS_SEARCH_INDEX,
      "ON",
      "JSON",
      "PREFIX",
      1,
      REDIS_DOC_PREFIX,
      "EXISTSOK",
      "SCHEMA",
      "text",
      "HYBRID",
      "tenant",
      "KEYWORD",
    ]);
    // Idempotent (EXISTSOK answers 0 for the same configuration).
    await ix.ensure();
    expect(fake.indexes.size).toBe(1);
    // Apart from the lexical index's keys and the tenant KV prefixes.
    expect(REDIS_DOC_PREFIX.startsWith("vsearch:")).toBe(false);
    expect(REDIS_DOC_PREFIX.startsWith("tenant:")).toBe(false);
  });

  it("upserts JSON documents in one pipeline and queries with $ann + the tenant filter", async () => {
    const ix = useFake();
    await ix.ensure();
    await ix.upsert("doggybrain-a", [
      {
        id: "Projects/atlas.md#0@abc",
        text: "Atlas migration in March",
        metadata: { path: "Projects/atlas.md", i: 0, sha: "abc", heading: "Atlas" },
      },
    ]);
    const set = fake.commands.find((c) => c[0] === "JSON.SET")!;
    expect(set[1]).toBe(passageKey("doggybrain-a", "Projects/atlas.md#0@abc"));
    expect(String(set[1]).startsWith(tenantKeyPrefix("doggybrain-a"))).toBe(true);
    expect(set[2]).toBe("$");
    expect(JSON.parse(String(set[3]))).toMatchObject({
      text: "Atlas migration in March",
      tenant: "doggybrain-a",
      path: "Projects/atlas.md",
      i: 0,
      sha: "abc",
      heading: "Atlas",
    });
    await ix.settle!();
    expect(fake.commands.at(-1)).toEqual(["SEARCH.WAITINDEXING", REDIS_SEARCH_INDEX]);

    const hits = await ix.query("doggybrain-a", "Atlas migration", 30);
    const q = fake.commands.find((c) => c[0] === "SEARCH.QUERY")!;
    expect(q[1]).toBe(REDIS_SEARCH_INDEX);
    expect(JSON.parse(String(q[2]))).toEqual({
      $ann: { field: "text", query: "Atlas migration", filter: { tenant: "doggybrain-a" } },
    });
    expect(q.slice(3)).toEqual(["LIMIT", 30]);
    expect(hits[0]).toMatchObject({
      id: "Projects/atlas.md#0@abc",
      metadata: { path: "Projects/atlas.md", i: 0, sha: "abc" },
    });
    expect(hits[0]!.score).toBeGreaterThan(0.5);
    expect(hits[0]!.score).toBeLessThanOrEqual(1);
  });

  it("reads scores sent as strings (RESP2) and a missing index as an error", async () => {
    const ix = useFake({ stringScores: true, autoIndex: true });
    await ix.ensure();
    await ix.upsert("t", [
      { id: "a#0@x", text: "knee exercises", metadata: { path: "a", i: 0, sha: "x" } },
    ]);
    const [hit] = await ix.query("t", "knee", 5);
    expect(typeof hit!.score).toBe("number");
    fake.indexes.clear();
    await expect(ix.query("t", "knee", 5)).rejects.toThrow(/does not exist/);
  });

  it("deleteIds and deleteNamespace remove only that tenant's documents (SCAN + DEL)", async () => {
    const ix = useFake({ autoIndex: true });
    await ix.ensure();
    const item = (p: string) => ({
      id: `${p}#0@x`,
      text: p,
      metadata: { path: p, i: 0, sha: "x" },
    });
    await ix.upsert("a", [item("one"), item("two"), item("three")]);
    await ix.upsert("b", [item("one")]);
    await ix.deleteIds("a", ["one#0@x"]);
    expect(fake.strings.has(passageKey("a", "one#0@x"))).toBe(false);
    await ix.deleteNamespace("a");
    const keys = [...fake.strings.keys()];
    expect(keys.some((k) => k.startsWith(tenantKeyPrefix("a")))).toBe(false);
    expect(keys).toEqual([passageKey("b", "one#0@x")]);
    const scan = fake.commands.find((c) => c[0] === "SCAN")!;
    expect(scan).toEqual(["SCAN", "0", "MATCH", `${tenantKeyPrefix("a")}*`, "COUNT", 500]);
  });

  it("info: documents and pending writes from SEARCH.DESCRIBE + SEARCH.COUNT", async () => {
    const ix = useFake();
    expect(await ix.health()).toMatchObject({ exists: false, documents: 0 });
    await ix.ensure();
    await ix.upsert("t", [
      { id: "a#0@x", text: "alpha", metadata: { path: "a", i: 0, sha: "x" } },
      { id: "b#0@x", text: "beta", metadata: { path: "b", i: 0, sha: "x" } },
    ]);
    expect(await ix.health()).toEqual({ exists: true, documents: 0, pending: 2, hybrid: true });
    await ix.settle!();
    const info = await ix.info();
    expect(info).toMatchObject({ vectorCount: 2, pendingVectorCount: 0 });
    expect(info.embeddingModel).toMatch(/OpenAI/);
  });
});

describe("built-in index: capability probe", () => {
  it("creates the index, finds a test sentence by meaning, and deletes it", async () => {
    const ix = useFake();
    const r = await ix.probe();
    expect(r).toMatchObject({ ok: true, reason: null, message: null });
    expect(fake.indexes.has(REDIS_SEARCH_INDEX)).toBe(true);
    expect([...fake.strings.keys()]).toEqual([]);
    const ann = fake.commands.find((c) => c[0] === "SEARCH.QUERY")!;
    expect(ann.at(-1)).toBe("NOCONTENT");
  });

  it.each([
    [{ search: false }, "no-search", /does not offer Redis Search/],
    [{ hybrid: false }, "no-hybrid", /not its search-by-meaning fields/],
    [{ maxIndexes: 0 }, "index-limit", /no more search indexes/],
    [{ meaning: false }, "no-meaning", /did not find a test sentence/],
  ] as const)("%o → %s, in plain English", async (opts, reason, message) => {
    const ix = useFake(opts);
    const r = await ix.probe({ timeoutMs: 0 });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe(reason);
    expect(r.message).toMatch(message);
    // The test sentence never stays behind.
    expect([...fake.strings.keys()].filter((k) => k.includes("probe"))).toEqual([]);
  });

  it("an unreachable database, and never the token in a message", async () => {
    const ix = useFake();
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const r = await ix.probe();
    expect(r).toMatchObject({ ok: false, reason: "unreachable" });
    expect(JSON.stringify(r)).not.toContain("redis-token");
  });

  it("an index of that name made by something else is a conflict; ours is recreated", async () => {
    const ix = useFake({ maxIndexes: 2 });
    fake.indexes.set(REDIS_SEARCH_INDEX, {
      name: REDIS_SEARCH_INDEX,
      prefix: "other:",
      schema: ["title", "TEXT"],
    });
    expect((await ix.probe()).reason).toBe("conflict");
    fake.indexes.set(REDIS_SEARCH_INDEX, {
      name: REDIS_SEARCH_INDEX,
      prefix: REDIS_DOC_PREFIX,
      schema: ["text", "TEXT"],
    });
    expect((await ix.probe()).ok).toBe(true);
    expect(fake.indexes.get(REDIS_SEARCH_INDEX)!.schema).toEqual([
      "text",
      "HYBRID",
      "tenant",
      "KEYWORD",
    ]);
  });

  it("classifies errors defensively", () => {
    expect(explainRedisSearchError(new Error("ERR unknown command 'SEARCH.CREATE'")).reason).toBe(
      "no-search"
    );
    expect(explainRedisSearchError(new Error("ERR daily request limit exceeded")).reason).toBe(
      "quota"
    );
    expect(explainRedisSearchError(new Error("ERR something odd")).reason).toBe("error");
  });
});

describe("built-in index: the engine on it", () => {
  it("indexes every note, waits for background indexing, finds by meaning", async () => {
    const ix = useFake();
    await ix.ensure();
    const { vector } = await engineOn(ix, "doggybrain-default");
    const p = await vector.reindex();
    expect(p.finished).toBe(true);
    // The wait after a complete run makes the passages searchable.
    expect(fake.commands.some((c) => c[0] === "SEARCH.WAITINDEXING")).toBe(true);
    const r = await vector.search("knee physiotherapy", { k: 5 });
    expect(r.hits[0]?.path).toBe("Private/health.md");
    const st = await vector.status({ totalNotes: NOTES.size });
    expect(st).toMatchObject({ state: "ready", provider: "redis", full: false, capacity: 10_000 });
  });

  it("tenant isolation: one index, two tenants, each sees only its own notes", async () => {
    const ix = useFake();
    await ix.ensure();
    const a = await engineOn(ix, "doggybrain-a");
    const b = await engineOn(
      ix,
      "doggybrain-b",
      new Map([["Other/b.md", "# B\n\nKnee surgery notes of tenant B, physiotherapy plan."]])
    );
    await a.vector.reindex();
    await b.vector.reindex();
    const ra = await a.vector.search("knee physiotherapy", { k: 10 });
    expect(ra.hits.map((h) => h.path)).not.toContain("Other/b.md");
    const rb = await b.vector.search("knee physiotherapy", { k: 10 });
    expect(rb.hits.map((h) => h.path)).toEqual(["Other/b.md"]);
    // Every query carries the tenant filter.
    for (const c of fake.commands.filter((c) => c[0] === "SEARCH.QUERY")) {
      const q = JSON.parse(String(c[2])) as { $ann: { filter: { tenant: string } } };
      expect(["doggybrain-a", "doggybrain-b"]).toContain(q.$ann.filter.tenant);
    }
    // A document that claims tenant A under tenant B's keys is dropped too.
    fake.strings.set(
      `${tenantKeyPrefix("doggybrain-b")}forged`,
      JSON.stringify({
        text: "knee physiotherapy",
        tenant: "doggybrain-a",
        path: "Other/b.md",
        i: 0,
        sha: "x",
      })
    );
    await ix.settle!();
    const raw = await ix.query("doggybrain-a", "knee physiotherapy", 50);
    expect(raw.every((m) => m.metadata?.path !== "Other/b.md")).toBe(true);
    // Forgetting tenant A leaves tenant B untouched.
    await ix.deleteNamespace("doggybrain-a");
    expect((await b.vector.search("knee physiotherapy", { k: 10 })).hits).toHaveLength(1);
  });

  it("stops with 'index full' at the capacity, without failing; resumes when there is room", async () => {
    fake = fakeUpstashRedis({ base: BASE });
    vi.stubGlobal("fetch", fake.fetch);
    const ix = redisSearchIndex(createUpstashRawRedis(BASE, "redis-token"), {
      capacity: 2,
      sleep: noSleep,
    });
    await ix.ensure();
    const { vector } = await engineOn(ix, "t");
    const p = await vector.reindex();
    expect(p.finished).toBe(false);
    expect(p.full).toBe(true);
    const st = await vector.status({ totalNotes: NOTES.size });
    expect(st.full).toBe(true);
    expect(st.lastError).toMatch(/full/);
    // The write path does not send more passages while full.
    const before = fake.strings.size;
    await vector.index({ path: "New/n.md", sha: "abc", content: "# N\n\nA new note." });
    expect(fake.strings.size).toBe(before);
  });

  it("a plan limit answered by Upstash also reads as 'full', not as a failure", async () => {
    const ix = useFake({ maxDocuments: 1 });
    await ix.ensure();
    const { vector } = await engineOn(ix, "t");
    const p = await vector.reindex();
    expect(p.full).toBe(true);
    expect((await vector.status()).full).toBe(true);
  });
});

describe("built-in index: relevance threshold", () => {
  it("defaults: the built-in provider is the default and its threshold is 0.715 (first real-vault measure)", () => {
    expect(readSemanticSettingsRaw(null)).toMatchObject({ enabled: false, provider: "redis" });
    // Settings saved before it, without a provider, meant Upstash Vector.
    expect(readSemanticSettingsRaw('{"enabled":true}')).toMatchObject({ provider: "upstash" });
    expect(readSemanticSettingsRaw('{"enabled":true,"provider":"redis"}').provider).toBe("redis");
    expect(DEFAULT_MIN_SIMILARITY.redis).toBe(0.715);
    expect(
      minSimilarityFor({ enabled: true, provider: "redis", acceptedAt: null, minSimilarity: null })
    ).toBe(0.715);
  });

  it("a close passage passes the threshold; an unrelated question gets 'nothing relevant'", async () => {
    const ix = useFake();
    await ix.ensure();
    const { lexical, vector } = await engineOn(ix, "t");
    await vector.reindex();
    const minSimilarity = DEFAULT_MIN_SIMILARITY.redis;
    const good = await hybridSearch({ lexical, vector, minSimilarity }, "Tempo mobile app budget", {
      k: 5,
    });
    expect(good.signals.similarity).toBeGreaterThanOrEqual(minSimilarity);
    expect(answerMode(good)).toBe("relevant");
    const none = await hybridSearch({ lexical, vector, minSimilarity }, "wifi password plumber", {
      k: 5,
    });
    expect(none.vector).toBe("on");
    expect(none.signals.similarity!).toBeLessThan(minSimilarity);
    expect(answerMode(none)).toBe("nothing");
  });
});
