/**
 * MSR-01 acceptance: p95 < 300 ms on 5 000 notes / 20 000 passages, and
 * "note n° 4 000 found by its content".
 *
 * Synthetic corpus (Zipf-distributed vocabulary of 20 000 words, 4 sections
 * of ~90 words per note), built once through the real reindex path into an
 * in-memory KV. Searches then run against a KV that adds 5 ms per round
 * trip (an Upstash call from a Vercel function in the same region), from a
 * cold instance (no cache) and from a warm one.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { makeMemoryKV, type MemoryKV } from "../../../../../../tests/helpers/memory-kv";
import { blobSha } from "../../kv-backend";
import { clearSearchIndexCache, createLexicalEngine, type LexicalEngine } from "../lexical";
import type { NoteSource } from "../sources";
import type { KVStore } from "@/core/kv-store";

const NOTES = 5000;
const SECTIONS = 4;
const WORDS = 90;
const VOCAB = 20_000;
const RTT_MS = 5;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const rand = rng(42);
const syllables = [
  "ka",
  "lo",
  "mi",
  "ra",
  "te",
  "su",
  "vo",
  "ne",
  "pi",
  "da",
  "go",
  "ri",
  "ba",
  "ze",
  "fu",
  "ly",
];
const vocab: string[] = Array.from({ length: VOCAB }, (_, i) => {
  let w = "";
  let n = i + 1;
  while (n > 0) {
    w += syllables[n % syllables.length];
    n = Math.floor(n / syllables.length);
  }
  return `${w}x`;
});
/** Zipf-ish: index ~ VOCAB^u. */
const word = () => vocab[Math.min(VOCAB - 1, Math.floor(Math.pow(VOCAB, rand())) - 1)]!;

function note(i: number): string {
  const parts = [`# Note ${i}`];
  for (let s = 0; s < SECTIONS; s++) {
    parts.push(`## Section ${s}`);
    const words = Array.from({ length: WORDS }, word);
    if (i === 4000 && s === 2) words.push("quetzalcoatl", "observatory", "grant");
    parts.push(words.join(" ") + ".");
  }
  return parts.join("\n\n");
}

function slowKv(inner: MemoryKV["kv"], calls: { n: number }): KVStore {
  const wait = () => new Promise((r) => setTimeout(r, RTT_MS));
  return {
    ...(inner as unknown as KVStore),
    kind: "upstash",
    get: async (k) => {
      calls.n++;
      await wait();
      return inner.get(k);
    },
    mget: async (keys) => {
      calls.n++;
      await wait();
      return inner.mget(keys);
    },
  };
}

function p95(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]!;
}

describe("MSR-01 — performance on 5 000 notes / 20 000 passages", () => {
  let mem: MemoryKV;
  let built: LexicalEngine;
  let buildMs = 0;

  beforeAll(async () => {
    mem = makeMemoryKV();
    const files = new Map<string, string>();
    for (let i = 0; i < NOTES; i++) files.set(`Vault/${String(i).padStart(4, "0")}.md`, note(i));
    const source: NoteSource = {
      kind: "kv",
      batchSize: 500,
      async list() {
        return [...files].map(([path, c]) => ({ path, sha: blobSha(c) }));
      },
      async read(entries) {
        return {
          docs: entries.map((e) => ({ path: e.path, sha: e.sha, content: files.get(e.path)! })),
          failed: [],
          skipped: [],
        };
      },
    };
    built = createLexicalEngine({ kv: () => mem.kv as unknown as KVStore, source: () => source });
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      if ((await built.reindex(undefined, { budgetMs: 120_000 })).finished) break;
    }
    buildMs = performance.now() - t0;
  }, 300_000);

  it("indexes every note and passage; every value fits the 1 MB KV limit", async () => {
    const st = await built.status();
    expect(st).toMatchObject({ ready: true, notes: NOTES, passages: NOTES * SECTIONS });
    let largest = 0;
    let total = 0;
    const byKind: Record<string, { keys: number; bytes: number }> = {};
    for (const [k, v] of mem.map) {
      largest = Math.max(largest, v.length);
      total += v.length;
      const kind = /:t:\d+$/.test(k)
        ? "shards"
        : /:n:\d+$/.test(k)
          ? "rows"
          : k.startsWith("vsearch:d:")
            ? "passages"
            : "other";
      byKind[kind] ??= { keys: 0, bytes: 0 };
      byKind[kind]!.keys++;
      byKind[kind]!.bytes += v.length;
    }
    console.info(
      `[perf] ${Object.entries(byKind)
        .map(([k, x]) => `${k}: ${x.keys} keys ${(x.bytes / 1e6).toFixed(2)} MB`)
        .join("; ")}`
    );
    expect(largest).toBeLessThan(1_000_000);
    console.info(
      `[perf] build ${Math.round(buildMs)} ms; ${mem.map.size} keys, ${(total / 1e6).toFixed(1)} MB, largest value ${(largest / 1024).toFixed(0)} KB`
    );
  });

  it("p95 < 300 ms, cold and warm, with 5 ms per KV round trip", async () => {
    const calls = { n: 0 };
    const kv = slowKv(mem.kv, calls);
    const e = createLexicalEngine({
      kv: () => kv,
      source: () => {
        throw new Error("unused");
      },
    });
    const q = rng(7);
    const queries = Array.from({ length: 60 }, () => {
      const n = 2 + Math.floor(q() * 4);
      return Array.from(
        { length: n },
        () => vocab[Math.floor(Math.pow(VOCAB, q())) - 1] ?? vocab[0]!
      ).join(" ");
    });
    const cold: number[] = [];
    for (const query of queries.slice(0, 20)) {
      clearSearchIndexCache();
      const t = performance.now();
      await e.search(query, { k: 10 });
      cold.push(performance.now() - t);
    }
    const warm: number[] = [];
    for (const query of queries) {
      const t = performance.now();
      await e.search(query, { k: 10 });
      warm.push(performance.now() - t);
    }
    console.info(`[perf] cold p95 ${p95(cold).toFixed(0)} ms, warm p95 ${p95(warm).toFixed(0)} ms`);
    expect(p95(cold)).toBeLessThan(300);
    expect(p95(warm)).toBeLessThan(300);
  }, 120_000);

  it("note n° 4 000 is found by its content", async () => {
    const r = await built.search("quetzalcoatl observatory", { k: 5 });
    expect(r.hits[0]!.path).toBe("Vault/4000.md");
    expect(r.hits[0]!.passage?.heading).toBe("Section 2");
    expect(r.total).toBe(1);
  });
});
