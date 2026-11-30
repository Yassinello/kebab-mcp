/**
 * MSR-03: embedding providers that compute vectors outside Upstash (the
 * default provider, Upstash-hosted `text-embedding-3-small`, embeds the
 * text itself and needs no embedder).
 *
 * The interface is small on purpose: a local model (e.g. a Railway image
 * running bge-m3) only has to turn texts into vectors of a fixed size.
 *
 * Cloudflare Workers AI (REST):
 *   POST https://api.cloudflare.com/client/v4/accounts/<account>/ai/run/<model>
 *   bge-m3:  { text: string[] }                     → { result: { data: number[][] } }
 *   qwen3:   { documents: string[] } | { queries: string[], instruction } → same
 * Model schemas: cloudflare-docs `src/content/workers-ai-models/*.json`
 * (checked 30/11/2026). Batches: 100 texts (bge-m3), 32 (qwen3).
 * Data policy: no retention, no training (docs/research/2026-11-embeddings-benchmark.md).
 */

export type EmbedKind = "passage" | "query";

export interface Embedder {
  /** Stable id: part of the index identity (changing it re-indexes). */
  readonly id: string;
  readonly dims: number;
  /** Texts embedded per request. */
  readonly batchSize: number;
  embed(texts: readonly string[], kind: EmbedKind): Promise<number[][]>;
}

export class EmbedderError extends Error {
  constructor(
    message: string,
    readonly status: number | null
  ) {
    super(message);
    this.name = "EmbedderError";
  }
}

export const WORKERS_AI_MODELS = {
  "bge-m3": { model: "@cf/baai/bge-m3", dims: 1024, batch: 100 },
  "qwen3-0.6b": { model: "@cf/qwen/qwen3-embedding-0.6b", dims: 1024, batch: 32 },
} as const;

export type WorkersAiModel = keyof typeof WORKERS_AI_MODELS;

/** Qwen3 embeds queries with an instruction (its README recommends English). */
const QWEN_INSTRUCTION = "Given a question, retrieve the passages of personal notes that answer it";

/** Characters sent per passage (passages are ≤ ~400 words; this only guards outliers). */
const MAX_TEXT_CHARS = 8000;

export interface WorkersAiConfig {
  accountId: string;
  token: string;
  model?: WorkersAiModel | undefined;
  fetch?: typeof fetch | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

export function workersAiEmbedder(cfg: WorkersAiConfig): Embedder {
  const key: WorkersAiModel = cfg.model ?? "bge-m3";
  const spec = WORKERS_AI_MODELS[key];
  const doFetch = cfg.fetch ?? fetch;
  const sleep = cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!/^[a-f0-9]{32}$/i.test(cfg.accountId.trim())) {
    throw new EmbedderError("The Cloudflare account ID should be 32 hexadecimal characters", null);
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId.trim()}/ai/run/${spec.model}`;

  async function run(body: unknown, quick: boolean): Promise<number[][]> {
    let last: EmbedderError | null = null;
    // A search query: one retry at most, shorter timeout.
    for (let attempt = 0; attempt < (quick ? 2 : 3); attempt++) {
      if (attempt > 0) await sleep(attempt === 1 ? 300 : 1200);
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(quick ? 5000 : 20_000),
        });
      } catch {
        last = new EmbedderError("Cloudflare Workers AI could not be reached", null);
        continue;
      }
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        result?: { data?: number[][] };
        errors?: Array<{ message?: string }>;
      } | null;
      const data = json?.result?.data;
      if (res.ok && Array.isArray(data)) return data;
      const msg = json?.errors?.[0]?.message?.slice(0, 300) || res.statusText || "request failed";
      last = new EmbedderError(`Cloudflare Workers AI: ${msg}`, res.status);
      if (res.status === 429 || res.status >= 500) continue;
      throw last;
    }
    throw last ?? new EmbedderError("Cloudflare Workers AI request failed", null);
  }

  return {
    id: `workers-ai:${key}`,
    dims: spec.dims,
    batchSize: spec.batch,
    async embed(texts, kind) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += spec.batch) {
        const batch = texts
          .slice(i, i + spec.batch)
          .map((t) => (t.trim() ? t.slice(0, MAX_TEXT_CHARS) : "(empty)"));
        const body =
          key === "bge-m3"
            ? { text: batch, truncate_inputs: true }
            : kind === "query"
              ? { queries: batch, instruction: QWEN_INSTRUCTION }
              : { documents: batch };
        const vectors = await run(body, kind === "query");
        if (vectors.length !== batch.length || vectors.some((v) => v.length !== spec.dims)) {
          throw new EmbedderError(
            `Cloudflare Workers AI returned ${vectors.length} vectors for ${batch.length} texts`,
            null
          );
        }
        out.push(...vectors);
      }
      return out;
    },
  };
}
