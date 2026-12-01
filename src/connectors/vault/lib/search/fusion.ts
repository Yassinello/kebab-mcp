/**
 * MSR-04: fusing the keywords and meaning rankings into one.
 *
 * Both engines answer at note level: each note once, with its best passage
 * (BM25 note score for keywords, the similarity of its closest passage for
 * meaning). The fusion works on those notes.
 *
 * `fuseScores` (what search uses, v0.1.34) — a convex combination of the
 * two engines' scores, each normalised within the query:
 *
 *   keywords(note) = bm25(note) / bm25(best note)                  (0–1]
 *   meaning(note)  = (sim(note) − sim(last)) / (sim(best) − sim(last))  [0–1]
 *   fused(note)    = (1 − w) · keywords + w · meaning + boost(note)
 *
 * A note absent from one list gets 0 for that engine. w = MEANING_WEIGHT.
 * Unlike RRF, the size of the gaps counts: a note far ahead in meaning but
 * fourth in keywords can win, and a keywords tie (twenty meeting notes that
 * all mention the same name) is broken by meaning. Bruch et al. (2023, "An
 * Analysis of Fusion Functions for Hybrid Retrieval", ACM TOIS) find such a
 * combination at least as good as RRF and less sensitive to its parameter;
 * RRF with k = 60 flattens rank 1 vs rank 5 into a 6 % difference, which is
 * why, on a real vault, "keywords + meaning" reproduced the keywords order
 * (identical R@1 and R@5 rows in Measure).
 *
 * `boost` is the light entity boost of `entityMatch` (hybrid.ts): a note
 * whose name or title is what the question names.
 *
 * `fuseRrf` (Reciprocal Rank Fusion, k = 60, Cormack et al. 2009) is kept
 * for comparison in the bake-off.
 */
import type { EngineHit } from "./types";

export const RRF_K = 60;
/**
 * Share of the meaning score in the fusion. 0.5: neither engine dominates —
 * keywords stay decisive for names, codes and exact phrases, meaning breaks
 * ties and carries the cross-language questions. On the CI sample (toy
 * bilingual embedder) 0.4–0.6 give the same R@5; see the README.
 */
export const MEANING_WEIGHT = 0.5;

export interface FusedHit extends EngineHit {
  /** Fused score; `score` holds the same value. */
  rrf: number;
  /** Rank in each input list (1-based), null when absent. */
  ranks: Array<number | null>;
}

export function fuseRrf(
  lists: ReadonlyArray<readonly EngineHit[]>,
  opts: { k?: number; weights?: readonly number[] } = {}
): FusedHit[] {
  const k = opts.k ?? RRF_K;
  const byPath = new Map<
    string,
    { hit: EngineHit; bestRank: number; rrf: number; ranks: Array<number | null> }
  >();
  lists.forEach((list, li) => {
    const w = opts.weights?.[li] ?? 1;
    const seen = new Set<string>();
    list.forEach((hit, i) => {
      if (seen.has(hit.path)) return;
      seen.add(hit.path);
      const rank = i + 1;
      let entry = byPath.get(hit.path);
      if (!entry) {
        entry = { hit, bestRank: rank, rrf: 0, ranks: lists.map(() => null) };
        byPath.set(hit.path, entry);
      } else if (rank < entry.bestRank || (!entry.hit.passage && hit.passage)) {
        entry.hit = hit;
        entry.bestRank = Math.min(rank, entry.bestRank);
      }
      entry.rrf += w / (k + rank);
      entry.ranks[li] = rank;
    });
  });
  return [...byPath.values()]
    .sort((a, b) => b.rrf - a.rrf || a.bestRank - b.bestRank || (a.hit.path < b.hit.path ? -1 : 1))
    .map((e) => ({ ...e.hit, score: e.rrf, rrf: e.rrf, ranks: e.ranks }));
}

export interface ScoredHit extends EngineHit {
  /** Fused score (`score` holds the same value). */
  fused: number;
  /** Rank in the keywords and meaning lists (1-based), null when absent. */
  ranks: [keywords: number | null, meaning: number | null];
  /** Normalised contribution of each engine (0–1), null when absent, and the boost. */
  parts: { keywords: number | null; meaning: number | null; boost: number };
  /** Keywords coverage of the note (0–1), when the keywords engine found it. */
  coverage?: number | undefined;
  /** Meaning similarity of the note's best passage, when the meaning engine found it. */
  similarity?: number | undefined;
}

/** One entry per path, best first (an engine's list is already note-level; this guards it). */
function uniqueByPath(list: readonly EngineHit[]): EngineHit[] {
  const seen = new Set<string>();
  return list.filter((h) => (seen.has(h.path) ? false : (seen.add(h.path), true)));
}

export function fuseScores(
  keywords: readonly EngineHit[],
  meaning: readonly EngineHit[] | null,
  opts: { meaningWeight?: number | undefined; boost?: ((h: EngineHit) => number) | undefined } = {}
): ScoredHit[] {
  const w = meaning && meaning.length ? (opts.meaningWeight ?? MEANING_WEIGHT) : 0;
  const lex = uniqueByPath(keywords);
  const vec = uniqueByPath(meaning ?? []);
  const maxLex = Math.max(0, ...lex.map((h) => h.score));
  const sims = vec.map((h) => h.similarity ?? h.score);
  const top = sims.length ? Math.max(...sims) : 0;
  const low = sims.length ? Math.min(...sims) : 0;
  const byPath = new Map<string, ScoredHit>();
  const entry = (h: EngineHit): ScoredHit => {
    let e = byPath.get(h.path);
    if (!e) {
      e = {
        ...h,
        fused: 0,
        ranks: [null, null],
        parts: { keywords: null, meaning: null, boost: 0 },
        coverage: undefined,
        similarity: undefined,
      };
      byPath.set(h.path, e);
    }
    return e;
  };
  lex.forEach((h, i) => {
    const e = entry(h);
    e.ranks[0] = i + 1;
    e.parts.keywords = maxLex > 0 ? h.score / maxLex : 1;
    e.coverage = h.coverage;
  });
  vec.forEach((h, i) => {
    const e = entry(h);
    const sim = sims[i]!;
    e.ranks[1] = i + 1;
    e.parts.meaning = top > low ? (sim - low) / (top - low) : 1;
    e.similarity = sim;
    // The passage of the engine that sees the note best.
    if (!e.passage || (e.parts.meaning ?? 0) * w > (e.parts.keywords ?? 0) * (1 - w)) {
      if (h.passage) e.passage = h.passage;
    }
  });
  for (const e of byPath.values()) {
    e.parts.boost = opts.boost ? opts.boost(e) : 0;
    e.fused = (1 - w) * (e.parts.keywords ?? 0) + w * (e.parts.meaning ?? 0) + e.parts.boost;
    e.score = e.fused;
  }
  const best = (e: ScoredHit) => Math.min(e.ranks[0] ?? Infinity, e.ranks[1] ?? Infinity);
  return [...byPath.values()].sort(
    (a, b) => b.fused - a.fused || best(a) - best(b) || (a.path < b.path ? -1 : 1)
  );
}
