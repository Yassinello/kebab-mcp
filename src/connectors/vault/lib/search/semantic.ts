/**
 * MSR-03 / owner decision 2: search by meaning is opt-in. This module holds
 * the switch (an instance setting) and turns it, with the credentials, into
 * a vector index.
 *
 *   - Setting `settings:semanticSearch` (tenant KV): `{ enabled, provider,
 *     acceptedAt, minSimilarity? }`. Written only by the admin, from
 *     Memory → Search, after the notice that says which service receives the
 *     text (`/api/admin/vault/semantic`, browser session).
 *   - Credentials (env, or saved from the dashboard into the credential
 *     store — `cred:*`, never exported, never shown again):
 *       UPSTASH_VECTOR_REST_URL, UPSTASH_VECTOR_REST_TOKEN   both providers
 *       WORKERS_AI_ACCOUNT_ID, WORKERS_AI_API_TOKEN         Workers AI only
 *
 * Providers:
 *   - "upstash" (default): an Upstash Vector index created with the hosted
 *     model `openai/text-embedding-3-small`. Upstash embeds the text.
 *   - "workers-ai": Cloudflare Workers AI `@cf/baai/bge-m3` computes the
 *     vectors (1024 dims), stored in an Upstash Vector index created
 *     without a hosted model (dimension 1024, cosine).
 */
import type { KVStore } from "@/core/kv-store";
import { getConfig, getConfigInt } from "@/core/config-facade";
import { getCurrentTenantId } from "@/core/request-context";
import { workersAiEmbedder } from "./embedders";
import { createUpstashVectorClient, type VectorIndexInfo } from "./upstash-vector";
import { upstashComputedIndex, upstashHostedIndex, type VectorIndex } from "./vector-index";

export const SEMANTIC_SETTINGS_KEY = "settings:semanticSearch";

export type SemanticProvider = "upstash" | "workers-ai";

export interface SemanticSettings {
  enabled: boolean;
  provider: SemanticProvider;
  /** When the admin accepted the notice (ISO). */
  acceptedAt: string | null;
  /** Override of the similarity threshold (MSR-04), from an evaluation. */
  minSimilarity?: number | null | undefined;
}

export const VECTOR_ENV = {
  url: "UPSTASH_VECTOR_REST_URL",
  token: "UPSTASH_VECTOR_REST_TOKEN",
  cfAccount: "WORKERS_AI_ACCOUNT_ID",
  cfToken: "WORKERS_AI_API_TOKEN",
} as const;

/**
 * MSR-04: the similarity (0–1, Upstash's dense score) above which the best
 * vector hit counts as relevant, per provider. Provisional values from the
 * usual similarity ranges of each model (unrelated text vs an answer);
 * `npm run eval:bakeoff` prints the value calibrated on your own questions,
 * and the Search screen's evaluation stores it (`minSimilarity`).
 */
export const DEFAULT_MIN_SIMILARITY: Record<SemanticProvider, number> = {
  upstash: 0.7,
  "workers-ai": 0.75,
};

export function readSemanticSettingsRaw(raw: string | null | undefined): SemanticSettings {
  const fallback: SemanticSettings = { enabled: false, provider: "upstash", acceptedAt: null };
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw) as Partial<SemanticSettings>;
    const minSimilarity =
      typeof v.minSimilarity === "number" && v.minSimilarity > 0 && v.minSimilarity < 1
        ? v.minSimilarity
        : null;
    return {
      enabled: v.enabled === true,
      provider: v.provider === "workers-ai" ? "workers-ai" : "upstash",
      acceptedAt: typeof v.acceptedAt === "string" ? v.acceptedAt : null,
      minSimilarity,
    };
  } catch {
    return fallback;
  }
}

export async function readSemanticSettings(kv: KVStore): Promise<SemanticSettings> {
  return readSemanticSettingsRaw(await kv.get(SEMANTIC_SETTINGS_KEY));
}

export async function writeSemanticSettings(kv: KVStore, s: SemanticSettings): Promise<void> {
  await kv.set(SEMANTIC_SETTINGS_KEY, JSON.stringify(s));
}

export interface SemanticCredentials {
  upstash: boolean;
  workersAi: boolean;
}

export function semanticCredentials(): SemanticCredentials {
  const has = (k: string) => Boolean(getConfig(k)?.trim());
  return {
    upstash: has(VECTOR_ENV.url) && has(VECTOR_ENV.token),
    workersAi: has(VECTOR_ENV.cfAccount) && has(VECTOR_ENV.cfToken),
  };
}

export class SemanticConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SemanticConfigError";
  }
}

/** The vector index of a provider, from the credentials (throws SemanticConfigError). */
export function buildVectorIndex(provider: SemanticProvider): VectorIndex {
  const url = getConfig(VECTOR_ENV.url)?.trim();
  const token = getConfig(VECTOR_ENV.token)?.trim();
  if (!url || !token) {
    throw new SemanticConfigError("The Upstash Vector URL and token are not set.");
  }
  let client;
  try {
    client = createUpstashVectorClient({ url, token });
  } catch (err) {
    throw new SemanticConfigError(
      err instanceof Error ? err.message : "Invalid Upstash Vector URL"
    );
  }
  if (provider === "upstash") return upstashHostedIndex(client, url);
  const accountId = getConfig(VECTOR_ENV.cfAccount)?.trim();
  const cfToken = getConfig(VECTOR_ENV.cfToken)?.trim();
  if (!accountId || !cfToken) {
    throw new SemanticConfigError("The Cloudflare account ID and API token are not set.");
  }
  try {
    return upstashComputedIndex(
      client,
      url,
      workersAiEmbedder({ accountId, token: cfToken, model: "bge-m3" })
    );
  } catch (err) {
    throw new SemanticConfigError(
      err instanceof Error ? err.message : "Invalid Cloudflare settings"
    );
  }
}

/** This tenant's namespace in the vector index. */
export function vectorNamespace(): string {
  return `doggybrain-${getCurrentTenantId() ?? "default"}`;
}

/** Updates a day the progressive indexing may spend (Upstash free tier: 10 000). */
export function vectorDailyBudget(): number {
  return Math.max(100, getConfigInt("KEBAB_VECTOR_DAILY_UPDATES", 9000));
}

export function minSimilarityFor(s: SemanticSettings): number {
  const env = Number(getConfig("KEBAB_VECTOR_MIN_SCORE"));
  if (Number.isFinite(env) && env > 0 && env < 1) return env;
  return s.minSimilarity ?? DEFAULT_MIN_SIMILARITY[s.provider];
}

export interface IndexCheck {
  ok: boolean;
  /** Plain-language reason when not ok. */
  problem: string | null;
  info: VectorIndexInfo | null;
}

/**
 * Whether the index can serve the provider: a hosted model for "upstash";
 * no hosted model, dimension 1024 for "workers-ai". Never throws.
 */
export async function checkVectorIndex(
  provider: SemanticProvider,
  index: VectorIndex
): Promise<IndexCheck> {
  let info: VectorIndexInfo;
  try {
    info = await index.info();
  } catch (err) {
    return {
      ok: false,
      problem: `The vector database could not be reached: ${err instanceof Error ? err.message : "error"}.`,
      info: null,
    };
  }
  if (provider === "upstash" && !info.embeddingModel) {
    return {
      ok: false,
      problem:
        "This Upstash Vector index has no embedding model, so it cannot turn your notes into vectors by itself. Create a new index and choose the embedding model “openai/text-embedding-3-small”, or pick Cloudflare Workers AI below.",
      info,
    };
  }
  if (provider === "workers-ai") {
    if (info.embeddingModel) {
      return {
        ok: false,
        problem:
          "This index computes its own vectors (it has an embedding model). For Cloudflare Workers AI, create an index with no embedding model, dimension 1024, metric cosine.",
        info,
      };
    }
    if (info.dimension !== null && info.dimension !== 1024) {
      return {
        ok: false,
        problem: `This index stores vectors of ${info.dimension} numbers; bge-m3 makes 1024. Create an index with dimension 1024, metric cosine.`,
        info,
      };
    }
  }
  return { ok: true, problem: null, info };
}
