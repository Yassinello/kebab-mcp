/**
 * MSR-00 — the vault_search evaluation on a public bilingual sample
 * (`search/vault/`: 49 fictional notes, FR and EN, long meeting notes and
 * LinkedIn-style posts; `search/questions.json`: 75 questions — same
 * language, paraphrase, cross-language, and negatives whose answer is not in
 * the vault).
 *
 * Three engines answer the same questions, each over the whole sample:
 *   - `legacy-github`: the GitHub vault as it was — GitHub code search (which
 *     does not answer for the owner's repository, as in the fake), then the
 *     tree grep that reads the content of the first 20 files only;
 *   - `legacy-kv`: the KV vault's search (every note scanned, terms counted);
 *   - `index`: the lexical index (MSR-01, BM25 over passages).
 *
 * Metrics (positives): R@1, R@5, R@10 — the expected note within the first
 * 1 / 5 / 10 results — and MRR. Negatives: the share of negative questions
 * that still return results (no threshold yet: MSR-04 adds one).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadVaultDir } from "./eval";
import { FakeGitHub } from "../../helpers/fake-github";
import { makeMemoryKV } from "../../helpers/memory-kv";
import type { KVStore } from "@/core/kv-store";
import { blobSha, createKvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import { vaultSearch } from "@/connectors/vault/lib/github";
import { createLexicalEngine, type LexicalEngine } from "@/connectors/vault/lib/search/lexical";
import type { NoteSource } from "@/connectors/vault/lib/search/sources";
import { answerMode, answerPaths, hybridSearch } from "@/connectors/vault/lib/search/hybrid";
import { createVectorEngine, type VectorEngine } from "@/connectors/vault/lib/search/vector";
import { memoryVectorIndex, type VectorIndex } from "@/connectors/vault/lib/search/vector-index";
import type { EvalAnswer } from "@/connectors/vault/lib/search/evaluate";
import { bilingualEmbedder, fakeEmbedder } from "../../helpers/fake-embedder";

export const SEARCH_SAMPLE_DIR = join(__dirname, "search", "vault");
export const SEARCH_QUESTIONS = join(__dirname, "search", "questions.json");

export type QuestionKind = "same" | "paraphrase" | "cross" | "negative";

export interface SearchQuestion {
  question: string;
  /** The note (or any of the notes) that answers it; null = not in the vault. */
  expected: string | string[] | null;
  lang: "fr" | "en";
  kind: QuestionKind;
  /** Groups the figures (`evaluate.ts` `categoryOf`); default: kind + lang. */
  category?: string | undefined;
}

export type Searcher = (query: string) => Promise<string[]>;

export interface Metrics {
  n: number;
  r1: number;
  r5: number;
  r10: number;
  mrr: number;
}

export interface SearchReport {
  engine: string;
  overall: Metrics;
  byKind: Record<string, Metrics>;
  /** Negative questions that returned at least one result. */
  negativesAnswered: number;
  negatives: number;
  misses: string[];
}

export function loadSearchQuestions(file = SEARCH_QUESTIONS): SearchQuestion[] {
  return JSON.parse(readFileSync(file, "utf8")) as SearchQuestion[];
}

function metrics(ranks: Array<number | null>): Metrics {
  const n = ranks.length;
  const at = (k: number) => ranks.filter((r) => r !== null && r <= k).length / Math.max(1, n);
  const mrr = ranks.reduce<number>((s, r) => s + (r === null ? 0 : 1 / r), 0) / Math.max(1, n);
  return { n, r1: at(1), r5: at(5), r10: at(10), mrr };
}

export async function evaluateSearch(
  engine: string,
  questions: readonly SearchQuestion[],
  search: Searcher
): Promise<SearchReport> {
  const rows: Array<{ q: SearchQuestion; rank: number | null; got: string[] }> = [];
  for (const q of questions) {
    const got = (await search(q.question)).slice(0, 10);
    const ok = q.expected === null ? [] : Array.isArray(q.expected) ? q.expected : [q.expected];
    const idx = got.findIndex((p) => ok.includes(p));
    rows.push({ q, rank: idx === -1 ? null : idx + 1, got });
  }
  const positives = rows.filter((r) => r.q.expected !== null);
  const negatives = rows.filter((r) => r.q.expected === null);
  const byKind: Record<string, Metrics> = {};
  for (const kind of ["same", "paraphrase", "cross"]) {
    byKind[kind] = metrics(positives.filter((r) => r.q.kind === kind).map((r) => r.rank));
  }
  // "Same language" in the spec's sense: same-language and paraphrase questions.
  byKind["same+paraphrase"] = metrics(
    positives.filter((r) => r.q.kind !== "cross").map((r) => r.rank)
  );
  return {
    engine,
    overall: metrics(positives.map((r) => r.rank)),
    byKind,
    negativesAnswered: negatives.filter((r) => r.got.length > 0).length,
    negatives: negatives.length,
    misses: positives
      .filter((r) => r.rank === null || r.rank > 5)
      .map(
        (r) =>
          `${r.q.question} → ${String(r.q.expected)} (got ${r.got.slice(0, 3).join(", ") || "nothing"})`
      ),
  };
}

// ── The three engines over the sample ──────────────────────────────────

export type AnswerSearcher = (query: string) => Promise<EvalAnswer>;

/**
 * MSR-04: the threshold for the CI fake embedder (bag of stems — no
 * meaning) and the toy bilingual one. Calibrated on this sample the way
 * Measure calibrates a real provider (`suggestMinSimilarity`: just above
 * the best negative, 0.661) since meaning decides relevance (v0.1.34).
 */
export const FAKE_MIN_SIMILARITY = 0.665;

export interface SampleEngines {
  legacyGithub: Searcher;
  legacyKv: Searcher;
  index: Searcher;
  /** The index with the "nothing relevant" threshold (MSR-04): relevant results or weak leads. */
  keywords: AnswerSearcher;
  /** Keywords + a vector engine (fake embedder, in memory), fused, with the threshold. */
  fakeHybrid: AnswerSearcher;
  /**
   * Keywords + a vector engine whose toy embedder knows a small FR/EN
   * lexicon (`bilingualEmbedder`): the fusion on cross-language questions.
   */
  toyHybrid: AnswerSearcher;
  /** The engines themselves (tuning scripts, tests). */
  lexicalEngine: LexicalEngine;
  fakeVector: VectorEngine;
  toyVector: VectorEngine;
  /** Restore what the GitHub engine changed (global fetch, env). */
  restore(): void;
}

export async function sampleEngines(dir = SEARCH_SAMPLE_DIR): Promise<SampleEngines> {
  const notes = loadVaultDir(dir);

  // Legacy GitHub: a fake repository; code search answers nothing.
  const gh = new FakeGitHub();
  gh.addRepo("eval/vault");
  gh.edit("eval/vault", Object.fromEntries(notes.map((n) => [n.path, n.content])), "sample");
  const savedFetch = globalThis.fetch;
  const savedEnv = { pat: process.env.GITHUB_PAT, repo: process.env.GITHUB_REPO };
  globalThis.fetch = gh.fetch as typeof fetch;
  process.env.GITHUB_PAT = "eval-pat";
  process.env.GITHUB_REPO = "eval/vault";

  // Legacy KV.
  const kvMem = makeMemoryKV();
  const kvBackend = createKvVaultBackend(() => kvMem.kv as unknown as KVStore);
  await kvBackend.importNotes(notes, "sample");

  // The index.
  const idxMem = makeMemoryKV();
  const source: NoteSource = {
    kind: "kv",
    batchSize: 200,
    async list() {
      return notes.map((n) => ({ path: n.path, sha: blobSha(n.content) }));
    },
    async read(entries) {
      const byPath = new Map(notes.map((n) => [n.path, n.content]));
      return {
        docs: entries.map((e) => ({ path: e.path, sha: e.sha, content: byPath.get(e.path)! })),
        failed: [],
        skipped: [],
      };
    },
  };
  const engine = createLexicalEngine({
    kv: () => idxMem.kv as unknown as KVStore,
    source: () => source,
  });
  for (let i = 0; i < 20; i++)
    if ((await engine.reindex(undefined, { budgetMs: 60_000 })).finished) break;

  const vectorIndex: VectorIndex = memoryVectorIndex(fakeEmbedder());
  const vector = createVectorEngine({
    kv: () => idxMem.kv as unknown as KVStore,
    index: vectorIndex,
    namespace: "eval",
    source: () => source,
    dailyBudget: 1_000_000,
    dailyLimit: 1_000_000,
  });
  for (let i = 0; i < 20; i++)
    if ((await vector.reindex(undefined, { budgetMs: 60_000 })).finished) break;
  const toyVector = createVectorEngine({
    kv: () => idxMem.kv as unknown as KVStore,
    index: memoryVectorIndex(bilingualEmbedder()),
    namespace: "eval-toy",
    source: () => source,
    dailyBudget: 1_000_000,
    dailyLimit: 1_000_000,
  });
  for (let i = 0; i < 20; i++)
    if ((await toyVector.reindex(undefined, { budgetMs: 60_000 })).finished) break;

  const answer =
    (withVector: typeof vector | null): AnswerSearcher =>
    async (q) => {
      const r = await hybridSearch(
        {
          lexical: engine,
          vector: withVector,
          minSimilarity: FAKE_MIN_SIMILARITY,
        },
        q,
        { k: 10 }
      );
      return {
        paths: answerPaths(r),
        mode: answerMode(r),
        relevant: r.relevant,
        similarity: r.signals.similarity,
        coverage: r.signals.coverage,
      };
    };

  return {
    legacyGithub: async (q) => (await vaultSearch(q, undefined, 10, 1)).results.map((r) => r.path),
    legacyKv: async (q) => {
      try {
        return (await kvBackend.search(q, { limit: 10, page: 1 })).results.map((r) => r.path);
      } catch {
        return [];
      }
    },
    index: async (q) => (await engine.search(q, { k: 10 })).hits.map((h) => h.path),
    keywords: answer(null),
    fakeHybrid: answer(vector),
    toyHybrid: answer(toyVector),
    lexicalEngine: engine,
    fakeVector: vector,
    toyVector,
    restore() {
      globalThis.fetch = savedFetch;
      if (savedEnv.pat === undefined) delete process.env.GITHUB_PAT;
      else process.env.GITHUB_PAT = savedEnv.pat;
      if (savedEnv.repo === undefined) delete process.env.GITHUB_REPO;
      else process.env.GITHUB_REPO = savedEnv.repo;
    },
  };
}

const pct = (x: number) => `${Math.round(x * 100)} %`;

/** One Markdown table: engines × (scope, R@1, R@5, R@10, MRR), plus negatives. */
export function formatSearchReports(reports: readonly SearchReport[]): string {
  const lines = [
    "| Engine | Scope | n | R@1 | R@5 | R@10 | MRR |",
    "| ------ | ----- | - | --- | --- | ---- | --- |",
  ];
  for (const r of reports) {
    const scopes: Array<[string, Metrics]> = [
      ["all positives", r.overall],
      ["same language", r.byKind["same"]!],
      ["paraphrase", r.byKind["paraphrase"]!],
      ["cross-language", r.byKind["cross"]!],
    ];
    for (const [scope, m] of scopes) {
      lines.push(
        `| ${r.engine} | ${scope} | ${m.n} | ${pct(m.r1)} | ${pct(m.r5)} | ${pct(m.r10)} | ${m.mrr.toFixed(2)} |`
      );
    }
    lines.push(
      `| ${r.engine} | negatives answered anyway | ${r.negatives} | ${r.negativesAnswered}/${r.negatives} | | | |`
    );
  }
  return lines.join("\n");
}
