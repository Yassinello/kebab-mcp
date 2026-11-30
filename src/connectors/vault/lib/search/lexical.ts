/**
 * MSR-01 / MSR-02: the lexical search index — BM25 over every passage of
 * every note, kept by Doggybrain in its KV store (Upstash or the file KV),
 * whatever the vault's storage (KV or GitHub).
 *
 * KV layout (tenant-scoped through `getContextKVStore()`; every key starts
 * with `vsearch:` — derived data, left out of exports and backups):
 *
 *   vsearch:meta              the live index: generation id, shard count,
 *                             notes, passages, total passage length, build time
 *   vsearch:g:<gen>:t:<s>     postings shard s: { term: "gap[:tf],…" } for the
 *                             terms whose FNV-1a hash falls in s (~3 bytes per
 *                             posting, see ./postings.ts). Immutable.
 *   vsearch:g:<gen>:n:<c>     note rows c (500 per key): path, blob SHA, title,
 *                             first passage id, passage lengths, provenance,
 *                             agent flag. The row number is the note id. Immutable.
 *   vsearch:d:<sha>           the passages of a note version (heading, offset,
 *                             text), content-addressed by git blob SHA, so a
 *                             rename or an unchanged note is never re-read.
 *   vsearch:delta             the writes since the generation was built: new
 *                             rows and their postings, ids of base notes that
 *                             are gone or replaced. Folded into a new
 *                             generation ("compaction") past 200 notes / 400 KB.
 *   vsearch:job, vsearch:job:<gen>:q:<c>   a resumable reindex: its cursor and
 *                             the list of notes to read (1 000 per key).
 *   vsearch:synced, vsearch:stale          last sync with the notes; a write
 *                             whose index update failed asks for an early sync.
 *   vsearch:lock, vsearch:job-lock, vsearch:sync-lock   SET NX locks (TTL).
 *
 * A search reads 2 keys (meta + delta), the shards of its terms and the note
 * rows (both immutable per generation, cached in memory by the instance),
 * then the passages of the page's notes: 3 round trips on a cold instance,
 * 2 when warm. No GitHub call at search time.
 *
 * Values stay far below Upstash's 1 MB: shards are sized to ~32 KB on
 * average (8 to 2 048 of them), row keys to ~100 KB, a passage record is cut
 * at 900 KB (a note is indexed up to 300 000 characters), the delta is
 * compacted at 400 KB.
 *
 * Ranking: BM25 (k1 = 1.2, b = 0.75) per passage; a note scores its best
 * passage plus a fifth of its second best, times 1 + 0.3 × (share of the
 * query's IDF found in its title or path). The title is also indexed with
 * every passage. A file name alone never makes a match.
 */
import { randomBytes } from "node:crypto";
import { AsyncResource } from "node:async_hooks";
import type { KVStore } from "@/core/kv-store";
import { runAfterResponse } from "@/core/after-response";
import { toMsg } from "@/core/error-utils";
import { noteAgent, noteProvenance, type Provenance } from "../provenance";
import { baseName, isUnderFolder, normalizeFolder } from "../paths";
import { bestSnippet, foldText, queryTerms as legacyQueryTerms } from "../search-rank";
import { analyze, queryTermsOf, stemTerm } from "./analyze";
import { chunkNote, indexedText, PASSAGE_CHARS, type ChunkedNote } from "./chunk";
import { decodePostings, encodePostings, shardOf } from "./postings";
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

export const SEARCH_KEY_PREFIX = "vsearch:";
const META = "vsearch:meta";
const DELTA = "vsearch:delta";
const LOCK = "vsearch:lock";
const JOB = "vsearch:job";
const JOB_LOCK = "vsearch:job-lock";
const SYNCED = "vsearch:synced";
const STALE = "vsearch:stale";
const SYNC_LOCK = "vsearch:sync-lock";
const shardKey = (gen: string, s: number) => `vsearch:g:${gen}:t:${s}`;
const rowsKey = (gen: string, c: number) => `vsearch:g:${gen}:n:${c}`;
const vocabKey = (gen: string, c: number) => `vsearch:g:${gen}:v:${c}`;
const docKey = (sha: string) => `vsearch:d:${sha}`;
const listKey = (gen: string, c: number) => `vsearch:job:${gen}:q:${c}`;

export const BM25_K1 = 1.2;
export const BM25_B = 0.75;
const TITLE_BOOST = 0.3;
const SECOND_PASSAGE = 0.2;
const ROWS_PER_KEY = 500;
const VOCAB_PER_KEY = 4000;
/** Prefix matches ("vet" → "vétérinaire", "burn" → "burnout") count half, at most 8 per term. */
const PREFIX_WEIGHT = 0.5;
const MAX_EXPANSIONS = 8;
const MIN_PREFIX = 3;
const LIST_PER_KEY = 1000;
const SHARD_TARGET_BYTES = 32 * 1024;
const MAX_DOC_BYTES = 900_000;
export const DELTA_MAX_NOTES = 200;
export const DELTA_MAX_BYTES = 400_000;
export const SYNC_INTERVAL_MS = 60 * 60_000;
/** Above this many changed notes, a sync starts a full reindex instead. */
const SYNC_MAX_CHANGES = 300;
const SYNC_BATCH = 25;
const LOCK_TTL_S = 120;
const LOCK_WAIT_MS = 15_000;
const MGET_BATCH = 100;

// ── Stored shapes ────────────────────────────────────────────────────

interface Meta {
  v: 1;
  gen: string;
  shards: number;
  rowKeys: number;
  /** Keys of the sorted term list (prefix matching). */
  vocabKeys: number;
  notes: number;
  passages: number;
  totalLen: number;
  builtAt: string;
}

interface Row {
  /** Path, blob SHA, title. */
  p: string;
  s: string;
  t: string;
  /** First passage id; passage lengths (terms), one per passage. */
  f: number;
  d: number[];
  v?: "assistant" | "external";
  a?: 1;
}

interface Delta {
  gen: string;
  rev: number;
  nextNid: number;
  nextPid: number;
  rows: Record<string, Row>;
  /** Current delta note id of a path. */
  paths: Record<string, number>;
  /** Base note ids replaced or removed. */
  dead: number[];
  postings: Record<string, string>;
  passages: number;
  totalLen: number;
  deadPassages: number;
  deadLen: number;
  /** Passage records that may no longer be used (collected at compaction). */
  orphans: string[];
}

interface StoredDoc {
  /** Title from the content (frontmatter or `# `), null = the file name. */
  ti: string | null;
  m: string;
  v?: "assistant" | "external";
  a?: 1;
  ps: Array<[string | null, number, string]>;
}

interface Job {
  gen: string;
  phase: "list" | "read" | "finalize";
  total: number;
  cursor: number;
  done: number;
  failed: number;
  listKeys: number;
  startedAt: string;
  pausedUntil?: number;
}

interface Synced {
  at: number;
}

// ── Errors ───────────────────────────────────────────────────────────

/** The index has never been built: the caller falls back to the legacy search. */
export class SearchIndexNotReadyError extends Error {
  constructor() {
    super("The search index is not built yet");
    this.name = "SearchIndexNotReadyError";
  }
}

class IndexBusyError extends Error {
  constructor() {
    super("The search index is busy");
    this.name = "IndexBusyError";
  }
}

// ── Helpers ──────────────────────────────────────────────────────────

function parse<T>(raw: string | null | undefined): T | null {
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function parseMeta(raw: string | null | undefined): Meta | null {
  const m = parse<Meta>(raw);
  return m && m.v === 1 && typeof m.gen === "string" && m.shards > 0 ? m : null;
}

function emptyDelta(meta: Meta): Delta {
  return {
    gen: meta.gen,
    rev: 0,
    nextNid: meta.notes,
    nextPid: meta.passages,
    rows: {},
    paths: {},
    dead: [],
    postings: {},
    passages: 0,
    totalLen: 0,
    deadPassages: 0,
    deadLen: 0,
    orphans: [],
  };
}

function parseDelta(raw: string | null | undefined, meta: Meta): Delta {
  const d = parse<Delta>(raw);
  return d && d.gen === meta.gen ? d : emptyDelta(meta);
}

async function getMany(kv: KVStore, keys: readonly string[]): Promise<(string | null)[]> {
  if (keys.length === 0) return [];
  const out: (string | null)[] = [];
  for (let i = 0; i < keys.length; i += MGET_BATCH) {
    const chunk = keys.slice(i, i + MGET_BATCH);
    if (typeof kv.mget === "function") out.push(...(await kv.mget(chunk)));
    else out.push(...(await Promise.all(chunk.map((k) => kv.get(k)))));
  }
  return out;
}

async function deleteMany(kv: KVStore, keys: readonly string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 20) {
    await Promise.all(keys.slice(i, i + 20).map((k) => kv.delete(k)));
  }
}

async function setMany(kv: KVStore, entries: ReadonlyArray<[string, string]>): Promise<void> {
  for (let i = 0; i < entries.length; i += 10) {
    await Promise.all(entries.slice(i, i + 10).map(([k, v]) => kv.set(k, v)));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function newGen(): string {
  return `${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
}

function fileTitle(path: string): string {
  return baseName(path).replace(/\.md$/i, "");
}

/** First index of `sorted` whose value is >= `x`. */
function lowerBound(sorted: readonly string[], x: string): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function sum(xs: readonly number[]): number {
  let n = 0;
  for (const x of xs) n += x;
  return n;
}

/** The passage record of a note version. */
export function storedDocOf(path: string, content: string): StoredDoc {
  const c = chunkNote(path, content);
  const prov: Provenance = noteProvenance(content);
  const doc: StoredDoc = {
    ti: c.title === fileTitle(path) ? null : c.title,
    m: c.meta,
    ps: c.passages.map((p) => [p.heading, p.start, p.text]),
  };
  if (prov !== "user") doc.v = prov;
  if (noteAgent(content) !== null) doc.a = 1;
  // Stay well under the KV value limit (1 MB on Upstash).
  while (doc.ps.length > 1 && JSON.stringify(doc).length > MAX_DOC_BYTES) {
    doc.ps.length = Math.max(1, Math.floor(doc.ps.length * 0.8));
  }
  return doc;
}

function chunkedOf(path: string, doc: StoredDoc): ChunkedNote {
  return {
    title: doc.ti ?? fileTitle(path),
    meta: doc.m,
    passages: doc.ps.map(([heading, start, text]) => ({ heading, start, text })),
  };
}

/**
 * MSR-03: the passages the lexical index stored for these note versions
 * (content-addressed by blob SHA), or null when a version is not stored.
 * The vector index embeds the same passages without reading the notes again.
 */
export async function readIndexedNotes(
  kv: KVStore,
  entries: ReadonlyArray<{ path: string; sha: string }>
): Promise<Array<IndexedNote | null>> {
  const values = await getMany(
    kv,
    entries.map((e) => docKey(e.sha))
  );
  return entries.map((e, i) => {
    const doc = parse<StoredDoc>(values[i]);
    if (!doc || !Array.isArray(doc.ps)) return null;
    return {
      note: chunkedOf(e.path, doc),
      ...(doc.v ? { prov: doc.v } : {}),
      ...(doc.a ? { agent: 1 as const } : {}),
    };
  });
}

export interface IndexedNote {
  note: ChunkedNote;
  prov?: "assistant" | "external";
  agent?: 1;
}

/** A note's passages and flags, from its content (same cut as the lexical index). */
export function indexedNoteOf(path: string, content: string): IndexedNote {
  const doc = storedDocOf(path, content);
  return {
    note: chunkedOf(path, doc),
    ...(doc.v ? { prov: doc.v } : {}),
    ...(doc.a ? { agent: 1 as const } : {}),
  };
}

/** A note's row and the term frequencies of each of its passages. */
function analyzeNote(
  path: string,
  sha: string,
  doc: StoredDoc,
  firstPid: number
): { row: Row; tfs: Array<Map<string, number>> } {
  const note = chunkedOf(path, doc);
  const tfs: Array<Map<string, number>> = [];
  const d: number[] = [];
  for (let i = 0; i < note.passages.length; i++) {
    const terms = analyze(indexedText(note, i));
    const tf = new Map<string, number>();
    for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + 1);
    tfs.push(tf);
    d.push(Math.max(1, terms.length));
  }
  const row: Row = { p: path, s: sha, t: note.title, f: firstPid, d };
  if (doc.v) row.v = doc.v;
  if (doc.a) row.a = 1;
  return { row, tfs };
}

// ── In-memory caches (immutable per generation; ids are random) ─────

interface GenState {
  meta: Meta;
  rows: Row[];
  /** Passage id → note id (base passages only). */
  pidNid: Int32Array;
  pathNid: Map<string, number>;
  /** Every term of the generation, sorted. */
  vocab: string[];
}

const genCache = new Map<string, GenState>();
const shardCache = new Map<string, Record<string, string>>();
const SHARD_CACHE_MAX = 2048;

function cacheShard(key: string, value: Record<string, string>): void {
  if (shardCache.size >= SHARD_CACHE_MAX) {
    const first = shardCache.keys().next();
    if (!first.done) shardCache.delete(first.value);
  }
  shardCache.set(key, value);
}

/** Tests: forget what this instance cached (a cold start). */
export function clearSearchIndexCache(): void {
  genCache.clear();
  shardCache.clear();
}

async function loadGen(kv: KVStore, meta: Meta): Promise<GenState> {
  const cached = genCache.get(meta.gen);
  if (cached) return cached;
  const keys = Array.from({ length: meta.rowKeys }, (_, c) => rowsKey(meta.gen, c));
  const vkeys = Array.from({ length: meta.vocabKeys ?? 0 }, (_, c) => vocabKey(meta.gen, c));
  const values = await getMany(kv, [...keys, ...vkeys]);
  const rows: Row[] = [];
  for (const v of values.slice(0, keys.length)) {
    const chunk = parse<Row[]>(v);
    if (!chunk) throw new Error("Search index rows missing — reindex needed");
    rows.push(...chunk);
  }
  const vocab: string[] = [];
  for (const v of values.slice(keys.length)) vocab.push(...(parse<string[]>(v) ?? []));
  const pidNid = new Int32Array(meta.passages);
  const pathNid = new Map<string, number>();
  rows.forEach((r, nid) => {
    pathNid.set(r.p, nid);
    for (let i = 0; i < r.d.length; i++) pidNid[r.f + i] = nid;
  });
  const state: GenState = { meta, rows, pidNid, pathNid, vocab };
  if (genCache.size >= 4) {
    const first = genCache.keys().next();
    if (!first.done) genCache.delete(first.value);
  }
  genCache.set(meta.gen, state);
  return state;
}

async function loadShards(
  kv: KVStore,
  meta: Meta,
  ids: readonly number[]
): Promise<Map<number, Record<string, string>>> {
  const out = new Map<number, Record<string, string>>();
  const missing: number[] = [];
  for (const s of ids) {
    const c = shardCache.get(shardKey(meta.gen, s));
    if (c) out.set(s, c);
    else missing.push(s);
  }
  const values = await getMany(
    kv,
    missing.map((s) => shardKey(meta.gen, s))
  );
  missing.forEach((s, i) => {
    const shard = parse<Record<string, string>>(values[i]) ?? {};
    cacheShard(shardKey(meta.gen, s), shard);
    out.set(s, shard);
  });
  return out;
}

// ── The passage shown for a hit (MSR-05) ────────────────────────────

/**
 * At most PASSAGE_CHARS characters of a passage: all of it when it fits,
 * else the window holding the most query terms.
 */
export function passageWindow(
  text: string,
  terms: readonly string[]
): { text: string; offset: number } {
  if (text.length <= PASSAGE_CHARS) return { text, offset: 0 };
  const want = new Set(terms);
  const hits: number[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (want.has(stemTerm(foldText(m[0])))) hits.push(m.index);
  }
  const span = PASSAGE_CHARS - 6;
  let bestStart = 0;
  let bestCount = 0;
  let j = 0;
  for (let i = 0; i < hits.length; i++) {
    while (hits[i]! - hits[j]! > span - 40) j++;
    if (i - j + 1 > bestCount) {
      bestCount = i - j + 1;
      bestStart = hits[j]!;
    }
  }
  let start = bestCount === 0 ? 0 : Math.max(0, bestStart - 80);
  if (start > 0) {
    const space = text.lastIndexOf(" ", start);
    start = space > start - 40 ? space + 1 : start;
  }
  let end = Math.min(text.length, start + span);
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > start + span / 2) end = space;
  }
  const body = text.slice(start, end).trim();
  return {
    text: (start > 0 ? "..." : "") + body + (end < text.length ? "..." : ""),
    offset: start,
  };
}

// ── The engine ───────────────────────────────────────────────────────

export interface LexicalEngineDeps {
  kv: () => KVStore;
  source: () => NoteSource;
  now?: () => number;
}

export interface SyncReport {
  changed: number;
  removed: number;
  complete: boolean;
  /** The sync started (or continued) a full reindex instead. */
  reindex?: ReindexProgress;
}

export interface LexicalEngine extends SearchEngine {
  /**
   * A note renamed with the same content: reuses its passages, reads
   * nothing. "absent" = the source was not indexed (index `to` from its
   * content); "no-index" = nothing to maintain.
   */
  move(from: string, to: string): Promise<"moved" | "absent" | "no-index">;
  /** Compare the vault's note versions with the index and apply the differences. */
  sync(opts?: { budgetMs?: number | undefined }): Promise<SyncReport>;
  /** Start a background sync or reindex step when one is due (non-blocking). */
  refreshIfDue(): Promise<boolean>;
  /** Fold the delta into a new generation. */
  compact(): Promise<void>;
  /** Ask the next search to sync (a write could not update the index). */
  markStale(): Promise<void>;
}

/** Serialises index mutations within this process (the KV lock covers instances). */
let processChain: Promise<unknown> = Promise.resolve();

export function createLexicalEngine(deps: LexicalEngineDeps): LexicalEngine {
  const now = deps.now ?? Date.now;

  async function withIndexLock<T>(kv: KVStore, fn: () => Promise<T>): Promise<T> {
    const run = processChain.then(
      () => lockedRun(kv, fn),
      () => lockedRun(kv, fn)
    );
    processChain = run.catch(() => undefined);
    return run;
  }

  async function lockedRun<T>(kv: KVStore, fn: () => Promise<T>): Promise<T> {
    if (typeof kv.setIfNotExists !== "function") return fn();
    const token = randomBytes(8).toString("hex");
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      const r = await kv.setIfNotExists(LOCK, token, { ttlSeconds: LOCK_TTL_S });
      if (r.ok) break;
      if (Date.now() > deadline) throw new IndexBusyError();
      await sleep(40 + Math.floor(Math.random() * 60));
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

  // ── Delta edits (caller holds the index lock) ─────────────────────

  interface Live {
    meta: Meta;
    g: GenState;
    delta: Delta;
    dead: Set<number>;
  }

  async function loadLive(kv: KVStore): Promise<Live | null> {
    const [metaRaw, deltaRaw] = await getMany(kv, [META, DELTA]);
    const meta = parseMeta(metaRaw);
    if (!meta) return null;
    const g = await loadGen(kv, meta);
    const delta = parseDelta(deltaRaw, meta);
    return { meta, g, delta, dead: new Set(delta.dead) };
  }

  function currentRow(live: Live, path: string): Row | null {
    const dn = live.delta.paths[path];
    if (dn !== undefined) return live.delta.rows[String(dn)] ?? null;
    const bn = live.g.pathNid.get(path);
    if (bn === undefined || live.dead.has(bn)) return null;
    return live.g.rows[bn] ?? null;
  }

  function drop(live: Live, path: string): void {
    const { delta } = live;
    const dn = delta.paths[path];
    if (dn !== undefined) {
      const row = delta.rows[String(dn)];
      delete delta.paths[path];
      delete delta.rows[String(dn)];
      if (!row) return;
      const lo = row.f;
      const hi = row.f + row.d.length;
      for (const [term, enc] of Object.entries(delta.postings)) {
        const pairs = decodePostings(enc);
        const kept: number[] = [];
        for (let i = 0; i < pairs.length; i += 2) {
          if (pairs[i]! < lo || pairs[i]! >= hi) kept.push(pairs[i]!, pairs[i + 1]!);
        }
        if (kept.length === 0) delete delta.postings[term];
        else if (kept.length !== pairs.length) delta.postings[term] = encodePostings(kept);
      }
      delta.passages -= row.d.length;
      delta.totalLen -= sum(row.d);
      delta.orphans.push(row.s);
      return;
    }
    const bn = live.g.pathNid.get(path);
    if (bn === undefined || live.dead.has(bn)) return;
    const row = live.g.rows[bn];
    live.dead.add(bn);
    if (!row) return;
    delta.deadPassages += row.d.length;
    delta.deadLen += sum(row.d);
    delta.orphans.push(row.s);
  }

  function add(live: Live, path: string, sha: string, doc: StoredDoc): void {
    const { delta } = live;
    const nid = delta.nextNid++;
    const { row, tfs } = analyzeNote(path, sha, doc, delta.nextPid);
    delta.nextPid += row.d.length;
    tfs.forEach((tf, i) => {
      for (const [term, n] of tf) {
        const pairs = decodePostings(delta.postings[term]);
        pairs.push(row.f + i, n);
        delta.postings[term] = encodePostings(pairs);
      }
    });
    delta.rows[String(nid)] = row;
    delta.paths[path] = nid;
    delta.passages += row.d.length;
    delta.totalLen += sum(row.d);
  }

  async function saveDelta(kv: KVStore, live: Live): Promise<boolean> {
    live.delta.dead = [...live.dead];
    live.delta.rev++;
    // Orphans only matter for garbage collection; keep the list bounded.
    if (live.delta.orphans.length > 5000) live.delta.orphans = live.delta.orphans.slice(-5000);
    const json = JSON.stringify(live.delta);
    await kv.set(DELTA, json);
    return (
      Object.keys(live.delta.paths).length + live.dead.size > DELTA_MAX_NOTES ||
      json.length > DELTA_MAX_BYTES
    );
  }

  /** Apply removals and new versions; returns whether a compaction is due. */
  async function applyChanges(
    kv: KVStore,
    docs: readonly IndexDoc[],
    removals: readonly string[]
  ): Promise<{ applied: boolean; compact: boolean }> {
    // No index yet: nothing to maintain (the first build reads every note).
    if ((await kv.get(META)) === null) return { applied: false, compact: false };
    return withIndexLock(kv, async () => {
      const live = await loadLive(kv);
      if (!live) return { applied: false, compact: false };
      for (const p of removals) drop(live, p);
      const writes: Array<[string, string]> = [];
      for (const d of docs) {
        const cur = currentRow(live, d.path);
        if (cur && cur.s === d.sha) continue;
        drop(live, d.path);
        const stored = storedDocOf(d.path, d.content);
        writes.push([docKey(d.sha), JSON.stringify(stored)]);
        add(live, d.path, d.sha, stored);
      }
      await setMany(kv, writes);
      const compact = await saveDelta(kv, live);
      return { applied: true, compact };
    });
  }

  function scheduleCompaction(): void {
    // fire-and-forget OK: compaction is an optimisation; the delta stays correct meanwhile
    // Bound to the request's context: the tenant KV and the hydrated credentials.
    runAfterResponse(
      AsyncResource.bind(() => engine.compact()),
      "vault.search.compact"
    );
  }

  async function guardedWrite(fn: () => Promise<{ applied: boolean; compact: boolean }>) {
    const kv = deps.kv();
    try {
      const r = await fn();
      if (r.compact) scheduleCompaction();
    } catch (err) {
      console.warn(`[Doggybrain] search index update failed: ${toMsg(err)}`);
      await kv.set(STALE, String(now())).catch(() => undefined);
    }
  }

  // ── Building a generation ──────────────────────────────────────────

  async function buildGen(kv: KVStore, entries: readonly SourceEntry[], gen: string) {
    const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const rows: Row[] = [];
    const post = new Map<string, number[]>();
    let pid = 0;
    let totalLen = 0;
    let postings = 0;
    let failed = 0;
    for (let i = 0; i < sorted.length; i += MGET_BATCH) {
      const batch = sorted.slice(i, i + MGET_BATCH);
      const values = await getMany(
        kv,
        batch.map((e) => docKey(e.sha))
      );
      batch.forEach((e, j) => {
        const doc = parse<StoredDoc>(values[j]);
        if (!doc || !Array.isArray(doc.ps)) {
          failed++;
          return;
        }
        const { row, tfs } = analyzeNote(e.path, e.sha, doc, pid);
        tfs.forEach((tf, k) => {
          for (const [term, n] of tf) {
            let arr = post.get(term);
            if (!arr) post.set(term, (arr = []));
            arr.push(pid + k, n);
            postings++;
          }
        });
        rows.push(row);
        pid += row.d.length;
        totalLen += sum(row.d);
      });
    }
    let shards = 8;
    while (shards < 2048 && (postings * 3) / shards > SHARD_TARGET_BYTES) shards *= 2;
    const byShard: Array<Record<string, string>> = Array.from({ length: shards }, () => ({}));
    for (const [term, arr] of post) byShard[shardOf(term, shards)]![term] = encodePostings(arr);
    const writes: Array<[string, string]> = [];
    byShard.forEach((s, i) => {
      if (Object.keys(s).length > 0) writes.push([shardKey(gen, i), JSON.stringify(s)]);
    });
    const rowKeys = Math.max(1, Math.ceil(rows.length / ROWS_PER_KEY));
    for (let c = 0; c < rowKeys; c++) {
      writes.push([
        rowsKey(gen, c),
        JSON.stringify(rows.slice(c * ROWS_PER_KEY, (c + 1) * ROWS_PER_KEY)),
      ]);
    }
    const vocab = [...post.keys()].sort();
    const vocabKeys = Math.ceil(vocab.length / VOCAB_PER_KEY);
    for (let c = 0; c < vocabKeys; c++) {
      writes.push([
        vocabKey(gen, c),
        JSON.stringify(vocab.slice(c * VOCAB_PER_KEY, (c + 1) * VOCAB_PER_KEY)),
      ]);
    }
    await setMany(kv, writes);
    const meta: Meta = {
      v: 1,
      gen,
      shards,
      rowKeys,
      vocabKeys,
      notes: rows.length,
      passages: pid,
      totalLen,
      builtAt: new Date(now()).toISOString(),
    };
    return { meta, failed, shas: new Set(rows.map((r) => r.s)) };
  }

  /** Remove an old generation and the passage records nothing uses any more. */
  async function collect(kv: KVStore, old: Meta | null, oldDelta: Delta | null, live: Set<string>) {
    if (!old) return;
    const keys: string[] = [];
    for (let s = 0; s < old.shards; s++) keys.push(shardKey(old.gen, s));
    for (let c = 0; c < old.rowKeys; c++) keys.push(rowsKey(old.gen, c));
    for (let c = 0; c < (old.vocabKeys ?? 0); c++) keys.push(vocabKey(old.gen, c));
    const candidates = new Set<string>(oldDelta?.orphans ?? []);
    try {
      const g = await loadGen(kv, old);
      for (const r of g.rows) candidates.add(r.s);
    } catch {
      // silent-swallow-ok: rows already gone; only their passage records may leak.
    }
    for (const r of Object.values(oldDelta?.rows ?? {})) candidates.add(r.s);
    for (const sha of candidates) if (!live.has(sha)) keys.push(docKey(sha));
    await deleteMany(kv, keys);
    genCache.delete(old.gen);
  }

  // ── Reindex job ─────────────────────────────────────────────────────

  function progressOf(job: Job | null, finished: boolean): ReindexProgress {
    if (!job) return { phase: "done", done: 0, total: 0, finished, failed: 0 };
    return {
      phase: finished ? "done" : job.phase,
      done: job.done,
      total: job.total,
      finished,
      failed: job.failed,
      ...(job.pausedUntil ? { pausedUntil: job.pausedUntil } : {}),
    };
  }

  async function readList(kv: KVStore, job: Job, from: number, n: number): Promise<SourceEntry[]> {
    const out: SourceEntry[] = [];
    const first = Math.floor(from / LIST_PER_KEY);
    const last = Math.floor(Math.min(job.total - 1, from + n - 1) / LIST_PER_KEY);
    if (job.total === 0 || from >= job.total) return out;
    const values = await getMany(
      kv,
      Array.from({ length: last - first + 1 }, (_, i) => listKey(job.gen, first + i))
    );
    values.forEach((v, i) => {
      const chunk = parse<Array<[string, string]>>(v) ?? [];
      chunk.forEach(([path, sha], j) => {
        const idx = (first + i) * LIST_PER_KEY + j;
        if (idx >= from && idx < from + n) out.push({ path, sha });
      });
    });
    return out;
  }

  async function reindexStep(
    progress: ((p: ReindexProgress) => void) | undefined,
    opts: { budgetMs?: number | undefined; restart?: boolean | undefined }
  ): Promise<ReindexProgress> {
    const kv = deps.kv();
    const budget = opts.budgetMs ?? 40_000;
    const start = Date.now();
    const deadline = start + budget;
    const lockToken = randomBytes(8).toString("hex");
    if (typeof kv.setIfNotExists === "function") {
      const r = await kv.setIfNotExists(JOB_LOCK, lockToken, {
        ttlSeconds: Math.ceil(budget / 1000) + 60,
      });
      if (!r.ok) return progressOf(parse<Job>(await kv.get(JOB)), false);
    }
    try {
      let job = parse<Job>(await kv.get(JOB));
      if (job && opts.restart) {
        await deleteMany(
          kv,
          Array.from({ length: job.listKeys }, (_, c) => listKey(job!.gen, c))
        );
        job = null;
      }
      if (!job) {
        job = {
          gen: newGen(),
          phase: "list",
          total: 0,
          cursor: 0,
          done: 0,
          failed: 0,
          listKeys: 0,
          startedAt: new Date(now()).toISOString(),
        };
        await kv.set(JOB, JSON.stringify(job));
      }
      if (job.pausedUntil && job.pausedUntil > now()) return progressOf(job, false);
      delete job.pausedUntil;
      const source = deps.source();
      let worked = false;
      // At least one unit of work per call (a list, a batch, or the finalize).
      for (let first = true; first || Date.now() < deadline; first = false) {
        if (job.phase === "list") {
          const seen = new Set<string>();
          const entries = (await source.list()).filter(
            (e) => !seen.has(e.path) && seen.add(e.path)
          );
          const writes: Array<[string, string]> = [];
          for (let c = 0; c * LIST_PER_KEY < entries.length; c++) {
            const chunk = entries.slice(c * LIST_PER_KEY, (c + 1) * LIST_PER_KEY);
            writes.push([listKey(job.gen, c), JSON.stringify(chunk.map((e) => [e.path, e.sha]))]);
          }
          await setMany(kv, writes);
          job.listKeys = writes.length;
          job.total = entries.length;
          job.phase = "read";
        } else if (job.phase === "read") {
          if (job.cursor >= job.total) {
            job.phase = "finalize";
          } else {
            const batch = await readList(kv, job, job.cursor, source.batchSize);
            const existing = await getMany(
              kv,
              batch.map((e) => docKey(e.sha))
            );
            const toRead = batch.filter((_, i) => existing[i] === null);
            const res = toRead.length
              ? await source.read(toRead)
              : { docs: [], failed: [], skipped: [] };
            await setMany(
              kv,
              res.docs.map((d) => [docKey(d.sha), JSON.stringify(storedDocOf(d.path, d.content))])
            );
            const skipped = new Set(res.skipped.map((e) => e.path));
            let advance = batch.length;
            if (skipped.size > 0) advance = batch.findIndex((e) => skipped.has(e.path));
            job.cursor += advance;
            job.done += advance - res.failed.filter((p) => !skipped.has(p)).length;
            job.failed += res.failed.length;
            if (res.pausedUntil) {
              job.pausedUntil = res.pausedUntil;
              await kv.set(JOB, JSON.stringify(job));
              progress?.(progressOf(job, false));
              return progressOf(job, false);
            }
          }
        } else {
          // Finalize needs a fresh budget: a step that already worked leaves it to the next.
          if (worked && deadline - Date.now() < budget / 2) break;
          const entries = await readList(kv, job, 0, job.total);
          const built = await buildGen(kv, entries, job.gen);
          const old = await withIndexLock(kv, async () => {
            const [metaRaw, deltaRaw] = await getMany(kv, [META, DELTA]);
            const prev = parseMeta(metaRaw);
            const prevDelta = prev ? parseDelta(deltaRaw, prev) : null;
            await kv.set(META, JSON.stringify(built.meta));
            await kv.delete(DELTA);
            return { prev, prevDelta };
          });
          // Writes made during the build went to the old delta: sync now.
          await kv.set(STALE, String(now()));
          await collect(kv, old.prev, old.prevDelta, built.shas);
          await deleteMany(
            kv,
            Array.from({ length: job.listKeys }, (_, c) => listKey(job!.gen, c))
          );
          await kv.delete(JOB);
          job.failed += built.failed;
          const done = progressOf(job, true);
          progress?.(done);
          return done;
        }
        worked = true;
        await kv.set(JOB, JSON.stringify(job));
        progress?.(progressOf(job, false));
      }
      return progressOf(job, false);
    } finally {
      try {
        if ((await kv.get(JOB_LOCK)) === lockToken) await kv.delete(JOB_LOCK);
      } catch {
        // silent-swallow-ok: the job lock expires on its own (TTL).
      }
    }
  }

  // ── Search ─────────────────────────────────────────────────────────

  async function search(query: string, opts: EngineSearchOptions): Promise<EngineSearchResult> {
    const kv = deps.kv();
    const [metaRaw, deltaRaw] = await getMany(kv, [META, DELTA]);
    const meta = parseMeta(metaRaw);
    if (!meta) throw new SearchIndexNotReadyError();
    const terms = queryTermsOf(query);
    if (terms.length === 0) return { hits: [], total: 0 };
    const g = await loadGen(kv, meta);
    const delta = parseDelta(deltaRaw, meta);
    const dead = new Set(delta.dead);
    // Each query term matches itself, and (half weight) longer terms it prefixes.
    const deltaTerms = Object.keys(delta.postings);
    const variants = terms.map((t) => {
      const out: Array<{ term: string; w: number }> = [{ term: t, w: 1 }];
      if (t.length < MIN_PREFIX) return out;
      const seen = new Set([t]);
      const consider = (v: string) => {
        if (out.length > MAX_EXPANSIONS || seen.has(v) || !v.startsWith(t)) return;
        seen.add(v);
        out.push({ term: v, w: PREFIX_WEIGHT });
      };
      for (let i = lowerBound(g.vocab, t); i < g.vocab.length && g.vocab[i]!.startsWith(t); i++) {
        consider(g.vocab[i]!);
        if (out.length > MAX_EXPANSIONS) break;
      }
      for (const v of deltaTerms) consider(v);
      return out;
    });
    const allTerms = [...new Set(variants.flat().map((v) => v.term))];
    const shards = await loadShards(kv, meta, [
      ...new Set(allTerms.map((t) => shardOf(t, meta.shards))),
    ]);

    // Delta passages → note id.
    const deltaPid = new Map<number, number>();
    for (const [nid, row] of Object.entries(delta.rows)) {
      for (let i = 0; i < row.d.length; i++) deltaPid.set(row.f + i, Number(nid));
    }
    const rowOf = (nid: number): Row | undefined =>
      nid < meta.notes ? g.rows[nid] : delta.rows[String(nid)];
    const nidOf = (pid: number): number =>
      pid < meta.passages ? g.pidNid[pid]! : (deltaPid.get(pid) ?? -1);

    const folder = normalizeFolder(opts.folder);
    const zones = opts.readZones ?? null;
    const accepted = new Map<number, boolean>();
    const accept = (nid: number): boolean => {
      let ok = accepted.get(nid);
      if (ok === undefined) {
        const row = rowOf(nid);
        ok = !!row && isUnderFolder(row.p, folder) && (zones === null || zones(row.p));
        accepted.set(nid, ok);
      }
      return ok;
    };

    const n = Math.max(1, meta.passages - delta.deadPassages + delta.passages);
    const avgdl = Math.max(1, (meta.totalLen - delta.deadLen + delta.totalLen) / n);
    const pscore = new Map<number, number>();
    /** IDF of each query term (its exact form): weights the title boost. */
    const idf = new Map<string, number>();
    /** MSR-04: the query terms (index in `terms`) each note matches, exactly or by prefix. */
    const matched = new Map<number, Set<number>>();
    variants.forEach((vs, qi) => {
      const best = new Map<number, number>();
      for (const { term, w: weight } of vs) {
        const base = decodePostings(shards.get(shardOf(term, meta.shards))?.[term]);
        const extra = decodePostings(delta.postings[term]);
        const live: number[] = [];
        for (let i = 0; i < base.length; i += 2) {
          if (!dead.has(g.pidNid[base[i]!]!)) live.push(base[i]!, base[i + 1]!);
        }
        for (let i = 0; i < extra.length; i++) live.push(extra[i]!);
        const df = live.length / 2;
        if (df === 0) continue;
        const w = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        if (weight === 1) idf.set(terms[qi]!, w);
        for (let i = 0; i < live.length; i += 2) {
          const pid = live[i]!;
          const nid = nidOf(pid);
          if (nid < 0 || !accept(nid)) continue;
          const row = rowOf(nid)!;
          const dl = row.d[pid - row.f] ?? avgdl;
          const tf = live[i + 1]!;
          const s =
            (weight * w * tf * (BM25_K1 + 1)) /
            (tf + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / avgdl));
          if (s > (best.get(pid) ?? 0)) best.set(pid, s);
          let m = matched.get(nid);
          if (!m) matched.set(nid, (m = new Set()));
          m.add(qi);
        }
      }
      for (const [pid, s] of best) pscore.set(pid, (pscore.get(pid) ?? 0) + s);
    });

    interface NoteHit {
      nid: number;
      best: number;
      bestPid: number;
      second: number;
      score: number;
    }
    const notes = new Map<number, NoteHit>();
    for (const [pid, s] of pscore) {
      const nid = nidOf(pid);
      const h = notes.get(nid);
      if (!h) notes.set(nid, { nid, best: s, bestPid: pid, second: 0, score: 0 });
      else if (s > h.best) {
        h.second = h.best;
        h.best = s;
        h.bestPid = pid;
      } else if (s > h.second) h.second = s;
    }
    let idfSum = 0;
    for (const w of idf.values()) idfSum += w;
    // MSR-04: coverage weighs each distinct query term by its IDF; a term the
    // vault does not contain at all gets the highest IDF (it is the most
    // telling word of the question, and no note has it).
    const maxIdf = Math.log(1 + (n + 0.5) / 0.5);
    const termIdf = terms.map((t) => idf.get(t) ?? maxIdf);
    const seenTerms = new Set<string>();
    let coverageTotal = 0;
    terms.forEach((t, qi) => {
      if (seenTerms.has(t)) return;
      seenTerms.add(t);
      coverageTotal += termIdf[qi]!;
    });
    const coverageOf = (nid: number): number => {
      const m = matched.get(nid);
      if (!m || coverageTotal <= 0) return 0;
      const counted = new Set<string>();
      let got = 0;
      for (const qi of m) {
        const t = terms[qi]!;
        if (counted.has(t)) continue;
        counted.add(t);
        got += termIdf[qi]!;
      }
      return Math.min(1, got / coverageTotal);
    };
    for (const h of notes.values()) {
      const row = rowOf(h.nid)!;
      const named = analyze(`${row.t} ${row.p.replace(/\.md$/i, "")}`);
      let inName = 0;
      for (const [t, w] of idf) if (named.some((x) => x.startsWith(t))) inName += w;
      const frac = idfSum > 0 ? inName / idfSum : 0;
      h.score = (h.best + SECOND_PASSAGE * h.second) * (1 + TITLE_BOOST * frac);
    }
    const ranked = [...notes.values()].sort(
      (a, b) => b.score - a.score || (rowOf(a.nid)!.p < rowOf(b.nid)!.p ? -1 : 1)
    );
    const offset = opts.offset ?? 0;
    const page = ranked.slice(offset, offset + opts.k);

    const shas = [...new Set(page.map((h) => rowOf(h.nid)!.s))];
    const docValues = await getMany(kv, shas.map(docKey));
    const docs = new Map<string, StoredDoc | null>();
    shas.forEach((sha, i) => docs.set(sha, parse<StoredDoc>(docValues[i])));
    const legacyTerms = legacyQueryTerms(query);

    const hits: EngineHit[] = page.map((h) => {
      const row = rowOf(h.nid)!;
      const doc = docs.get(row.s);
      const ps = doc?.ps[h.bestPid - row.f];
      let passage: EngineHit["passage"] = null;
      if (ps) {
        const [heading, start, text] = ps;
        const win = passageWindow(text, terms);
        passage = {
          path: row.p,
          heading,
          text: win.text || (legacyTerms.length ? bestSnippet(text, legacyTerms) : text),
          start: start + win.offset,
        };
      }
      return {
        path: row.p,
        title: row.t,
        score: h.score,
        passage,
        provenance: row.v ?? "user",
        agent: row.a === 1,
        coverage: coverageOf(h.nid),
      };
    });
    return { hits, total: ranked.length };
  }

  // ── Sync (MSR-02) ───────────────────────────────────────────────────

  async function sync(opts: { budgetMs?: number | undefined } = {}): Promise<SyncReport> {
    const kv = deps.kv();
    const budget = opts.budgetMs ?? 25_000;
    const deadline = Date.now() + budget;
    const [metaRaw, jobRaw] = await getMany(kv, [META, JOB]);
    const meta = parseMeta(metaRaw);
    if (!meta || jobRaw !== null) {
      const reindex = await reindexStep(undefined, { budgetMs: budget });
      return { changed: 0, removed: 0, complete: false, reindex };
    }
    const source = deps.source();
    const entries = await source.list();
    const live = await loadLive(kv);
    if (!live) return { changed: 0, removed: 0, complete: false };
    const indexed = new Map<string, string>();
    live.g.rows.forEach((r, nid) => {
      if (!live.dead.has(nid)) indexed.set(r.p, r.s);
    });
    for (const r of Object.values(live.delta.rows)) indexed.set(r.p, r.s);
    const inTree = new Set<string>();
    const changed: SourceEntry[] = [];
    for (const e of entries) {
      inTree.add(e.path);
      if (indexed.get(e.path) !== e.sha) changed.push(e);
    }
    const removed = [...indexed.keys()].filter((p) => !inTree.has(p));
    if (changed.length > SYNC_MAX_CHANGES) {
      const reindex = await reindexStep(undefined, { budgetMs: budget, restart: true });
      return { changed: changed.length, removed: removed.length, complete: false, reindex };
    }
    let compact = false;
    if (removed.length > 0) compact = (await applyChanges(kv, [], removed)).compact || compact;
    let complete = true;
    for (let i = 0; i < changed.length; i += SYNC_BATCH) {
      if (Date.now() > deadline) {
        complete = false;
        break;
      }
      const res = await source.read(changed.slice(i, i + SYNC_BATCH));
      if (res.docs.length) compact = (await applyChanges(kv, res.docs, [])).compact || compact;
      if (res.pausedUntil || res.skipped.length) {
        complete = false;
        break;
      }
    }
    if (complete) await kv.set(SYNCED, JSON.stringify({ at: now() } satisfies Synced));
    if (compact) await engine.compact();
    return { changed: changed.length, removed: removed.length, complete };
  }

  const engine: LexicalEngine = {
    id: "lexical",

    async index(doc) {
      await guardedWrite(() => applyChanges(deps.kv(), [doc], []));
    },

    async remove(path) {
      await guardedWrite(() => applyChanges(deps.kv(), [], [path]));
    },

    async move(from, to) {
      const kv = deps.kv();
      let moved = false;
      if ((await kv.get(META)) === null) return "no-index";
      await guardedWrite(() =>
        withIndexLock(kv, async () => {
          const live = await loadLive(kv);
          if (!live) return { applied: false, compact: false };
          const cur = currentRow(live, from);
          const doc = cur ? parse<StoredDoc>(await kv.get(docKey(cur.s))) : null;
          if (!cur || !doc) return { applied: false, compact: false };
          drop(live, from);
          drop(live, to);
          add(live, to, cur.s, doc);
          moved = true;
          return { applied: true, compact: await saveDelta(kv, live) };
        })
      );
      return moved ? "moved" : "absent";
    },

    search,

    async status(): Promise<EngineStatus> {
      const kv = deps.kv();
      const [metaRaw, deltaRaw, jobRaw, syncedRaw] = await getMany(kv, [META, DELTA, JOB, SYNCED]);
      const meta = parseMeta(metaRaw);
      const job = parse<Job>(jobRaw);
      const synced = parse<Synced>(syncedRaw);
      let notes = 0;
      let passages = 0;
      if (meta) {
        const delta = parseDelta(deltaRaw, meta);
        notes = meta.notes - delta.dead.length + Object.keys(delta.rows).length;
        passages = meta.passages - delta.deadPassages + delta.passages;
      }
      return {
        engine: "lexical",
        state: job ? "building" : meta ? "ready" : "empty",
        ready: meta !== null,
        notes,
        passages,
        builtAt: meta?.builtAt ?? null,
        syncedAt: synced ? new Date(synced.at).toISOString() : null,
        job: job ? progressOf(job, false) : null,
      };
    },

    reindex(progress, opts = {}) {
      return reindexStep(progress, opts);
    },

    sync,

    async refreshIfDue() {
      const kv = deps.kv();
      const [metaRaw, jobRaw, syncedRaw, staleRaw] = await getMany(kv, [META, JOB, SYNCED, STALE]);
      const job = parse<Job>(jobRaw);
      const synced = parse<Synced>(syncedRaw)?.at ?? 0;
      const stale = Number(staleRaw ?? 0) || 0;
      const t = now();
      const due = job
        ? !job.pausedUntil || job.pausedUntil <= t
        : !parseMeta(metaRaw) || t - synced >= SYNC_INTERVAL_MS || stale > synced;
      if (!due) return false;
      if (typeof kv.setIfNotExists === "function") {
        const r = await kv.setIfNotExists(SYNC_LOCK, String(t), { ttlSeconds: 300 });
        if (!r.ok) return false;
      }
      // fire-and-forget OK: the sync/reindex step runs after the response; the next search sees its result
      // Bound to the request's context: the tenant KV and the hydrated credentials.
      runAfterResponse(
        AsyncResource.bind(async () => {
          try {
            await sync({ budgetMs: 25_000 });
          } finally {
            await kv.delete(SYNC_LOCK);
          }
        }),
        "vault.search.refresh"
      );
      return true;
    },

    async compact() {
      const kv = deps.kv();
      await withIndexLock(kv, async () => {
        const live = await loadLive(kv);
        if (!live) return;
        if (Object.keys(live.delta.paths).length === 0 && live.dead.size === 0) return;
        const entries: SourceEntry[] = [];
        live.g.rows.forEach((r, nid) => {
          if (!live.dead.has(nid)) entries.push({ path: r.p, sha: r.s });
        });
        for (const r of Object.values(live.delta.rows)) entries.push({ path: r.p, sha: r.s });
        const built = await buildGen(kv, entries, newGen());
        await kv.set(META, JSON.stringify(built.meta));
        await kv.delete(DELTA);
        await collect(kv, live.meta, live.delta, built.shas);
      });
    },

    async markStale() {
      await deps.kv().set(STALE, String(now()));
    },
  };
  return engine;
}
