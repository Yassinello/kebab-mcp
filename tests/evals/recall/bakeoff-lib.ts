/**
 * MSR-08 — the bake-off engines (shared by `bakeoff.ts`, the CLI, and
 * `search-semantic-eval.test.ts`, which runs only with provider keys).
 */
import type { KVStore } from "@/core/kv-store";
import { blobSha } from "@/connectors/vault/lib/kv-backend";
import { createLexicalEngine } from "@/connectors/vault/lib/search/lexical";
import type { NoteSource } from "@/connectors/vault/lib/search/sources";
import { answerMode, answerPaths, hybridSearch } from "@/connectors/vault/lib/search/hybrid";
import { createVectorEngine, type VectorEngine } from "@/connectors/vault/lib/search/vector";
import {
  memoryVectorIndex,
  upstashHostedIndex,
  type VectorIndex,
} from "@/connectors/vault/lib/search/vector-index";
import { createUpstashVectorClient } from "@/connectors/vault/lib/search/upstash-vector";
import { workersAiEmbedder } from "@/connectors/vault/lib/search/embedders";
import { DEFAULT_MIN_SIMILARITY } from "@/connectors/vault/lib/search/semantic";
import {
  evaluateEngine,
  type EvalQuestion,
  type EvalReport,
} from "@/connectors/vault/lib/search/evaluate";
import { makeMemoryKV } from "../../helpers/memory-kv";
import { fakeEmbedder } from "../../helpers/fake-embedder";

const env = (k: string) => process.env[k]?.trim() || undefined;

export interface BakeoffOptions {
  /** One threshold for every vector engine instead of each provider's default. */
  minSim?: number | undefined;
  qwen?: boolean | undefined;
  fake?: boolean | undefined;
  log?: ((line: string) => void) | undefined;
}

interface Candidate {
  name: string;
  index: VectorIndex;
  minSimilarity: number;
}

export function candidates(o: BakeoffOptions): Candidate[] {
  const minSim = o.minSim;
  const out: Candidate[] = [];
  const url = env("UPSTASH_VECTOR_REST_URL");
  const token = env("UPSTASH_VECTOR_REST_TOKEN");
  if (url && token) {
    out.push({
      name: "upstash-3-small",
      index: upstashHostedIndex(createUpstashVectorClient({ url, token }), url),
      minSimilarity: minSim ?? DEFAULT_MIN_SIMILARITY.upstash,
    });
  }
  const account = env("WORKERS_AI_ACCOUNT_ID");
  const cfToken = env("WORKERS_AI_API_TOKEN");
  if (account && cfToken) {
    out.push({
      name: "bge-m3",
      index: memoryVectorIndex(
        workersAiEmbedder({ accountId: account, token: cfToken, model: "bge-m3" })
      ),
      minSimilarity: minSim ?? DEFAULT_MIN_SIMILARITY["workers-ai"],
    });
    if (o.qwen) {
      out.push({
        name: "qwen3-0.6b",
        index: memoryVectorIndex(
          workersAiEmbedder({ accountId: account, token: cfToken, model: "qwen3-0.6b" })
        ),
        minSimilarity: minSim ?? DEFAULT_MIN_SIMILARITY["workers-ai"],
      });
    }
  }
  if (o.fake) {
    out.push({
      name: "fake",
      index: memoryVectorIndex(fakeEmbedder()),
      minSimilarity: minSim ?? 0.65,
    });
  }
  return out;
}

/** Index `notes` with every engine available, then score each on `questions`. */
export async function runBakeoff(
  notes: ReadonlyArray<{ path: string; content: string }>,
  questions: readonly EvalQuestion[],
  o: BakeoffOptions = {}
): Promise<EvalReport[]> {
  const log = o.log ?? (() => undefined);
  const mem = makeMemoryKV();
  const kv = () => mem.kv as unknown as KVStore;
  const byPath = new Map(notes.map((n) => [n.path, n.content]));
  const source: NoteSource = {
    kind: "kv",
    batchSize: 500,
    async list() {
      return notes.map((n) => ({ path: n.path, sha: blobSha(n.content) }));
    },
    async read(entries) {
      return {
        docs: entries.map((e) => ({ path: e.path, sha: e.sha, content: byPath.get(e.path) ?? "" })),
        failed: [],
        skipped: [],
      };
    },
  };
  const lexical = createLexicalEngine({ kv, source: () => source });
  for (let i = 0; i < 100; i++)
    if ((await lexical.reindex(undefined, { budgetMs: 120_000 })).finished) break;

  const runs: Array<{ name: string; vector: VectorEngine | null; minSimilarity?: number }> = [
    { name: "keywords", vector: null },
  ];
  for (const c of candidates(o)) {
    const vector = createVectorEngine({
      kv,
      index: c.index,
      namespace: "bakeoff",
      source: () => source,
      dailyBudget: Number(env("KEBAB_VECTOR_DAILY_UPDATES") ?? 9000),
    });
    const t0 = Date.now();
    let p;
    for (let i = 0; i < 1000; i++) {
      p = await vector.reindex(undefined, { budgetMs: 120_000 });
      log(`${c.name}: indexed ${p.done}/${p.total} notes (${p.passages} passages)`);
      if (p.finished || p.pausedUntil) break;
    }
    process.stderr.write("\n");
    if (!p?.finished) {
      log(`${c.name}: indexing stopped (daily budget of updates spent?) — skipped`);
      continue;
    }
    log(`${c.name}: indexed ${p.passages} passages in ${Math.round((Date.now() - t0) / 1000)} s`);
    runs.push({ name: c.name, vector, minSimilarity: c.minSimilarity });
  }

  const reports: EvalReport[] = [];
  for (const r of runs) {
    reports.push(
      await evaluateEngine(r.name, questions, async (q) => {
        const h = await hybridSearch(
          { lexical, vector: r.vector, minSimilarity: r.minSimilarity },
          q,
          { k: 10 }
        );
        if (h.vectorError) log(`${r.name}: ${h.vectorError}`);
        return {
          paths: answerPaths(h),
          mode: answerMode(h),
          relevant: h.relevant,
          similarity: h.signals.similarity,
          coverage: h.signals.coverage,
        };
      })
    );
  }

  return reports;
}
