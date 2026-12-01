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
 *     store — `cred:*`, never shown again; exported only in a `.dbrain`
 *     file with "Include secrets", encrypted; the URL is never imported):
 *       UPSTASH_VECTOR_REST_URL, UPSTASH_VECTOR_REST_TOKEN   both providers
 *       WORKERS_AI_ACCOUNT_ID, WORKERS_AI_API_TOKEN         Workers AI only
 *
 * Providers:
 *   - "redis" ("Built in", the default whenever the instance's KV is
 *     Upstash Redis): a Redis Search index with a `HYBRID` field on that
 *     same database (`redis-search.ts`). Upstash computes the embeddings
 *     (OpenAI text-embedding-3); no credentials, no console, no redeploy.
 *     Turning it on creates the index and runs a probe (`probeBuiltin`).
 *   - "upstash" (advanced): an Upstash Vector index created with the hosted
 *     model `openai/text-embedding-3-small`. Upstash embeds the text.
 *   - "workers-ai" (advanced): Cloudflare Workers AI `@cf/baai/bge-m3`
 *     computes the vectors (1024 dims), stored in an Upstash Vector index
 *     created without a hosted model (dimension 1024, cosine).
 */
import { getRawRedis, type KVStore } from "@/core/kv-store";
import { getConfig, getConfigInt } from "@/core/config-facade";
import { getCurrentTenantId } from "@/core/request-context";
import { workersAiEmbedder } from "./embedders";
import {
  REDIS_FREE_MAX_DOCUMENTS,
  redisSearchIndex,
  type ProbeResult,
  type RedisSearchIndex,
} from "./redis-search";
import { createUpstashVectorClient, type VectorIndexInfo } from "./upstash-vector";
import { upstashComputedIndex, upstashHostedIndex, type VectorIndex } from "./vector-index";

export const SEMANTIC_SETTINGS_KEY = "settings:semanticSearch";

export type SemanticProvider = "redis" | "upstash" | "workers-ai";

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
 * The built-in provider's similarity threshold — PROVISIONAL, and the one
 * number to recalibrate on a real database. Since v0.1.34 meaning decides
 * relevance (`hybrid.ts`), so this threshold alone separates "answered"
 * from "Nothing relevant found.".
 *
 * Upstash documents `$ann` scores as "between 0 and 1, a higher score
 * means a closer match" (github.com/upstash/docs,
 * redis/search/retrievers/ann.mdx, checked 01/12/2026) but gives no
 * formula; only Upstash Vector documents its cosine score as
 * (1 + cosine) / 2 (vector/features/similarityfunctions.mdx). With the same
 * OpenAI model, 0.7 on that scale is cosine 0.4, the usual edge between
 * related and unrelated text for text-embedding-3. To recalibrate: Memory →
 * Search → Measure with a few questions whose answer is NOT in the notes;
 * it suggests the value just above the best of them (`suggestMinSimilarity`)
 * and "Use it" stores it for this instance (`settings.minSimilarity`), or
 * `KEBAB_VECTOR_MIN_SCORE` overrides it everywhere. Change this constant
 * only from measures on several real vaults.
 */
/*
 * First real-vault measure (01/12/2026, ~470 notes, 30 questions, FR/EN):
 * the 5 questions without an answer peaked at 0.642–0.711; 23 of the 25
 * answerable ones scored 0.716–0.855 (two cross-language ones 0.661 and
 * 0.69, then shown as weak leads). 0.715 sits in that gap.
 */
export const REDIS_MIN_SIMILARITY = 0.715;

/**
 * MSR-04: the similarity (0–1, Upstash's dense score) above which the best
 * vector hit counts as relevant, per provider. Provisional values from the
 * usual similarity ranges of each model (unrelated text vs an answer);
 * `npm run eval:bakeoff` prints the value calibrated on your own questions,
 * and the Search screen's evaluation stores it (`minSimilarity`).
 */
export const DEFAULT_MIN_SIMILARITY: Record<SemanticProvider, number> = {
  redis: REDIS_MIN_SIMILARITY,
  upstash: 0.7,
  "workers-ai": 0.75,
};

function providerOf(v: unknown, fallback: SemanticProvider): SemanticProvider {
  return v === "redis" || v === "upstash" || v === "workers-ai" ? v : fallback;
}

/**
 * The provider offered first: built in when the instance's KV is Upstash
 * Redis, else Upstash Vector (advanced, needs its own database).
 */
export function defaultProvider(): SemanticProvider {
  return builtinAvailable() ? "redis" : "upstash";
}

/** Whether this instance has its own Upstash Redis (built-in search by meaning can be tried). */
export function builtinAvailable(): boolean {
  return getRawRedis() !== null;
}

export function readSemanticSettingsRaw(
  raw: string | null | undefined,
  fallbackProvider: SemanticProvider = "redis"
): SemanticSettings {
  const fallback: SemanticSettings = {
    enabled: false,
    provider: fallbackProvider,
    acceptedAt: null,
  };
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw) as Partial<SemanticSettings>;
    const minSimilarity =
      typeof v.minSimilarity === "number" && v.minSimilarity > 0 && v.minSimilarity < 1
        ? v.minSimilarity
        : null;
    return {
      enabled: v.enabled === true,
      // Settings saved before the built-in provider always name theirs; one
      // without a provider predates it, so it meant Upstash Vector.
      provider: providerOf(v.provider, "upstash"),
      acceptedAt: typeof v.acceptedAt === "string" ? v.acceptedAt : null,
      minSimilarity,
    };
  } catch {
    return fallback;
  }
}

export async function readSemanticSettings(kv: KVStore): Promise<SemanticSettings> {
  return readSemanticSettingsRaw(await kv.get(SEMANTIC_SETTINGS_KEY), defaultProvider());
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

/** Passages the built-in index may hold (Upstash free plan: reportedly 10 000 documents). */
export function builtinMaxDocuments(): number {
  return Math.max(100, getConfigInt("KEBAB_SEMANTIC_MAX_DOCUMENTS", REDIS_FREE_MAX_DOCUMENTS));
}

/** The built-in index on this instance's own Upstash Redis (throws SemanticConfigError). */
export function buildBuiltinIndex(): RedisSearchIndex {
  const redis = getRawRedis();
  if (!redis) {
    throw new SemanticConfigError(
      "Built-in search by meaning needs the Upstash Redis database that stores this instance's data, and this instance keeps its data in a local file."
    );
  }
  return redisSearchIndex(redis, { capacity: builtinMaxDocuments() });
}

/** The vector index of a provider, from the credentials (throws SemanticConfigError). */
export function buildVectorIndex(provider: SemanticProvider): VectorIndex {
  if (provider === "redis") return buildBuiltinIndex();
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

/** Last result of the built-in probe (tenant KV, derived data). */
export const BUILTIN_PROBE_KEY = "vsearch:sem:probe";

export async function readBuiltinProbe(kv: KVStore): Promise<ProbeResult | null> {
  try {
    const v = JSON.parse((await kv.get(BUILTIN_PROBE_KEY)) ?? "null") as ProbeResult | null;
    return v && typeof v.ok === "boolean" ? v : null;
  } catch {
    return null;
  }
}

/**
 * MSR-03 (built in): can this database search by meaning? Creates the
 * index, writes a test sentence, finds it by meaning, deletes it; the
 * result (with a plain-English reason) is kept for Memory → Search.
 * Never throws.
 */
export async function probeBuiltin(
  kv: KVStore,
  opts: { timeoutMs?: number | undefined } = {}
): Promise<ProbeResult> {
  let result: ProbeResult;
  try {
    result = await buildBuiltinIndex().probe(opts);
  } catch (err) {
    result = {
      ok: false,
      reason: "no-redis",
      message:
        err instanceof SemanticConfigError
          ? `${err.message} Use one of the advanced options below.`
          : "Built-in search by meaning is not available on this instance.",
      at: new Date().toISOString(),
    };
  }
  await kv.set(BUILTIN_PROBE_KEY, JSON.stringify(result)).catch(() => undefined);
  return result;
}

export interface IndexCheck {
  ok: boolean;
  /** Plain-language reason when not ok. */
  problem: string | null;
  info: VectorIndexInfo | null;
}

/**
 * Whether the index can serve the provider: a hosted model for "upstash";
 * no hosted model, dimension 1024 for "workers-ai"; for "redis", that the
 * search index exists (it is created when search by meaning is turned on).
 * Never throws.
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
  if (provider === "redis") {
    return info.embeddingModel
      ? { ok: true, problem: null, info }
      : {
          ok: false,
          problem:
            "The built-in search index is missing from your Upstash Redis database. Turn search by meaning off and on again to recreate it.",
          info,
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
