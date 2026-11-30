/**
 * MSR-04: keywords and meaning together, and the "nothing relevant" threshold.
 *
 * Both engines rank the notes the caller may see (read zones applied by
 * each engine, MSR-06); the two rankings are fused by RRF (k = 60,
 * `fusion.ts`). Without a vector engine (search by meaning off, not
 * configured, or failing) the lexical ranking is the answer, and the
 * response says why when meaning was expected.
 *
 * Relevance (per query): the answer is relevant when
 *   - the lexical engine's best note contains at least
 *     LEXICAL_MIN_COVERAGE of the query's words, weighted by rarity (IDF), or
 *   - the vector engine's best passage has a similarity ≥ the provider's
 *     threshold (`semantic.ts`).
 * Otherwise: "Nothing relevant found." and at most WEAK_LEADS weak leads.
 *
 * Calibration of LEXICAL_MIN_COVERAGE on the CI sample (103 questions,
 * 30/11/2026): best-note coverage is 0.00–0.32 on the 8 negatives (max:
 * "What did we decide about the Kubernetes migration?" → "decide",
 * "migration" found elsewhere) and 0.13–1.00 on the positives. At 0.35 no
 * negative passes; the positives under it are cross-language questions or
 * one paraphrase, all answered at ranks 1–3, so they stay within the weak
 * leads: R@5 unchanged. See tests/evals/recall/README.md.
 */
import { fuseRrf, type FusedHit } from "./fusion";
import type { EngineSearchOptions, EngineSearchResult, SearchEngine } from "./types";

export const LEXICAL_MIN_COVERAGE = 0.35;
export const WEAK_LEADS = 3;
/** Depth of each engine's ranking before fusion. */
const FUSION_DEPTH = 50;

export type FoundBy = "keywords" | "meaning";

export interface HybridHit extends FusedHit {
  foundBy: FoundBy[];
}

export type VectorState = "off" | "on" | "failed";

export interface HybridResult {
  /** Relevant results (empty when `relevant` is false). */
  hits: HybridHit[];
  /** Relevant notes in all (not just this page). */
  total: number;
  relevant: boolean;
  /** When nothing is relevant: at most WEAK_LEADS notes, labelled as such. */
  weakLeads: HybridHit[];
  vector: VectorState;
  /** Why the vector engine failed (safe to show). */
  vectorError?: string | undefined;
  /** The two relevance signals of this query. */
  signals: { coverage: number; similarity: number | null };
}

export interface HybridOptions {
  lexical: Pick<SearchEngine, "search">;
  vector?: Pick<SearchEngine, "search"> | null | undefined;
  minSimilarity?: number | undefined;
  minCoverage?: number | undefined;
}

export async function hybridSearch(
  o: HybridOptions,
  query: string,
  opts: EngineSearchOptions
): Promise<HybridResult> {
  const offset = opts.offset ?? 0;
  const depth = Math.max(FUSION_DEPTH, offset + opts.k);
  const sub: EngineSearchOptions = { ...opts, k: depth, offset: 0 };
  let vectorError: string | undefined;
  const [lex, vec] = await Promise.all([
    o.lexical.search(query, sub),
    o.vector
      ? o.vector.search(query, sub).catch((err: unknown): EngineSearchResult | null => {
          vectorError = err instanceof Error ? err.message.slice(0, 200) : "error";
          return null;
        })
      : Promise.resolve(null),
  ]);
  const vector: VectorState = !o.vector ? "off" : vec ? "on" : "failed";
  const lists = vec ? [lex.hits, vec.hits] : [lex.hits];
  const fused: HybridHit[] = fuseRrf(lists).map((h) => ({
    ...h,
    foundBy: [
      ...(h.ranks[0] != null ? (["keywords"] as const) : []),
      ...(h.ranks[1] != null ? (["meaning"] as const) : []),
    ],
  }));
  const coverage = lex.hits[0]?.coverage ?? 0;
  const similarity = vec ? (vec.hits[0]?.similarity ?? 0) : null;
  const relevant =
    coverage >= (o.minCoverage ?? LEXICAL_MIN_COVERAGE) ||
    (similarity !== null && o.minSimilarity !== undefined && similarity >= o.minSimilarity);
  const signals = { coverage, similarity };
  if (!relevant) {
    return {
      hits: [],
      total: 0,
      relevant,
      weakLeads: fused.slice(0, WEAK_LEADS),
      vector,
      vectorError,
      signals,
    };
  }
  // Notes beyond the fusion depth (lexical total) are still counted.
  const vectorOnly = fused.filter((h) => h.ranks[0] == null).length;
  return {
    hits: fused.slice(offset, offset + opts.k),
    total: Math.max(fused.length, lex.total + vectorOnly),
    relevant,
    weakLeads: [],
    vector,
    vectorError,
    signals,
  };
}
