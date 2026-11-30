/**
 * MSR-03: a minimal client for the Upstash Vector REST API (plain `fetch`,
 * no SDK — the five endpoints below are all Doggybrain uses, and the
 * official `@upstash/vector` package would add a dependency for them).
 *
 *   GET    /info                  dimension, similarity, hosted embedding model
 *   POST   /upsert-data/<ns>      raw text: the index embeds it (hosted model)
 *   POST   /upsert/<ns>           vectors computed elsewhere (Workers AI)
 *   POST   /query-data/<ns>       nearest passages of a text (hosted model)
 *   POST   /query/<ns>            nearest passages of a vector
 *   DELETE /delete/<ns>           by ids
 *   DELETE /delete-namespace/<ns> drop everything of one tenant
 *
 * Docs: https://upstash.com/docs/vector/api/endpoints (checked 30/11/2026).
 * For a dense index the query score is normalised to 0–1 (1 = closest),
 * whatever the similarity function.
 *
 * Retries: a 429, a 5xx or a network error is retried twice (0.3 s, 1.2 s);
 * each request times out after 10 s. Errors never carry the token.
 */

export interface VectorMetadata {
  /** Vault-relative path of the note. */
  path: string;
  /** Passage index in the note (`chunk.ts`). */
  i: number;
  /** Git blob SHA of the note version (12 first characters). */
  sha: string;
  heading?: string;
  /** Provenance when not the user's own note. */
  prov?: "assistant" | "external";
  /** Written by an unattended agent. */
  agent?: 1;
}

export interface VectorMatch {
  id: string;
  score: number;
  metadata?: VectorMetadata | undefined;
}

export interface VectorIndexInfo {
  dimension: number | null;
  similarity: string | null;
  /** The hosted embedding model, or null when the index stores vectors computed elsewhere. */
  embeddingModel: string | null;
  vectorCount: number;
  pendingVectorCount: number;
  /** Vectors in each namespace. */
  namespaces: Record<string, number>;
}

export class UpstashVectorError extends Error {
  constructor(
    message: string,
    readonly status: number | null
  ) {
    super(message);
    this.name = "UpstashVectorError";
  }
}

export interface UpstashVectorConfig {
  url: string;
  token: string;
  fetch?: typeof fetch | undefined;
  /** Waits between retries (tests pass a no-op). */
  sleep?: ((ms: number) => Promise<void>) | undefined;
  timeoutMs?: number | undefined;
}

const RETRY_DELAYS = [300, 1200];
const NO_MODEL = new Set(["", "NONE", "CUSTOM", "NULL"]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function nsPath(ns: string): string {
  return ns ? `/${encodeURIComponent(ns)}` : "";
}

export interface UpstashVectorClient {
  info(): Promise<VectorIndexInfo>;
  upsertData(
    ns: string,
    items: ReadonlyArray<{ id: string; data: string; metadata: VectorMetadata }>
  ): Promise<void>;
  upsertVectors(
    ns: string,
    items: ReadonlyArray<{ id: string; vector: number[]; metadata: VectorMetadata }>
  ): Promise<void>;
  queryData(
    ns: string,
    q: { data: string; topK: number; filter?: string | undefined }
  ): Promise<VectorMatch[]>;
  queryVector(
    ns: string,
    q: { vector: number[]; topK: number; filter?: string | undefined }
  ): Promise<VectorMatch[]>;
  deleteIds(ns: string, ids: readonly string[]): Promise<number>;
  deleteNamespace(ns: string): Promise<void>;
}

export function createUpstashVectorClient(cfg: UpstashVectorConfig): UpstashVectorClient {
  const base = cfg.url.trim().replace(/\/+$/, "");
  const doFetch = cfg.fetch ?? fetch;
  const sleep = cfg.sleep ?? defaultSleep;
  const timeoutMs = cfg.timeoutMs ?? 10_000;
  if (!/^https:\/\//i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(base)) {
    throw new UpstashVectorError("The Upstash Vector URL must start with https://", null);
  }

  /** A search waits for one retry at most, on a shorter timeout. */
  const QUICK = { retries: 1, timeoutMs: Math.min(timeoutMs, 4000) };

  async function call<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
    o: { retries: number; timeoutMs: number } = { retries: RETRY_DELAYS.length, timeoutMs }
  ) {
    let lastErr: UpstashVectorError | null = null;
    for (let attempt = 0; attempt <= o.retries; attempt++) {
      if (attempt > 0) await sleep(RETRY_DELAYS[attempt - 1]!);
      let res: Response;
      try {
        res = await doFetch(`${base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${cfg.token}`,
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(o.timeoutMs),
        });
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        lastErr = new UpstashVectorError(
          name === "TimeoutError"
            ? "Upstash Vector did not answer in time"
            : "Upstash Vector could not be reached",
          null
        );
        continue;
      }
      const json = (await res.json().catch(() => null)) as {
        result?: T;
        error?: string;
      } | null;
      if (res.ok && json && "result" in json) return json.result as T;
      const msg = typeof json?.error === "string" ? json.error.slice(0, 300) : res.statusText;
      lastErr = new UpstashVectorError(`Upstash Vector: ${msg || "request failed"}`, res.status);
      if (res.status === 429 || res.status >= 500) continue;
      throw lastErr;
    }
    throw lastErr ?? new UpstashVectorError("Upstash Vector request failed", null);
  }

  const asMatches = (r: unknown): VectorMatch[] =>
    Array.isArray(r)
      ? (r as Array<Record<string, unknown>>)
          .filter((m) => typeof m.id === "string" && typeof m.score === "number")
          .map((m) => ({
            id: m.id as string,
            score: m.score as number,
            metadata: (m.metadata as VectorMetadata | undefined) ?? undefined,
          }))
      : [];

  return {
    async info() {
      const r = await call<Record<string, unknown>>("GET", "/info");
      const dense = (r.denseIndex ?? {}) as Record<string, unknown>;
      const model = String(dense.embeddingModel ?? r.embeddingModel ?? "").trim();
      const nss = (r.namespaces ?? {}) as Record<string, { vectorCount?: number }>;
      return {
        dimension:
          typeof dense.dimension === "number"
            ? dense.dimension
            : typeof r.dimension === "number"
              ? r.dimension
              : null,
        similarity: String(dense.similarityFunction ?? r.similarityFunction ?? "") || null,
        embeddingModel: NO_MODEL.has(model.toUpperCase()) ? null : model,
        vectorCount: Number(r.vectorCount ?? 0) || 0,
        pendingVectorCount: Number(r.pendingVectorCount ?? 0) || 0,
        namespaces: Object.fromEntries(
          Object.entries(nss).map(([k, v]) => [k, Number(v?.vectorCount ?? 0) || 0])
        ),
      };
    },
    async upsertData(ns, items) {
      if (items.length) await call("POST", `/upsert-data${nsPath(ns)}`, items);
    },
    async upsertVectors(ns, items) {
      if (items.length) await call("POST", `/upsert${nsPath(ns)}`, items);
    },
    async queryData(ns, q) {
      return asMatches(
        await call(
          "POST",
          `/query-data${nsPath(ns)}`,
          {
            data: q.data,
            topK: q.topK,
            includeMetadata: true,
            ...(q.filter ? { filter: q.filter } : {}),
          },
          QUICK
        )
      );
    },
    async queryVector(ns, q) {
      return asMatches(
        await call(
          "POST",
          `/query${nsPath(ns)}`,
          {
            vector: q.vector,
            topK: q.topK,
            includeMetadata: true,
            ...(q.filter ? { filter: q.filter } : {}),
          },
          QUICK
        )
      );
    },
    async deleteIds(ns, ids) {
      if (!ids.length) return 0;
      const r = await call<{ deleted?: number }>("DELETE", `/delete${nsPath(ns)}`, {
        ids: [...ids],
      });
      return Number(r?.deleted ?? 0) || 0;
    },
    async deleteNamespace(ns) {
      // The default namespace cannot be deleted; Doggybrain never uses it.
      if (!ns) return;
      try {
        await call("DELETE", `/delete-namespace${nsPath(ns)}`);
      } catch (err) {
        // A namespace that does not exist yet is already empty.
        if (
          err instanceof UpstashVectorError &&
          (err.status === 404 || /not (exist|found)/i.test(err.message))
        ) {
          return;
        }
        throw err;
      }
    },
  };
}
