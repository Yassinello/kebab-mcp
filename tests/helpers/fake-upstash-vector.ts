/**
 * MSR-03 tests: an in-memory Upstash Vector REST server behind a `fetch`
 * function — /info, /upsert, /upsert-data (hosted model: the fake
 * embedder), /query, /query-data, /delete, /delete-namespace — with the
 * subset of the filter language Doggybrain sends (`path GLOB '…'`, AND,
 * OR, parentheses). Scores are (1 + cosine) / 2, as Upstash reports for a
 * dense index.
 */
import { fakeEmbed } from "./fake-embedder";

interface Stored {
  vector: number[];
  metadata: Record<string, unknown> | undefined;
  data?: string;
}

export interface FakeUpstashVector {
  fetch: typeof fetch;
  namespaces: Map<string, Map<string, Stored>>;
  requests: Array<{ method: string; path: string; body: unknown }>;
  /** Answer the next `n` requests with this HTTP status. */
  failNext(n: number, status?: number): void;
  /** Upserted vectors (updates) so far. */
  updates: number;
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

function globToRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      re += `[${glob.slice(i + 1, end).replace(/\\/g, "\\\\")}]`;
      i = end;
    } else re += c.replace(/[.+^${}()|\\/]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "s");
}

/** Tiny parser: expr := term (OR term)* ; term := factor (AND factor)* ; factor := '(' expr ')' | path GLOB '…' */
export function matchesFilter(filter: string, meta: Record<string, unknown> | undefined): boolean {
  const toks = filter.match(/\(|\)|'[^']*'|[A-Za-z_.]+/g) ?? [];
  let i = 0;
  const path = String(meta?.path ?? "");
  const factor = (): boolean => {
    if (toks[i] === "(") {
      i++;
      const v = expr();
      i++; // ')'
      return v;
    }
    const field = toks[i++];
    const op = toks[i++]?.toUpperCase();
    const lit = (toks[i++] ?? "''").slice(1, -1);
    if (field !== "path" || op !== "GLOB") throw new Error(`unsupported filter: ${filter}`);
    return globToRegex(lit).test(path);
  };
  const term = (): boolean => {
    let v = factor();
    while (toks[i]?.toUpperCase() === "AND") {
      i++;
      const r = factor();
      v = v && r;
    }
    return v;
  };
  const expr = (): boolean => {
    let v = term();
    while (toks[i]?.toUpperCase() === "OR") {
      i++;
      const r = term();
      v = v || r;
    }
    return v;
  };
  return expr();
}

export function fakeUpstashVector(
  opts: { hosted?: boolean; dims?: number } = {}
): FakeUpstashVector {
  const hosted = opts.hosted ?? true;
  const dims = opts.dims ?? (hosted ? 256 : 1024);
  const namespaces = new Map<string, Map<string, Stored>>();
  const requests: FakeUpstashVector["requests"] = [];
  let failing = 0;
  let failStatus = 503;
  const space = (ns: string) => {
    let s = namespaces.get(ns);
    if (!s) namespaces.set(ns, (s = new Map()));
    return s;
  };
  const ok = (result: unknown) =>
    new Response(JSON.stringify({ result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  const err = (status: number, error: string) =>
    new Response(JSON.stringify({ error, status }), { status });

  const fake: FakeUpstashVector = {
    namespaces,
    requests,
    updates: 0,
    failNext(n, status = 503) {
      failing = n;
      failStatus = status;
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      requests.push({ method, path: url.pathname, body });
      if (failing > 0) {
        failing--;
        return err(failStatus, "fake failure");
      }
      const auth = new Headers(init?.headers).get("authorization");
      if (auth !== "Bearer test-token") return err(401, "Unauthorized");
      const [, op = "", rawNs = ""] = url.pathname.split("/");
      const ns = decodeURIComponent(rawNs);
      const items = (Array.isArray(body) ? body : [body]) as Array<Record<string, unknown>>;
      if (op === "info") {
        let total = 0;
        const nss: Record<string, { vectorCount: number; pendingVectorCount: number }> = {};
        for (const [k, s] of namespaces) {
          total += s.size;
          nss[k] = { vectorCount: s.size, pendingVectorCount: 0 };
        }
        return ok({
          vectorCount: total,
          pendingVectorCount: 0,
          indexSize: 0,
          dimension: dims,
          similarityFunction: "COSINE",
          indexType: "DENSE",
          denseIndex: {
            dimension: dims,
            similarityFunction: "COSINE",
            ...(hosted ? { embeddingModel: "TEXT_EMBEDDING_3_SMALL" } : {}),
          },
          namespaces: nss,
        });
      }
      if (op === "upsert-data" || op === "upsert") {
        if (op === "upsert-data" && !hosted) {
          return err(422, "Embedding data for this index is not allowed.");
        }
        for (const it of items) {
          const vector =
            op === "upsert-data" ? fakeEmbed(String(it.data), dims) : (it.vector as number[]);
          if (vector.length !== dims) return err(422, "Invalid vector dimension");
          space(ns).set(String(it.id), {
            vector,
            metadata: it.metadata as Record<string, unknown> | undefined,
          });
          fake.updates++;
        }
        return ok("Success");
      }
      if (op === "query-data" || op === "query") {
        const q = body as { data?: string; vector?: number[]; topK: number; filter?: string };
        if (op === "query-data" && !hosted) return err(422, "Embedding data is not allowed.");
        const vec = op === "query-data" ? fakeEmbed(String(q.data), dims) : q.vector!;
        const out = [...space(ns)]
          .filter(([, s]) => !q.filter || matchesFilter(q.filter, s.metadata))
          .map(([id, s]) => ({ id, score: (1 + cosine(vec, s.vector)) / 2, metadata: s.metadata }))
          .sort((a, b) => b.score - a.score)
          .slice(0, q.topK);
        return ok(out);
      }
      if (op === "delete") {
        const ids = ((body as { ids?: string[] }).ids ?? []).map(String);
        let deleted = 0;
        for (const id of ids) if (space(ns).delete(id)) deleted++;
        fake.updates += deleted;
        return ok({ deleted });
      }
      if (op === "delete-namespace") {
        if (!namespaces.has(ns)) return err(400, "Namespace does not exist");
        namespaces.delete(ns);
        return ok("Success");
      }
      return err(404, "Not found");
    }) as typeof fetch,
  };
  return fake;
}
