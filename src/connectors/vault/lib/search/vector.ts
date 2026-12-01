/**
 * MSR-03: the vector engine — the passages of every note (the same cut as
 * the lexical index, `chunk.ts`) as vectors in an Upstash Vector index, one
 * namespace per tenant. Implements the `SearchEngine` contract; its ranking
 * is fused with the lexical one (`hybrid.ts`).
 *
 * Vector ids: `<path>#<passage index>@<blob SHA, 12 chars>`. Metadata:
 * path, passage index, SHA, heading, provenance flags (MSR-06 framing).
 *
 * What Doggybrain keeps in its KV (tenant-scoped, derived data under
 * `vsearch:` — left out of exports and backups):
 *
 *   vsearch:vec:<index>:n:<s>   which note versions are in the index:
 *                               { path: [sha, passages] }, 16 keys by path hash
 *   vsearch:vec:<index>:job     the progressive (initial) indexing: when it
 *                               started, its pace, a pause until tomorrow
 *                               (daily quota), the last error
 *   vsearch:vec:<index>:synced  last time every note was found indexed
 *   vsearch:vec:quota           vector updates sent today (UTC)
 *   vsearch:vec:lock            one indexing step at a time (SET NX, TTL)
 *
 * `<index>` is a hash of the index URL and model: changing either starts a
 * fresh index rather than mixing vectors of two models.
 *
 * Indexing never blocks a write: the write path schedules `index()` after
 * the response, and any failure only leaves the note for the progressive
 * indexing (`reindex`), which compares the vault's note versions with the
 * table above, embeds what is missing in batches, and stops for the day
 * when the daily budget of updates is spent (Upstash free tier: 10 000
 * updates a day; `KEBAB_VECTOR_DAILY_UPDATES`, default 9 000, keeps a margin
 * for the writes of the day). Passages come from the lexical index's stored
 * passages, so a GitHub vault is not read twice.
 *
 * Capacity (built-in provider, `VectorIndex.capacity`): before writing, a
 * step checks the room left in the index (Upstash free plan: reportedly
 * 10 000 passages, every tenant together); when a note does not fit, or
 * the database answers a plan limit (`VectorIndexFullError`), indexing
 * stops with `full` in the job — the status says "index full" in plain
 * words, the write path stops sending passages, and the next step retries
 * once there is room (notes deleted, plan upgraded). At the end of a
 * complete run the index is given a bounded wait (`settle`) to finish
 * computing the meaning of what was just written.
 *
 * Search: the query goes to the index with a metadata pre-filter (the
 * caller's read zones and folder as `path GLOB` clauses); every hit is then
 * checked again against the read zones and against the table above (a
 * vector of an older version or of a deleted note is dropped and removed).
 */
import { randomBytes } from "node:crypto";
import { AsyncResource } from "node:async_hooks";
import type { KVStore } from "@/core/kv-store";
import { runAfterResponse } from "@/core/after-response";
import { toMsg } from "@/core/error-utils";
import { isUnderFolder, normalizeFolder } from "../paths";
import { queryTermsOf } from "./analyze";
import { indexedText, type ChunkedNote } from "./chunk";
import { indexedNoteOf, passageWindow, readIndexedNotes, type IndexedNote } from "./lexical";
import { shardOf } from "./postings";
import type { NoteSource, SourceEntry } from "./sources";
import type {
  EngineHit,
  EngineSearchOptions,
  EngineSearchResult,
  EngineStatus,
  IndexDoc,
  ReindexProgress,
  SearchEngine,
} from "./types";
import type { VectorMetadata } from "./upstash-vector";
import { VectorIndexFullError, type VectorIndex, type VectorItem } from "./vector-index";

export const VECTOR_KEY_PREFIX = "vsearch:vec:";
const MAP_SHARDS = 16;
const QUOTA = "vsearch:vec:quota";
const LOCK = "vsearch:vec:lock";
/** Upstash free tier: 10 000 updates a day. */
export const UPSTASH_FREE_DAILY_UPDATES = 10_000;
export const DEFAULT_DAILY_BUDGET = 9_000;
const NOTES_PER_STEP = 20;
const SYNC_INTERVAL_MS = 60 * 60_000;
const MAX_TOPK = 100;
/** Passages per second assumed before a step has measured the pace. */
const DEFAULT_RATE = 15;

type MapEntry = [sha: string, passages: number];
type NoteMap = Record<string, MapEntry>;

interface Job {
  startedAt: string;
  pausedUntil?: number;
  /** Passages per second measured by the last step. */
  rate?: number;
  lastError?: string;
  lastErrorAt?: string;
  /** The index has no room left (capacity or plan limit). */
  full?: boolean;
}

interface Quota {
  day: string;
  used: number;
}

export interface VectorProgress extends ReindexProgress {
  /** Passages in the vector index. */
  passages: number;
  /** Stopped: the index has no room left. */
  full?: boolean;
  /** Estimated time left (ms), null when unknown. */
  etaMs: number | null;
  /** Today's updates: used and the budget for the progressive indexing. */
  quota: { used: number; budget: number };
}

export interface VectorStatus extends EngineStatus {
  provider: string;
  model: string;
  etaMs: number | null;
  quota: { used: number; budget: number; day: string };
  lastError: string | null;
  /** The index is full: indexing stopped until there is room. */
  full: boolean;
  /** Passages the index can hold in all, when the provider caps it. */
  capacity: number | null;
}

export interface VectorEngine extends SearchEngine {
  readonly vectorIndex: VectorIndex;
  move(from: string, to: string): Promise<void>;
  /** `totalNotes`: notes in the vault (the lexical index knows), for progress and ETA. */
  status(opts?: { totalNotes?: number | undefined }): Promise<VectorStatus>;
  reindex(
    progress?: (p: ReindexProgress) => void,
    opts?: { budgetMs?: number | undefined; restart?: boolean | undefined }
  ): Promise<VectorProgress>;
  /** Start a background indexing step when one is due (non-blocking). */
  refreshIfDue(): Promise<boolean>;
}

export interface VectorEngineDeps {
  kv: () => KVStore;
  index: VectorIndex;
  /** Namespace of this tenant in the vector index. */
  namespace: string;
  source: () => NoteSource;
  now?: () => number;
  /** Vector updates a day for the progressive indexing. */
  dailyBudget?: number;
  /** Hard ceiling of updates a day (writes included). */
  dailyLimit?: number;
}

// ── Helpers ──────────────────────────────────────────────────────────

function fnv36(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function parse<T>(raw: string | null | undefined): T | null {
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function getMany(kv: KVStore, keys: readonly string[]): Promise<(string | null)[]> {
  if (keys.length === 0) return [];
  if (kv.mget) return kv.mget([...keys]);
  return Promise.all(keys.map((k) => kv.get(k)));
}

export function vectorId(path: string, i: number, sha: string): string {
  return `${path}#${i}@${sha.slice(0, 12)}`;
}

function idsOf(path: string, entry: MapEntry): string[] {
  return Array.from({ length: entry[1] }, (_, i) => vectorId(path, i, entry[0]));
}

function utcDay(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

function nextUtcMidnight(t: number): number {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5);
}

/** A literal safe inside a filter's quotes (or null: no pre-filter for it). */
function globLiteral(prefix: string): string | null {
  if (/['\\\0]/.test(prefix)) return null;
  return prefix.replace(/[*?[\]]/g, (c) => `[${c}]`);
}

/**
 * The metadata pre-filter: the read zones (any of) and the folder. Null
 * when one of them cannot be written safely — the post-check alone then
 * applies (it always applies).
 */
export function vectorFilter(
  folder: string | undefined,
  readPrefixes: readonly string[] | null | undefined
): string | undefined {
  const clauses: string[] = [];
  if (readPrefixes) {
    if (readPrefixes.length === 0) return "path GLOB ''";
    const parts = readPrefixes.map((p) => globLiteral(p));
    if (parts.every((p): p is string => p !== null && p !== "")) {
      const ors = parts.map((p) => `path GLOB '${p}*'`);
      clauses.push(ors.length === 1 ? ors[0]! : `(${ors.join(" OR ")})`);
    }
  }
  const f = normalizeFolder(folder);
  if (f) {
    const lit = globLiteral(`${f}/`);
    if (lit) clauses.push(`path GLOB '${lit}*'`);
  }
  return clauses.length ? clauses.join(" AND ") : undefined;
}

function itemsOf(path: string, sha: string, n: IndexedNote): VectorItem[] {
  const note: ChunkedNote = n.note;
  return note.passages.map((p, i) => {
    const metadata: VectorMetadata = { path, i, sha: sha.slice(0, 12) };
    if (p.heading) metadata.heading = p.heading.slice(0, 200);
    if (n.prov) metadata.prov = n.prov;
    if (n.agent) metadata.agent = 1;
    return { id: vectorId(path, i, sha), text: indexedText(note, i), metadata };
  });
}

// ── The engine ───────────────────────────────────────────────────────

export function createVectorEngine(deps: VectorEngineDeps): VectorEngine {
  const now = deps.now ?? Date.now;
  const ix = deps.index;
  const ns = deps.namespace;
  const prefix = `${VECTOR_KEY_PREFIX}${fnv36(ix.id)}:`;
  const mapKey = (s: number) => `${prefix}n:${s}`;
  const JOB = `${prefix}job`;
  const SYNCED = `${prefix}synced`;
  const dailyLimit = deps.dailyLimit ?? UPSTASH_FREE_DAILY_UPDATES;
  const dailyBudget = Math.min(deps.dailyBudget ?? DEFAULT_DAILY_BUDGET, dailyLimit);

  async function loadMap(kv: KVStore, shards?: readonly number[]): Promise<NoteMap[]> {
    const which = shards ?? Array.from({ length: MAP_SHARDS }, (_, i) => i);
    const values = await getMany(kv, which.map(mapKey));
    const out: NoteMap[] = Array.from({ length: MAP_SHARDS }, () => ({}));
    which.forEach((s, i) => (out[s] = parse<NoteMap>(values[i]) ?? {}));
    return out;
  }

  async function saveShards(kv: KVStore, maps: NoteMap[], dirty: Iterable<number>) {
    await Promise.all(
      [...new Set(dirty)].map((s) => kv.set(mapKey(s), JSON.stringify(maps[s] ?? {})))
    );
  }

  async function readQuota(kv: KVStore): Promise<Quota> {
    const q = parse<Quota>(await kv.get(QUOTA));
    const day = utcDay(now());
    return q && q.day === day ? q : { day, used: 0 };
  }

  async function addQuota(kv: KVStore, n: number): Promise<void> {
    if (n <= 0) return;
    const q = await readQuota(kv);
    q.used += n;
    await kv.set(QUOTA, JSON.stringify(q));
  }

  async function recordError(kv: KVStore, err: unknown): Promise<void> {
    const job = parse<Job>(await kv.get(JOB)) ?? { startedAt: new Date(now()).toISOString() };
    job.lastError = toMsg(err).slice(0, 300);
    job.lastErrorAt = new Date(now()).toISOString();
    await kv.set(JOB, JSON.stringify(job));
    // Ask for an early catch-up.
    await kv.delete(SYNCED);
  }

  async function upsertBatches(items: readonly VectorItem[]) {
    for (let i = 0; i < items.length; i += ix.batchSize) {
      await ix.upsert(ns, items.slice(i, i + ix.batchSize));
    }
  }

  /** Put one note version in the index (passages already cut); returns updates used. */
  async function putNote(
    maps: NoteMap[],
    path: string,
    sha: string,
    note: IndexedNote
  ): Promise<number> {
    const s = shardOf(path, MAP_SHARDS);
    const old = maps[s]![path];
    const items = itemsOf(path, sha, note);
    await upsertBatches(items);
    let used = items.length;
    if (old && old[0].slice(0, 12) !== sha.slice(0, 12)) {
      const stale = idsOf(path, old);
      await ix.deleteIds(ns, stale);
      used += stale.length;
    } else if (old && old[1] > items.length) {
      const stale = idsOf(path, old).slice(items.length);
      await ix.deleteIds(ns, stale);
      used += stale.length;
    }
    maps[s]![path] = [sha, items.length];
    return used;
  }

  async function dropNote(maps: NoteMap[], path: string): Promise<number> {
    const s = shardOf(path, MAP_SHARDS);
    const old = maps[s]![path];
    if (!old) return 0;
    const ids = idsOf(path, old);
    await ix.deleteIds(ns, ids);
    delete maps[s]![path];
    return ids.length;
  }

  async function withLock<T>(kv: KVStore, ttlS: number, fn: () => Promise<T>): Promise<T | null> {
    const token = randomBytes(8).toString("hex");
    if (typeof kv.setIfNotExists === "function") {
      const r = await kv.setIfNotExists(LOCK, token, { ttlSeconds: ttlS });
      if (!r.ok) return null;
    }
    try {
      return await fn();
    } finally {
      try {
        if ((await kv.get(LOCK)) === token) await kv.delete(LOCK);
      } catch {
        // silent-swallow-ok: the lock expires on its own (TTL).
      }
    }
  }

  function countPassages(maps: NoteMap[]): { notes: number; passages: number } {
    let notes = 0;
    let passages = 0;
    for (const m of maps) {
      for (const e of Object.values(m)) {
        notes++;
        passages += e[1];
      }
    }
    return { notes, passages };
  }

  function eta(
    remainingNotes: number,
    avgPassages: number,
    quota: Quota,
    rate: number,
    t: number
  ): number | null {
    if (remainingNotes <= 0) return 0;
    const remaining = Math.ceil(remainingNotes * avgPassages);
    const leftToday = Math.max(0, dailyBudget - quota.used);
    const pace = rate > 0 ? rate : DEFAULT_RATE;
    if (remaining <= leftToday) return Math.round((remaining / pace) * 1000);
    const days = Math.ceil((remaining - leftToday) / dailyBudget);
    return nextUtcMidnight(t) - t + (days - 1) * 86_400_000 + Math.round((leftToday / pace) * 1000);
  }

  // ── Progressive indexing ───────────────────────────────────────────

  async function step(
    progress: ((p: ReindexProgress) => void) | undefined,
    opts: { budgetMs?: number | undefined; restart?: boolean | undefined }
  ): Promise<VectorProgress> {
    const kv = deps.kv();
    const budget = opts.budgetMs ?? 25_000;
    const started = Date.now();
    const deadline = started + budget;
    const run = await withLock(kv, Math.ceil(budget / 1000) + 60, async () => {
      let job = parse<Job>(await kv.get(JOB));
      if (opts.restart) {
        await ix.deleteNamespace(ns);
        await Promise.all(Array.from({ length: MAP_SHARDS }, (_, s) => kv.delete(mapKey(s))));
        await kv.delete(SYNCED);
        job = null;
      }
      if (!job) {
        job = { startedAt: new Date(now()).toISOString() };
        await kv.set(JOB, JSON.stringify(job));
      }
      const t0 = now();
      if (job.pausedUntil && job.pausedUntil > t0) return snapshot(kv, job, null);
      delete job.pausedUntil;
      // Room left in a capped index (every tenant's passages, pending ones included).
      let room = Number.POSITIVE_INFINITY;
      if (ix.capacity) {
        const info = await ix.info();
        room = ix.capacity - info.vectorCount - info.pendingVectorCount;
      }
      delete job.full;

      const source = deps.source();
      const entries = await source.list();
      const maps = await loadMap(kv);
      const inVault = new Set(entries.map((e) => e.path));
      const dirty = new Set<number>();
      let used = 0;
      let quota = await readQuota(kv);
      const left = () => dailyBudget - quota.used - used;
      let failed = 0;

      // Notes gone from the vault.
      for (let s = 0; s < MAP_SHARDS; s++) {
        for (const path of Object.keys(maps[s]!)) {
          if (inVault.has(path)) continue;
          const n = maps[s]![path]![1];
          if (n > left()) break;
          const freed = await dropNote(maps, path);
          used += freed;
          room += freed;
          dirty.add(s);
        }
      }

      const todo = entries.filter((e) => maps[shardOf(e.path, MAP_SHARDS)]![e.path]?.[0] !== e.sha);
      let cursor = 0;
      let passagesDone = 0;
      let paused = false;
      try {
        while (cursor < todo.length && Date.now() < deadline) {
          const batch = todo.slice(cursor, cursor + NOTES_PER_STEP);
          const stored = await readIndexedNotes(kv, batch);
          const missing = batch.filter((_, i) => stored[i] === null);
          const read = new Map<string, IndexedNote>();
          if (missing.length) {
            const r = await source.read(missing);
            for (const d of r.docs) read.set(d.path, indexedNoteOf(d.path, d.content));
            failed += r.failed.length;
          }
          let advanced = 0;
          for (let i = 0; i < batch.length; i++) {
            const e = batch[i]!;
            const note = stored[i] ?? read.get(e.path) ?? null;
            if (!note) {
              advanced++;
              continue;
            }
            const need = note.note.passages.length;
            if (need > left()) {
              paused = true;
              break;
            }
            const before = maps[shardOf(e.path, MAP_SHARDS)]![e.path]?.[1] ?? 0;
            if (need > room) {
              job.full = true;
              break;
            }
            used += await putNote(maps, e.path, e.sha, note);
            room += before - need;
            passagesDone += need;
            dirty.add(shardOf(e.path, MAP_SHARDS));
            advanced++;
          }
          cursor += advanced;
          // Save as we go: the screen's counts (notes, passages) move during a long step.
          if (advanced > 0) await saveShards(kv, maps, dirty);
          if (paused || job.full) break;
        }
      } catch (err) {
        await saveShards(kv, maps, dirty);
        await addQuota(kv, used);
        if (!(err instanceof VectorIndexFullError)) {
          await recordError(kv, err);
          throw err;
        }
        job.full = true;
      }
      await saveShards(kv, maps, dirty);
      await addQuota(kv, used);
      quota = await readQuota(kv);
      const secs = (Date.now() - started) / 1000;
      if (passagesDone > 0 && secs > 0) job.rate = Math.max(1, passagesDone / secs);
      const remaining = todo.length - cursor;
      if (paused) job.pausedUntil = nextUtcMidnight(now());
      if (remaining === 0) {
        delete job.lastError;
        delete job.lastErrorAt;
        await kv.set(SYNCED, String(now()));
        // The provider computes the meaning in the background: give it a moment.
        if (passagesDone > 0) await ix.settle?.();
      }
      await kv.set(JOB, JSON.stringify(job));
      return snapshot(kv, job, { entries, maps, remaining, failed, quota });
    });
    if (run === null) {
      // Another step is running: report where things stand.
      return snapshot(kv, parse<Job>(await kv.get(JOB)), null);
    }
    progress?.(run);
    return run;
  }

  async function snapshot(
    kv: KVStore,
    job: Job | null,
    known: {
      entries: SourceEntry[];
      maps: NoteMap[];
      remaining: number;
      failed: number;
      quota: Quota;
    } | null
  ): Promise<VectorProgress> {
    const maps = known?.maps ?? (await loadMap(kv));
    const quota = known?.quota ?? (await readQuota(kv));
    const { notes, passages } = countPassages(maps);
    const total = known ? known.entries.length : notes;
    const remaining = known ? known.remaining : 0;
    const avg = notes > 0 ? passages / notes : 3;
    const t = now();
    const paused = job?.pausedUntil && job.pausedUntil > t ? job.pausedUntil : undefined;
    return {
      ...(job?.full ? { full: true } : {}),
      phase: remaining === 0 && known ? "done" : "read",
      done: Math.max(0, total - remaining),
      total,
      finished: known !== null && remaining === 0,
      failed: known?.failed ?? 0,
      ...(paused ? { pausedUntil: paused } : {}),
      passages,
      etaMs: known ? eta(remaining, avg, quota, job?.rate ?? 0, t) : null,
      quota: { used: quota.used, budget: dailyBudget },
    };
  }

  // ── Search ─────────────────────────────────────────────────────────

  async function search(query: string, opts: EngineSearchOptions): Promise<EngineSearchResult> {
    const kv = deps.kv();
    const q = query.trim();
    if (!q) return { hits: [], total: 0 };
    const offset = opts.offset ?? 0;
    const topK = Math.min(MAX_TOPK, Math.max(30, (offset + opts.k) * 4));
    const filter = vectorFilter(opts.folder, opts.readPrefixes);
    const matches = await ix.query(ns, q, topK, filter);
    const folder = normalizeFolder(opts.folder);
    const zones = opts.readZones ?? null;
    // Check every hit against the table of indexed versions.
    const paths = [...new Set(matches.map((m) => m.metadata?.path).filter(Boolean) as string[])];
    const shards = [...new Set(paths.map((p) => shardOf(p, MAP_SHARDS)))];
    const maps = await loadMap(kv, shards);
    const stale: string[] = [];
    const best = new Map<string, { score: number; meta: VectorMetadata; sha: string }>();
    for (const m of matches) {
      const meta = m.metadata;
      if (!meta || typeof meta.path !== "string") continue;
      const entry = maps[shardOf(meta.path, MAP_SHARDS)]![meta.path];
      if (!entry || entry[0].slice(0, 12) !== meta.sha) {
        stale.push(m.id);
        continue;
      }
      if (!isUnderFolder(meta.path, folder)) continue;
      if (zones !== null && !zones(meta.path)) continue;
      const cur = best.get(meta.path);
      if (!cur || m.score > cur.score) best.set(meta.path, { score: m.score, meta, sha: entry[0] });
    }
    if (stale.length) {
      // fire-and-forget OK: removing vectors of old versions is housekeeping; search results already skip them
      runAfterResponse(
        AsyncResource.bind(() => ix.deleteIds(ns, stale.slice(0, 200))),
        "vault.vector.cleanup"
      );
    }
    const ranked = [...best.entries()].sort(
      (a, b) => b[1].score - a[1].score || (a[0] < b[0] ? -1 : 1)
    );
    const page = ranked.slice(offset, offset + opts.k);
    const notes = await readIndexedNotes(
      kv,
      page.map(([path, b]) => ({ path, sha: b.sha }))
    );
    const terms = queryTermsOf(q);
    const hits: EngineHit[] = page.map(([path, b], i) => {
      const n = notes[i];
      const p = n?.note.passages[b.meta.i];
      let passage: EngineHit["passage"] = null;
      if (p) {
        const win = passageWindow(p.text, terms);
        passage = { path, heading: p.heading, text: win.text, start: p.start + win.offset };
      }
      return {
        path,
        title: n?.note.title ?? path.split("/").pop()!.replace(/\.md$/i, ""),
        score: b.score,
        similarity: b.score,
        passage,
        provenance: b.meta.prov ?? "user",
        agent: b.meta.agent === 1,
      };
    });
    return { hits, total: ranked.length };
  }

  // ── Single-note maintenance (write path) ───────────────────────────

  async function guarded(fn: (kv: KVStore) => Promise<void>): Promise<void> {
    const kv = deps.kv();
    try {
      await fn(kv);
    } catch (err) {
      console.warn(`[Doggybrain] vector index update failed: ${toMsg(err)}`);
      await recordError(kv, err).catch(() => undefined);
    }
  }

  const engine: VectorEngine = {
    id: "vector",
    vectorIndex: ix,

    async index(doc: IndexDoc) {
      await guarded(async (kv) => {
        const s = shardOf(doc.path, MAP_SHARDS);
        const maps = await loadMap(kv, [s]);
        if (maps[s]![doc.path]?.[0] === doc.sha) return;
        if (ix.capacity && parse<Job>(await kv.get(JOB))?.full) return;
        const note = indexedNoteOf(doc.path, doc.content);
        const quota = await readQuota(kv);
        // Over the day's ceiling: the progressive indexing catches up tomorrow.
        if (quota.used + note.note.passages.length * 2 > dailyLimit) return;
        const used = await putNote(maps, doc.path, doc.sha, note);
        await saveShards(kv, maps, [s]);
        await addQuota(kv, used);
      });
    },

    async remove(path: string) {
      await guarded(async (kv) => {
        const s = shardOf(path, MAP_SHARDS);
        const maps = await loadMap(kv, [s]);
        const used = await dropNote(maps, path);
        if (used) {
          await saveShards(kv, maps, [s]);
          await addQuota(kv, used);
        }
      });
    },

    async move(from: string, to: string) {
      await guarded(async (kv) => {
        const sf = shardOf(from, MAP_SHARDS);
        const maps = await loadMap(kv);
        const entry = maps[sf]![from];
        if (!entry) return;
        const [stored] = await readIndexedNotes(kv, [{ path: to, sha: entry[0] }]);
        let used = await dropNote(maps, from);
        if (stored) used += await putNote(maps, to, entry[0], stored);
        await saveShards(kv, maps, [sf, shardOf(to, MAP_SHARDS)]);
        await addQuota(kv, used);
        if (!stored) await kv.delete(SYNCED);
      });
    },

    search,

    async status(opts = {}): Promise<VectorStatus> {
      const kv = deps.kv();
      const [jobRaw, syncedRaw] = await getMany(kv, [JOB, SYNCED]);
      const job = parse<Job>(jobRaw);
      const maps = await loadMap(kv);
      const quota = await readQuota(kv);
      const { notes, passages } = countPassages(maps);
      const t = now();
      const synced = Number(syncedRaw ?? 0) || 0;
      const paused = job?.pausedUntil && job.pausedUntil > t ? job.pausedUntil : undefined;
      const total = Math.max(notes, opts.totalNotes ?? notes);
      const building = !synced || notes < total;
      return {
        engine: "vector",
        state: notes === 0 && !synced ? "empty" : building ? "building" : "ready",
        ready: notes > 0,
        notes,
        passages,
        builtAt: job?.startedAt ?? null,
        syncedAt: synced ? new Date(synced).toISOString() : null,
        job: building
          ? {
              phase: "read",
              done: notes,
              total,
              finished: false,
              failed: 0,
              ...(paused ? { pausedUntil: paused } : {}),
            }
          : null,
        provider: ix.provider,
        model: ix.model,
        etaMs: building
          ? eta(total - notes, notes > 0 ? passages / notes : 3, quota, job?.rate ?? 0, t)
          : 0,
        quota: { used: quota.used, budget: dailyBudget, day: quota.day },
        lastError: job?.full
          ? "The meaning index is full: the Upstash plan holds no more passages. New and changed notes are found by keywords only until there is room (delete notes, or upgrade the Upstash plan)."
          : (job?.lastError ?? null),
        full: job?.full === true,
        capacity: ix.capacity ?? null,
      };
    },

    reindex(progress, opts = {}) {
      return step(progress, opts);
    },

    async refreshIfDue() {
      const kv = deps.kv();
      const [jobRaw, syncedRaw] = await getMany(kv, [JOB, SYNCED]);
      const job = parse<Job>(jobRaw);
      const t = now();
      if (job?.pausedUntil && job.pausedUntil > t) return false;
      const synced = Number(syncedRaw ?? 0) || 0;
      if (synced && t - synced < SYNC_INTERVAL_MS) return false;
      // fire-and-forget OK: an indexing step runs after the response; searches meanwhile use what is indexed
      // Bound to the request's context: the tenant KV and the hydrated credentials.
      runAfterResponse(
        AsyncResource.bind(async () => {
          await step(undefined, { budgetMs: 20_000 });
        }),
        "vault.vector.refresh"
      );
      return true;
    },
  };
  return engine;
}
