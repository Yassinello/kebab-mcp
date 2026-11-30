/**
 * Memory spec v2, lot 1 — the search engine contract.
 *
 * Every engine indexes the same passages (`./chunk.ts`) of the same notes
 * and answers a query with notes ranked best first, each with its best
 * passage. The lexical index (MSR-01, `./lexical.ts`) is the first engine;
 * a vector engine (MSR-03: Upstash Vector, Workers AI bge-m3, …) implements
 * the same interface and the two rankings are fused with RRF (`./fusion.ts`,
 * MSR-04).
 *
 * Engines are derived data: everything they store can be erased and rebuilt
 * from the notes (`reindex`). They never decide what a caller may see: the
 * caller's read zones are passed in (`readZones`) and applied BEFORE ranking
 * and counting, so a note outside them is never returned nor counted
 * (MSR-06).
 */
import type { Provenance } from "../provenance";

/** A piece of a note: what engines index and what search returns (MSR-05). */
export interface Passage {
  path: string;
  /** Innermost heading in effect where the passage starts, or null. */
  heading: string | null;
  /** The passage text (at most PASSAGE_CHARS characters when returned by a search). */
  text: string;
  /** Offset of the passage in the note. */
  start: number;
}

/** A note to index: its current content and version (git blob SHA). */
export interface IndexDoc {
  path: string;
  sha: string;
  content: string;
}

/** Which notes a caller may see (Profiles v3 read zones, `Agents/` rule). */
export type PathFilter = (path: string) => boolean;

export interface EngineSearchOptions {
  /** Results wanted (after `offset`). */
  k: number;
  /** Results skipped first (pagination). Default 0. */
  offset?: number | undefined;
  /** Only notes under this folder (vault-relative, trailing slash optional). */
  folder?: string | undefined;
  /** Only notes this predicate accepts; null/undefined = every note. */
  readZones?: PathFilter | null | undefined;
  /**
   * The folders `readZones` allows (trailing slash), when it is a read zone:
   * a pre-filter for engines that filter on metadata. `readZones` stays the rule.
   */
  readPrefixes?: readonly string[] | null | undefined;
}

export interface EngineHit {
  path: string;
  title: string;
  /** Engine-specific score (only comparable within one engine and one query). */
  score: number;
  /** Best passage of the note for the query (null when the engine has none). */
  passage: Passage | null;
  provenance: Provenance;
  /** The note was written by an unattended agent (`agent:` frontmatter). */
  agent: boolean;
  /**
   * MSR-04, lexical engine: the share (0–1) of the query's words the note
   * contains, each word weighted by its rarity (IDF). A relevance signal
   * comparable across queries, unlike the BM25 score.
   */
  coverage?: number | undefined;
  /**
   * MSR-04, vector engine: the similarity (0–1, higher is closer) of the
   * note's best passage to the query, as the vector store reports it.
   */
  similarity?: number | undefined;
}

export interface EngineSearchResult {
  hits: EngineHit[];
  /** Matching notes the caller may see (not just this page). */
  total: number;
}

export type EngineState = "empty" | "building" | "ready";

export interface ReindexProgress {
  phase: "list" | "read" | "finalize" | "done";
  /** Notes read (or found already read) so far. */
  done: number;
  /** Notes to index (known once the list is read). */
  total: number;
  /** The whole reindex is finished and the new index is live. */
  finished: boolean;
  /** Rate limit reached: the next step should not run before this time (ms). */
  pausedUntil?: number | undefined;
  failed: number;
}

export interface EngineStatus {
  engine: string;
  state: EngineState;
  /** The index can answer searches (it may be rebuilding in the background). */
  ready: boolean;
  notes: number;
  passages: number;
  /** When the live index was built (ISO), and last synced with the notes. */
  builtAt: string | null;
  syncedAt: string | null;
  /** A reindex in progress. */
  job: ReindexProgress | null;
}

export interface SearchEngine {
  readonly id: string;
  /** Index (or re-index) one note. A no-op while the engine has no index. */
  index(doc: IndexDoc): Promise<void>;
  /** Forget one note. */
  remove(path: string): Promise<void>;
  search(query: string, opts: EngineSearchOptions): Promise<EngineSearchResult>;
  status(): Promise<EngineStatus>;
  /**
   * Run (or resume) a full reindex for at most a time budget. Resumable
   * across invocations: call again until `finished`.
   */
  reindex(
    progress?: (p: ReindexProgress) => void,
    opts?: { budgetMs?: number | undefined; restart?: boolean | undefined }
  ): Promise<ReindexProgress>;
}
