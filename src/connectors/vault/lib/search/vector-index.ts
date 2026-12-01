/**
 * MSR-03: where the vectors of the passages live, behind one small
 * interface. Four implementations:
 *
 *   - `redisSearchIndex` (`redis-search.ts`) — the default ("Built in"):
 *     a Redis Search index with a `HYBRID` field on the instance's own
 *     Upstash Redis; Upstash computes the embeddings. No credentials.
 *   - `upstashHostedIndex` — advanced: Upstash Vector with a hosted
 *     embedding model (`openai/text-embedding-3-small`). Doggybrain sends the
 *     passage text and the query; Upstash computes and stores the vectors.
 *   - `upstashComputedIndex` — Upstash Vector without a hosted model
 *     (dimension 1024, cosine); an `Embedder` (Workers AI bge-m3) computes
 *     the vectors first.
 *   - `memoryVectorIndex` — exact cosine search in memory: the bake-off
 *     (MSR-08) and the tests.
 *
 * Every implementation reports scores on the same scale as Upstash for a
 * dense index: (1 + cosine) / 2, between 0 and 1, higher is closer.
 */
import type { Embedder } from "./embedders";
import type {
  UpstashVectorClient,
  VectorIndexInfo,
  VectorMatch,
  VectorMetadata,
} from "./upstash-vector";

export interface VectorItem {
  id: string;
  /** Text to embed (title, heading and passage). */
  text: string;
  metadata: VectorMetadata;
}

export type VectorProviderId = "redis" | "upstash" | "workers-ai";

/**
 * The index cannot take more passages (a plan limit, e.g. the documents of
 * the Upstash free plan). The engine stops indexing and reports "full"
 * instead of failing.
 */
export class VectorIndexFullError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VectorIndexFullError";
  }
}

export interface VectorIndex {
  /** Identity of the index and model (a change starts a fresh index). */
  readonly id: string;
  readonly provider: VectorProviderId;
  /** Human-readable model name. */
  readonly model: string;
  /** Items per upsert request. */
  readonly batchSize: number;
  upsert(ns: string, items: readonly VectorItem[]): Promise<void>;
  query(ns: string, text: string, topK: number, filter?: string): Promise<VectorMatch[]>;
  deleteIds(ns: string, ids: readonly string[]): Promise<void>;
  deleteNamespace(ns: string): Promise<void>;
  info(): Promise<VectorIndexInfo>;
  /**
   * Passages the index can hold in all (every tenant), when the provider
   * has a hard cap; `info().vectorCount` is what it holds now.
   */
  readonly capacity?: number | undefined;
  /**
   * Wait (bounded) until the passages just written are searchable, when the
   * provider indexes in the background. Never throws.
   */
  settle?(): Promise<void>;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function upstashHostedIndex(client: UpstashVectorClient, url: string): VectorIndex {
  return {
    id: `upstash:${hostOf(url)}:hosted`,
    provider: "upstash",
    model: "openai/text-embedding-3-small (hosted by Upstash)",
    batchSize: 64,
    upsert: (ns, items) =>
      client.upsertData(
        ns,
        items.map((i) => ({ id: i.id, data: i.text, metadata: i.metadata }))
      ),
    query: (ns, text, topK, filter) => client.queryData(ns, { data: text, topK, filter }),
    async deleteIds(ns, ids) {
      await client.deleteIds(ns, ids);
    },
    deleteNamespace: (ns) => client.deleteNamespace(ns),
    info: () => client.info(),
  };
}

export function upstashComputedIndex(
  client: UpstashVectorClient,
  url: string,
  embedder: Embedder
): VectorIndex {
  return {
    id: `upstash:${hostOf(url)}:${embedder.id}`,
    provider: "workers-ai",
    model: embedder.id,
    batchSize: Math.min(64, embedder.batchSize),
    async upsert(ns, items) {
      if (!items.length) return;
      const vectors = await embedder.embed(
        items.map((i) => i.text),
        "passage"
      );
      await client.upsertVectors(
        ns,
        items.map((it, k) => ({ id: it.id, vector: vectors[k]!, metadata: it.metadata }))
      );
    },
    async query(ns, text, topK, filter) {
      const [vector] = await embedder.embed([text], "query");
      return client.queryVector(ns, { vector: vector!, topK, filter });
    },
    async deleteIds(ns, ids) {
      await client.deleteIds(ns, ids);
    },
    deleteNamespace: (ns) => client.deleteNamespace(ns),
    info: () => client.info(),
  };
}

function normalize(v: readonly number[]): number[] {
  let n = 0;
  for (const x of v) n += x * x;
  const d = Math.sqrt(n) || 1;
  return v.map((x) => x / d);
}

/** Exact search in memory (no filter support: the engine re-checks every hit anyway). */
export function memoryVectorIndex(embedder: Embedder): VectorIndex {
  const spaces = new Map<string, Map<string, { v: number[]; m: VectorMetadata }>>();
  const space = (ns: string) => {
    let s = spaces.get(ns);
    if (!s) spaces.set(ns, (s = new Map()));
    return s;
  };
  return {
    id: `memory:${embedder.id}`,
    provider: "workers-ai",
    model: embedder.id,
    batchSize: embedder.batchSize,
    async upsert(ns, items) {
      if (!items.length) return;
      const vectors = await embedder.embed(
        items.map((i) => i.text),
        "passage"
      );
      items.forEach((it, k) => space(ns).set(it.id, { v: normalize(vectors[k]!), m: it.metadata }));
    },
    async query(ns, text, topK) {
      const [raw] = await embedder.embed([text], "query");
      const q = normalize(raw!);
      const out: VectorMatch[] = [];
      for (const [id, { v, m }] of space(ns)) {
        let dot = 0;
        for (let i = 0; i < q.length; i++) dot += q[i]! * (v[i] ?? 0);
        out.push({ id, score: (1 + dot) / 2, metadata: m });
      }
      return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, topK);
    },
    async deleteIds(ns, ids) {
      for (const id of ids) space(ns).delete(id);
    },
    async deleteNamespace(ns) {
      spaces.delete(ns);
    },
    async info() {
      return {
        dimension: embedder.dims,
        similarity: "COSINE",
        embeddingModel: null,
        vectorCount: [...spaces.values()].reduce((n, s) => n + s.size, 0),
        pendingVectorCount: 0,
        namespaces: Object.fromEntries([...spaces].map(([k, s]) => [k, s.size])),
      };
    },
  };
}
