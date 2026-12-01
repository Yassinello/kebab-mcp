/**
 * In-memory KVStore for tests (get / set with TTL / delete / list / scan /
 * incr / setIfNotExists / mget / compareAndSet). `ttls` records the TTL of the last set of
 * each key; `failNext` makes the next calls of one method throw.
 */
export interface MemoryKV {
  map: Map<string, string>;
  ttls: Map<string, number | undefined>;
  fail: Set<"get" | "set" | "incr" | "scan" | "setIfNotExists">;
  kv: {
    kind: "filesystem";
    get(k: string): Promise<string | null>;
    set(k: string, v: string, ttl?: number): Promise<void>;
    delete(k: string): Promise<void>;
    list(prefix?: string): Promise<string[]>;
    scan(
      cursor: string,
      opts?: { match?: string | undefined; count?: number | undefined }
    ): Promise<{ cursor: string; keys: string[] }>;
    incr(k: string, opts?: { ttlSeconds?: number | undefined }): Promise<number>;
    setIfNotExists(
      k: string,
      v: string,
      opts?: { ttlSeconds?: number | undefined }
    ): Promise<{ ok: true } | { ok: false; existing: string }>;
    mget(keys: string[]): Promise<(string | null)[]>;
    compareAndSet(
      k: string,
      expected: string,
      v: string,
      ttlSeconds?: number | undefined
    ): Promise<boolean>;
  };
  reset(): void;
}

export function makeMemoryKV(): MemoryKV {
  const map = new Map<string, string>();
  const ttls = new Map<string, number | undefined>();
  const fail = new Set<"get" | "set" | "incr" | "scan" | "setIfNotExists">();
  const check = (op: "get" | "set" | "incr" | "scan" | "setIfNotExists") => {
    if (fail.has(op)) throw new Error(`KV ${op} failed (test)`);
  };
  const kv: MemoryKV["kv"] = {
    kind: "filesystem",
    async get(k) {
      check("get");
      return map.get(k) ?? null;
    },
    async set(k, v, ttl) {
      check("set");
      map.set(k, v);
      ttls.set(k, ttl);
    },
    async delete(k) {
      map.delete(k);
      ttls.delete(k);
    },
    async list(prefix) {
      return [...map.keys()].filter((k) => (prefix ? k.startsWith(prefix) : true));
    },
    async scan(_cursor, opts) {
      check("scan");
      const match = opts?.match ?? "*";
      const prefix = match.endsWith("*") ? match.slice(0, -1) : match;
      const keys = [...map.keys()].filter((k) =>
        match.endsWith("*") ? k.startsWith(prefix) : k === match
      );
      return { cursor: "0", keys };
    },
    async incr(k, opts) {
      check("incr");
      const n = parseInt(map.get(k) ?? "0", 10) + 1;
      map.set(k, String(n));
      ttls.set(k, opts?.ttlSeconds);
      return n;
    },
    async setIfNotExists(k, v, opts) {
      check("setIfNotExists");
      const existing = map.get(k);
      if (existing !== undefined) return { ok: false, existing };
      map.set(k, v);
      ttls.set(k, opts?.ttlSeconds);
      return { ok: true };
    },
    async mget(keys) {
      check("get");
      return keys.map((k) => map.get(k) ?? null);
    },
    async compareAndSet(k, expected, v, ttlSeconds) {
      check("set");
      if (map.get(k) !== expected) return false;
      map.set(k, v);
      ttls.set(k, ttlSeconds);
      return true;
    },
  };
  return {
    map,
    ttls,
    fail,
    kv,
    reset() {
      map.clear();
      ttls.clear();
      fail.clear();
    },
  };
}

/** Shared instances: the root namespace and the (tenant-scoped) context store. */
export const rootKV = makeMemoryKV();
export const contextKV = makeMemoryKV();
