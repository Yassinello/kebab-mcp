/**
 * Built-in search by meaning tests: an in-memory Upstash Redis REST server
 * behind a `fetch` function, with the command shapes of the Upstash docs
 * (github.com/upstash/docs, checked 30/11/2026):
 *
 *   POST <base>            ["CMD", …]            → { result } | 400 { error }
 *   POST <base>/pipeline   [["CMD", …], …]       → [{ result } | { error }, …]
 *
 * Commands: SEARCH.CREATE (ON JSON PREFIX 1 <p> [EXISTSOK] SCHEMA …),
 * SEARCH.DESCRIBE, SEARCH.COUNT, SEARCH.QUERY ($ann with a filter on
 * KEYWORD fields, LIMIT, NOCONTENT), SEARCH.WAITINDEXING, SEARCH.DROP,
 * JSON.SET, DEL, SCAN. Documents written to an index prefix are "pending"
 * until SEARCH.WAITINDEXING (or `autoIndex`), as Upstash indexes in the
 * background; their embedding is the fake bag-of-words one, and `$ann`
 * scores are (1 + cosine) / 2. Failure modes: no Redis Search at all, no
 * HYBRID type, no index slot left, a document limit, meaning never
 * computed, HTTP failures.
 */
import { fakeEmbed } from "./fake-embedder";

interface Index {
  name: string;
  prefix: string;
  schema: string[];
}

export interface FakeRedisOptions {
  base?: string;
  token?: string;
  /** The database has no Redis Search (`ERR unknown command`). */
  search?: boolean;
  /** Redis Search without HYBRID fields. */
  hybrid?: boolean;
  /** Search indexes the plan allows (free plan: reportedly 1). */
  maxIndexes?: number;
  /** Documents the plan allows in the indexes. */
  maxDocuments?: number;
  /** Upstash never manages to embed (the probe cannot find its sentence). */
  meaning?: boolean;
  /** Index writes immediately instead of on SEARCH.WAITINDEXING. */
  autoIndex?: boolean;
  /** Answer SEARCH.QUERY scores as strings (RESP2 bulk strings). */
  stringScores?: boolean;
  /** Requests to other hosts (e.g. a fake Upstash Vector). */
  fallback?: typeof fetch;
}

export interface FakeUpstashRedis {
  fetch: typeof fetch;
  strings: Map<string, string>;
  indexes: Map<string, Index>;
  /** Keys whose embedding is computed (searchable by meaning). */
  indexed: Set<string>;
  commands: Array<Array<string | number>>;
  /** Answer the next `n` requests with this HTTP status. */
  failNext(n: number, status?: number): void;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * (b[i] ?? 0);
    na += a[i]! * a[i]!;
    nb += (b[i] ?? 0) * (b[i] ?? 0);
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

class RedisErr extends Error {}

export function fakeUpstashRedis(o: FakeRedisOptions = {}): FakeUpstashRedis {
  const base = (o.base ?? "https://redis.test").replace(/\/$/, "");
  const token = o.token ?? "redis-token";
  const strings = new Map<string, string>();
  const indexes = new Map<string, Index>();
  const indexed = new Set<string>();
  const embeddings = new Map<string, number[]>();
  const commands: Array<Array<string | number>> = [];
  let failing = 0;
  let failStatus = 503;

  const indexOfKey = (key: string) => [...indexes.values()].find((i) => key.startsWith(i.prefix));
  const docsOf = (ix: Index) => [...strings.keys()].filter((k) => k.startsWith(ix.prefix));

  function indexNow(key: string) {
    const ix = indexOfKey(key);
    if (!ix || o.meaning === false) return;
    const doc = JSON.parse(strings.get(key)!) as Record<string, unknown>;
    const hybrid = ix.schema.find((_, i) => ix.schema[i + 1] === "HYBRID");
    if (hybrid && typeof doc[hybrid] === "string") {
      embeddings.set(key, fakeEmbed(doc[hybrid] as string));
      indexed.add(key);
    }
  }

  function matches(doc: Record<string, unknown>, filter: Record<string, unknown>): boolean {
    return Object.entries(filter).every(([k, v]) => {
      const want = v && typeof v === "object" && "$eq" in v ? (v as { $eq: unknown }).$eq : v;
      return doc[k] === want;
    });
  }

  function run(cmd: Array<string | number>): unknown {
    commands.push(cmd);
    const name = String(cmd[0]).toUpperCase();
    const a = cmd.slice(1).map(String);
    if (name.startsWith("SEARCH.") && o.search === false) {
      throw new RedisErr(`ERR unknown command '${String(cmd[0])}'`);
    }
    switch (name) {
      case "SEARCH.CREATE": {
        const [idx, on, type, pfx, count, prefix] = a;
        if (on !== "ON" || type !== "JSON" || pfx !== "PREFIX" || count !== "1" || !prefix) {
          throw new RedisErr("ERR syntax error");
        }
        let i = 6;
        let existsOk = false;
        if (a[i] === "EXISTSOK") {
          existsOk = true;
          i++;
        }
        if (a[i] !== "SCHEMA") throw new RedisErr("ERR SCHEMA must be the final clause");
        const schema = a.slice(i + 1);
        if (schema.includes("HYBRID") && o.hybrid === false) {
          throw new RedisErr("ERR unknown field type: HYBRID");
        }
        const existing = indexes.get(idx!);
        if (existing) {
          const same = existing.prefix === prefix && existing.schema.join(" ") === schema.join(" ");
          if (existsOk && same) return 0;
          throw new RedisErr(`ERR Index ${idx} already exists with a different configuration`);
        }
        if (indexes.size >= (o.maxIndexes ?? 1)) {
          throw new RedisErr("ERR max number of search indexes reached for this plan");
        }
        indexes.set(idx!, { name: idx!, prefix, schema });
        // Initial scan: existing keys under the prefix.
        for (const k of strings.keys()) if (k.startsWith(prefix) && o.autoIndex) indexNow(k);
        return 1;
      }
      case "SEARCH.DROP": {
        const had = indexes.delete(a[0]!);
        return had ? 1 : 0;
      }
      case "SEARCH.DESCRIBE": {
        const ix = indexes.get(a[0]!);
        if (!ix) return null;
        const docs = docsOf(ix);
        const fields: string[][] = [];
        for (let i = 0; i < ix.schema.length; i += 2) {
          fields.push([ix.schema[i]!, ix.schema[i + 1]!]);
        }
        return [
          "name",
          ix.name,
          "type",
          "JSON",
          "prefixes",
          [ix.prefix],
          "language",
          "english",
          "indexSize",
          docs.length * 100,
          "pendingUpdates",
          docs.filter((k) => !indexed.has(k)).length,
          "schema",
          fields,
        ];
      }
      case "SEARCH.COUNT": {
        const ix = indexes.get(a[0]!);
        if (!ix) return -1;
        const filter = JSON.parse(a[1] ?? "{}") as Record<string, unknown>;
        return docsOf(ix).filter(
          (k) => indexed.has(k) && matches(JSON.parse(strings.get(k)!), filter)
        ).length;
      }
      case "SEARCH.WAITINDEXING": {
        const ix = indexes.get(a[0]!);
        if (!ix) return 0;
        for (const k of docsOf(ix)) indexNow(k);
        return 1;
      }
      case "SEARCH.QUERY": {
        const ix = indexes.get(a[0]!);
        if (!ix) return null;
        const q = JSON.parse(a[1]!) as {
          $ann?: { field: string; query: string; filter?: Record<string, unknown> };
        };
        if (!q.$ann) throw new RedisErr("ERR only $ann is supported by this fake");
        if (!q.$ann.query) throw new RedisErr("ERR $ann query cannot be empty");
        let limit = 10;
        let noContent = false;
        for (let i = 2; i < a.length; i++) {
          if (a[i] === "LIMIT") limit = Number(a[++i]);
          else if (a[i] === "NOCONTENT") noContent = true;
        }
        if (!(limit >= 1 && limit <= 1000)) {
          throw new RedisErr("ERR limit should be a positive number less than 1000");
        }
        const qv = fakeEmbed(q.$ann.query);
        const rows = docsOf(ix)
          .filter((k) => indexed.has(k))
          .map((k) => ({ k, doc: JSON.parse(strings.get(k)!) as Record<string, unknown> }))
          .filter(({ doc }) => !q.$ann!.filter || matches(doc, q.$ann!.filter))
          .map(({ k }) => ({ k, score: (1 + cosine(qv, embeddings.get(k)!)) / 2 }))
          .sort((x, y) => y.score - x.score)
          .slice(0, limit);
        return rows.map(({ k, score }) => {
          const s = o.stringScores ? String(score) : score;
          return noContent ? [k, s] : [k, s, [["$", strings.get(k)!]]];
        });
      }
      case "JSON.SET": {
        const [key, path, value] = a;
        if (path !== "$") throw new RedisErr("ERR only the root path is supported by this fake");
        JSON.parse(value!);
        const ix = indexOfKey(key!);
        if (ix && !strings.has(key!) && o.maxDocuments !== undefined) {
          if (docsOf(ix).length >= o.maxDocuments) {
            throw new RedisErr("ERR max documents limit exceeded for the search index");
          }
        }
        strings.set(key!, value!);
        indexed.delete(key!);
        if (o.autoIndex) indexNow(key!);
        return "OK";
      }
      case "DEL": {
        let n = 0;
        for (const k of a) {
          if (strings.delete(k)) n++;
          indexed.delete(k);
          embeddings.delete(k);
        }
        return n;
      }
      case "SCAN": {
        const mi = a.indexOf("MATCH");
        const pattern = mi >= 0 ? a[mi + 1]! : "*";
        const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
        const keys = [...strings.keys()].filter((k) =>
          pattern.endsWith("*") ? k.startsWith(prefix) : k === pattern
        );
        // Two pages, to exercise the cursor (the second returns whatever
        // still matches, as SCAN guarantees for keys present throughout).
        const half = Math.ceil(keys.length / 2);
        return a[0] === "0" && keys.length > 1 ? ["7", keys.slice(0, half)] : ["0", keys];
      }
      default:
        throw new RedisErr(`ERR unknown command '${String(cmd[0])}'`);
    }
  }

  const answer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith(base)) {
      if (o.fallback) return o.fallback(input, init);
      throw new TypeError(`fake redis: unexpected host ${url}`);
    }
    if (failing > 0) {
      failing--;
      return answer({ error: "Service Unavailable" }, failStatus);
    }
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${token}`) return answer({ error: "WRONGPASS invalid password" }, 401);
    const path = url.slice(base.length);
    const body = JSON.parse(String(init?.body ?? "null")) as unknown;
    if (path === "/pipeline") {
      return answer(
        (body as Array<Array<string | number>>).map((c) => {
          try {
            return { result: run(c) };
          } catch (e) {
            return { error: (e as Error).message };
          }
        })
      );
    }
    if (path === "" || path === "/") {
      try {
        return answer({ result: run(body as Array<string | number>) });
      } catch (e) {
        return answer({ error: (e as Error).message }, 400);
      }
    }
    return answer({ error: "not found" }, 404);
  }) as typeof fetch;

  return {
    fetch: doFetch,
    strings,
    indexes,
    indexed,
    commands,
    failNext(n, status = 503) {
      failing = n;
      failStatus = status;
    },
  };
}
