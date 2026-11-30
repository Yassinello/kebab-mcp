/**
 * MSR-04: Reciprocal Rank Fusion of several engines' rankings.
 *
 *   score(note) = Σ_engines weight / (K + rank)        (rank from 1)
 *
 * RRF only uses ranks, so engines whose scores are not comparable (BM25 and
 * cosine similarity) fuse without calibration. K = 60 is the usual constant
 * (Cormack et al., 2009). A note found by one engine only keeps its passage;
 * found by several, it keeps the passage of the engine that ranked it best.
 */
import type { EngineHit } from "./types";

export const RRF_K = 60;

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
