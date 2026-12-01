/**
 * Built-in search by meaning: the `VectorIndex` contract on the instance's
 * own Upstash Redis, with Upstash Redis Search `HYBRID` fields (October
 * 2026). Upstash computes the embeddings itself (OpenAI
 * text-embedding-3-small or -large), so the owner creates nothing and
 * pastes no key: the KV credentials every install already has are enough.
 *
 * Commands (raw REST, `RawRedis` in `core/kv-store.ts`), checked against
 * github.com/upstash/docs on 30/11/2026:
 *
 *   SEARCH.CREATE vsem-doggybrain ON JSON PREFIX 1 vsem: EXISTSOK
 *     SCHEMA text HYBRID tenant KEYWORD
 *       redis/commands/search/search-create.mdx, redis/search/hybrid-search.mdx
 *   JSON.SET vsem:<tenant>:<passage> $ '{"text":…,"tenant":…,"path":…,…}'
 *       (pipelined) redis/search/hybrid-search.mdx ("Add documents")
 *   SEARCH.QUERY vsem-doggybrain '{"$ann":{"field":"text","query":…,
 *     "filter":{"tenant":…}}}' LIMIT <k>
 *       redis/search/retrievers/ann.mdx, redis/commands/search/search-query.mdx
 *       → [[key, score, [["$", "<json>"]]], …] (null: no such index)
 *   DEL <keys…>                    a deleted key leaves the index
 *       redis/search/document-updates.mdx ("Deletes")
 *   SCAN <cursor> MATCH vsem:<tenant>:* COUNT 500   one tenant's passages
 *   SEARCH.DESCRIBE vsem-doggybrain → [name, …, pendingUpdates, n, …] | null
 *   SEARCH.COUNT vsem-doggybrain '{}'   documents in the index (-1: none)
 *   SEARCH.WAITINDEXING vsem-doggybrain  after an indexing run, not per write
 *   SEARCH.DROP vsem-doggybrain          only to recreate our own index
 *
 * Layout:
 *   - one search index for the whole database (the free plan reportedly
 *     allows one), named `vsem-doggybrain`, over the keys `vsem:*` — apart
 *     from the lexical index's `vsearch:*` keys and from the tenant KV
 *     prefixes (`tenant:<id>:`), since raw commands are not tenant-scoped;
 *   - one JSON document per passage at `vsem:<tenant hash>:<passage hash>`:
 *     `{ text, tenant, id, path, i, sha, heading?, prov?, agent? }`;
 *   - every query filters on `tenant` (KEYWORD, exact match), and every hit
 *     is checked again (key prefix and `tenant` field) before it is used.
 *
 * Scores: `$ann` returns a similarity between 0 and 1, higher is closer
 * (ann.mdx, re-checked 01/12/2026: still no formula, and "no score
 * threshold"). We assume Upstash's usual dense normalisation
 * (1 + cosine) / 2, the documented scale of Upstash Vector with the same
 * OpenAI model, so the provisional threshold is the same
 * (`REDIS_MIN_SIMILARITY` in `semantic.ts`, recalibrated per instance by
 * Measure → "Use it").
 */
import { createHash, randomBytes } from "node:crypto";
import type { RawRedis } from "@/core/kv-store";
import { toMsg } from "@/core/error-utils";
import type { VectorIndexInfo, VectorMatch, VectorMetadata } from "./upstash-vector";
import { VectorIndexFullError, type VectorIndex } from "./vector-index";

export const REDIS_SEARCH_INDEX = "vsem-doggybrain";
export const REDIS_DOC_PREFIX = "vsem:";
/**
 * Documents (passages) the Upstash free plan reportedly allows in a search
 * index. `KEBAB_SEMANTIC_MAX_DOCUMENTS` overrides it on a paid plan.
 */
export const REDIS_FREE_MAX_DOCUMENTS = 10_000;
export const REDIS_MODEL = "OpenAI text-embedding-3 (computed by Upstash Redis Search)";

const SCHEMA = ["text", "HYBRID", "tenant", "KEYWORD"] as const;
const CREATE = [
  "SEARCH.CREATE",
  REDIS_SEARCH_INDEX,
  "ON",
  "JSON",
  "PREFIX",
  1,
  REDIS_DOC_PREFIX,
  "EXISTSOK",
  "SCHEMA",
  ...SCHEMA,
] as const;
const PROBE_TENANT = "__probe__";
/** Characters of a passage sent to Upstash (passages are ≤ ~400 words; guards outliers). */
const MAX_TEXT_CHARS = 8000;
const DEL_BATCH = 500;

function hash(s: string, n: number): string {
  return createHash("sha1").update(s).digest("hex").slice(0, n);
}

/** Key prefix of one tenant's passages (hex: safe inside a SCAN pattern). */
export function tenantKeyPrefix(ns: string): string {
  return `${REDIS_DOC_PREFIX}${hash(ns, 16)}:`;
}

export function passageKey(ns: string, id: string): string {
  return `${tenantKeyPrefix(ns)}${hash(id, 24)}`;
}

interface PassageDoc extends VectorMetadata {
  text: string;
  tenant: string;
  id: string;
}

/** The `$` JSON of a SEARCH.QUERY content (`[["$", "<json>"]]`), or a parsed object. */
function docOf(content: unknown): Partial<PassageDoc> | null {
  try {
    if (Array.isArray(content)) {
      const pair = (content as unknown[]).find(
        (p) => Array.isArray(p) && (p as unknown[])[0] === "$"
      ) as [string, unknown] | undefined;
      if (pair) {
        const v = typeof pair[1] === "string" ? (JSON.parse(pair[1]) as unknown) : pair[1];
        const one = Array.isArray(v) ? (v as unknown[])[0] : v;
        return one && typeof one === "object" ? (one as Partial<PassageDoc>) : null;
      }
      return null;
    }
    if (content && typeof content === "object") return content as Partial<PassageDoc>;
  } catch {
    return null;
  }
  return null;
}

/** SEARCH.DESCRIBE answers alternating names and values (or, over RESP3, a map). */
function describeOf(r: unknown): Record<string, unknown> | null {
  if (r === null || r === undefined) return null;
  if (Array.isArray(r)) {
    const o: Record<string, unknown> = {};
    for (let i = 0; i + 1 < r.length; i += 2) o[String(r[i])] = r[i + 1];
    return o;
  }
  return typeof r === "object" ? (r as Record<string, unknown>) : null;
}

export interface RedisIndexHealth {
  exists: boolean;
  /** Documents in the index (every tenant). */
  documents: number;
  /** Writes not yet searchable (Upstash is computing their meaning). */
  pending: number;
  /** The index has a HYBRID `text` field (null: unknown). */
  hybrid: boolean | null;
}

export type ProbeReason =
  | "no-redis"
  | "no-search"
  | "no-hybrid"
  | "index-limit"
  | "quota"
  | "conflict"
  | "unreachable"
  | "no-meaning"
  | "error";

export interface ProbeResult {
  ok: boolean;
  reason: ProbeReason | null;
  /** Plain-English explanation (safe to show). */
  message: string | null;
  at: string;
}

const MESSAGES: Record<ProbeReason, string> = {
  "no-redis":
    "Built-in search by meaning runs in the Upstash Redis database that stores this instance's data, and this instance keeps its data in a local file instead. Use one of the advanced options below.",
  "no-search":
    "Your Upstash Redis database does not offer Redis Search, which built-in search by meaning needs (older databases or plans may not have it yet). Use one of the advanced options below.",
  "no-hybrid":
    "Your Upstash Redis database has Redis Search, but not its search-by-meaning fields yet (they may not be available in its region or plan). Use one of the advanced options below.",
  "index-limit":
    "Your Upstash plan allows no more search indexes (the free plan allows one, and something else may already use it). Use one of the advanced options below, or upgrade the Upstash plan.",
  quota:
    "Your Upstash plan's limit was reached (requests or stored data). Try again later, or upgrade the Upstash plan.",
  conflict: `Your Upstash Redis database already has a search index named “${REDIS_SEARCH_INDEX}” that Doggybrain did not create. Use one of the advanced options below.`,
  unreachable: "Upstash Redis could not be reached. Try again in a minute.",
  "no-meaning":
    "Upstash accepted the search index but did not find a test sentence by its meaning in time. Try again in a minute; if it keeps happening, use one of the advanced options below.",
  error: "Upstash refused the search index.",
};

/** A plain-English reason for a Redis Search error (never throws). */
export function explainRedisSearchError(err: unknown): { reason: ProbeReason; message: string } {
  const msg = toMsg(err);
  const status = (err as { status?: unknown } | null)?.status;
  if (err instanceof Error && err.name === "RedisCommandError" && status === null) {
    return { reason: "unreachable", message: MESSAGES.unreachable };
  }
  // An unknown command may echo its arguments (HYBRID among them): no Redis Search.
  if (/unknown command|command not (found|allowed|supported)/i.test(msg)) {
    return { reason: "no-search", message: MESSAGES["no-search"] };
  }
  // "HYBRID fields are not supported here" is not "no Redis Search".
  if (/hybrid|\$ann|retriever/i.test(msg)) {
    return { reason: "no-hybrid", message: MESSAGES["no-hybrid"] };
  }
  if (/not supported/i.test(msg)) {
    return { reason: "no-search", message: MESSAGES["no-search"] };
  }
  if (/index/i.test(msg) && /(limit|max|quota|exceed|too many)/i.test(msg)) {
    return { reason: "index-limit", message: MESSAGES["index-limit"] };
  }
  if (/(limit|quota|exceed|too many)/i.test(msg)) {
    return { reason: "quota", message: MESSAGES.quota };
  }
  return { reason: "error", message: `${MESSAGES.error} (${msg.slice(0, 160)})` };
}

/** An error answered to a write that means "no room left" (plan limit). */
function isFullError(msg: string): boolean {
  return (
    /(limit|quota|exceed|too many|max)/i.test(msg) && /(document|key|index|size|data)/i.test(msg)
  );
}

export interface RedisSearchIndex extends VectorIndex {
  /** Create the index (idempotent); recreates our own index when its schema changed. */
  ensure(): Promise<void>;
  /** Create the index, write a test sentence, find it by meaning, delete it. Never throws. */
  probe(opts?: { timeoutMs?: number | undefined }): Promise<ProbeResult>;
  health(): Promise<RedisIndexHealth>;
}

export interface RedisSearchOptions {
  capacity?: number | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  now?: (() => number) | undefined;
}

export function redisSearchIndex(redis: RawRedis, o: RedisSearchOptions = {}): RedisSearchIndex {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;

  async function ensure(): Promise<void> {
    try {
      await redis.command(CREATE);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!/exist|already|mismatch|different/i.test(msg)) throw err;
      // EXISTSOK fails when the existing index has another configuration:
      // recreate it only when it is ours (same name, our prefix only).
      const d = describeOf(await redis.command(["SEARCH.DESCRIBE", REDIS_SEARCH_INDEX]));
      const prefixes = Array.isArray(d?.prefixes) ? (d.prefixes as unknown[]).map(String) : [];
      if (prefixes.length !== 1 || prefixes[0] !== REDIS_DOC_PREFIX) {
        const e = new Error(MESSAGES.conflict);
        e.name = "RedisSearchConflict";
        throw e;
      }
      await redis.command(["SEARCH.DROP", REDIS_SEARCH_INDEX]);
      await redis.command(CREATE);
    }
  }

  async function annQuery(
    tenant: string,
    text: string,
    limit: number,
    extra: ReadonlyArray<string> = []
  ): Promise<unknown[]> {
    const q = { $ann: { field: "text", query: text, filter: { tenant } } };
    const r = await redis.command(
      ["SEARCH.QUERY", REDIS_SEARCH_INDEX, JSON.stringify(q), "LIMIT", limit, ...extra],
      { timeoutMs: 5000 }
    );
    if (r === null || r === undefined) {
      throw new Error("The built-in search index does not exist. Turn search by meaning on again.");
    }
    return Array.isArray(r) ? r : [];
  }

  async function health(): Promise<RedisIndexHealth> {
    const [d, c] = await redis.pipeline([
      ["SEARCH.DESCRIBE", REDIS_SEARCH_INDEX],
      ["SEARCH.COUNT", REDIS_SEARCH_INDEX, "{}"],
    ]);
    if (d?.error) throw new Error(d.error);
    const desc = describeOf(d?.result);
    if (!desc) return { exists: false, documents: 0, pending: 0, hybrid: null };
    const schema = Array.isArray(desc.schema) ? (desc.schema as unknown[]) : null;
    const hybrid = schema
      ? schema.some(
          (f) =>
            Array.isArray(f) &&
            String((f as unknown[])[0]) === "text" &&
            /hybrid/i.test(String((f as unknown[])[1]))
        )
      : null;
    const count = c?.error ? 0 : Number(c?.result ?? 0);
    return {
      exists: true,
      documents: Number.isFinite(count) && count > 0 ? count : 0,
      pending: Math.max(0, Number(desc.pendingUpdates ?? 0) || 0),
      hybrid,
    };
  }

  const index: RedisSearchIndex = {
    id: `redis:${redis.host}:${REDIS_SEARCH_INDEX}`,
    provider: "redis",
    model: REDIS_MODEL,
    batchSize: 64,
    capacity: o.capacity ?? REDIS_FREE_MAX_DOCUMENTS,

    async upsert(ns, items) {
      if (!items.length) return;
      const cmds = items.map((it) => {
        const doc: PassageDoc = {
          ...it.metadata,
          text: it.text.slice(0, MAX_TEXT_CHARS) || "(empty)",
          tenant: ns,
          id: it.id,
        };
        return ["JSON.SET", passageKey(ns, it.id), "$", JSON.stringify(doc)];
      });
      const res = await redis.pipeline(cmds, { timeoutMs: 15_000 });
      const failed = res.find((r) => r.error);
      if (failed?.error) {
        if (isFullError(failed.error)) {
          throw new VectorIndexFullError(
            `The built-in index is full (Upstash: ${failed.error.slice(0, 120)}).`
          );
        }
        throw new Error(`Upstash Redis: ${failed.error.slice(0, 200)}`);
      }
    },

    async query(ns, text, topK) {
      // The path pre-filter of Upstash Vector (`filter`) is not used here:
      // the engine checks every hit against the read zones and folder.
      const rows = await annQuery(ns, text, Math.max(1, Math.min(1000, topK)));
      const prefix = tenantKeyPrefix(ns);
      const out: VectorMatch[] = [];
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const [key, score, content] = row as [unknown, unknown, unknown];
        // Tenant isolation, twice: the key prefix and the stored tenant.
        if (typeof key !== "string" || !key.startsWith(prefix)) continue;
        const doc = docOf(content);
        if (!doc || doc.tenant !== ns || typeof doc.path !== "string") continue;
        const s = Number(score);
        if (!Number.isFinite(s)) continue;
        const metadata: VectorMetadata = {
          path: doc.path,
          i: Number(doc.i) || 0,
          sha: String(doc.sha ?? ""),
        };
        if (doc.heading) metadata.heading = doc.heading;
        if (doc.prov === "assistant" || doc.prov === "external") metadata.prov = doc.prov;
        if (doc.agent === 1) metadata.agent = 1;
        out.push({ id: typeof doc.id === "string" ? doc.id : key, score: s, metadata });
      }
      return out;
    },

    async deleteIds(ns, ids) {
      for (let i = 0; i < ids.length; i += DEL_BATCH) {
        await redis.command([
          "DEL",
          ...ids.slice(i, i + DEL_BATCH).map((id) => passageKey(ns, id)),
        ]);
      }
    },

    async deleteNamespace(ns) {
      const match = `${tenantKeyPrefix(ns)}*`;
      let cursor = "0";
      let guard = 0;
      do {
        const r = await redis.command(["SCAN", cursor, "MATCH", match, "COUNT", 500]);
        const page = Array.isArray(r) ? (r as unknown[]) : ["0", []];
        cursor = String(page[0] ?? "0");
        const keys = (Array.isArray(page[1]) ? (page[1] as unknown[]) : []).filter(
          (k): k is string => typeof k === "string" && k.startsWith(tenantKeyPrefix(ns))
        );
        for (let i = 0; i < keys.length; i += DEL_BATCH) {
          await redis.command(["DEL", ...keys.slice(i, i + DEL_BATCH)]);
        }
      } while (cursor !== "0" && ++guard < 10_000);
    },

    async info(): Promise<VectorIndexInfo> {
      const h = await health();
      return {
        dimension: null,
        similarity: null,
        embeddingModel: h.exists ? REDIS_MODEL : null,
        vectorCount: h.documents,
        pendingVectorCount: h.pending,
        namespaces: {},
      };
    },

    async settle() {
      try {
        // Waits for every update queued so far; bounded by the REST timeout.
        await redis.command(["SEARCH.WAITINDEXING", REDIS_SEARCH_INDEX], { timeoutMs: 8000 });
      } catch {
        // silent-swallow-ok: indexing goes on in the background; the screen shows "pending".
      }
    },

    ensure,
    health,

    async probe(opts = {}): Promise<ProbeResult> {
      const at = () => new Date(now()).toISOString();
      const fail = (reason: ProbeReason, message?: string): ProbeResult => ({
        ok: false,
        reason,
        message: message ?? MESSAGES[reason],
        at: at(),
      });
      try {
        await ensure();
      } catch (err) {
        if (err instanceof Error && err.name === "RedisSearchConflict") return fail("conflict");
        const e = explainRedisSearchError(err);
        return fail(e.reason, e.message);
      }
      const key = `${REDIS_DOC_PREFIX}probe:${randomBytes(6).toString("hex")}`;
      const deadline = now() + (opts.timeoutMs ?? 15_000);
      try {
        const doc = {
          text: "Every morning the dog fetches the newspaper from the garden.",
          tenant: PROBE_TENANT,
          path: "probe",
          id: key,
        };
        await redis.command(["JSON.SET", key, "$", JSON.stringify(doc)]);
        for (let attempt = 0; ; attempt++) {
          await redis
            .command(["SEARCH.WAITINDEXING", REDIS_SEARCH_INDEX], { timeoutMs: 8000 })
            .catch(() => undefined);
          const rows = await annQuery(PROBE_TENANT, "Which pet brings in the paper?", 3, [
            "NOCONTENT",
          ]);
          if (rows.some((r) => Array.isArray(r) && r[0] === key)) {
            return { ok: true, reason: null, message: null, at: at() };
          }
          if (now() >= deadline || attempt >= 20) return fail("no-meaning");
          await sleep(1000);
        }
      } catch (err) {
        const e = explainRedisSearchError(err);
        return fail(e.reason, e.message);
      } finally {
        await redis.command(["DEL", key]).catch(() => undefined);
      }
    },
  };
  return index;
}
