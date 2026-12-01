/**
 * MSR-04: keywords and meaning together, and the "nothing relevant" gate.
 *
 * Both engines rank the notes the caller may see (read zones applied by
 * each engine, MSR-06), at note level (each note once, with its best
 * passage). The two rankings are fused by a weighted combination of their
 * normalised scores (`fuseScores`, `fusion.ts`), plus a light boost for the
 * notes the question names (`entityMatch`). Without a vector engine (search
 * by meaning off, not configured, or failing) the keywords ranking (with
 * the same boost) is the answer, and the response says why when meaning
 * was expected.
 *
 * The relevance gate (per query), v0.1.34:
 *
 *   - Meaning on and working (the vector engine answered with at least one
 *     passage — an index still empty cannot judge): MEANING DECIDES. The
 *     answer is relevant when the best passage's similarity is ≥ the
 *     provider's threshold (`minSimilarityFor`, `semantic.ts`), or — the
 *     only rescue — when the best keywords note covers at least
 *     COVERAGE_RESCUE of the question's words (IDF-weighted), i.e. the
 *     question is close to a literal quote, a code name or an exact phrase,
 *     which short-query embeddings can score low. Below both: "Nothing
 *     relevant found." and at most WEAK_LEADS weak leads ("nothing" mode).
 *   - Keywords only (meaning off, not set up, failing, or its index empty —
 *     "low" mode, unchanged): relevant when the best note covers at least
 *     LEXICAL_MIN_COVERAGE of the words; below it, the results anyway,
 *     flagged `confidence: "low"` and each `weak: true` — never an empty
 *     answer, since words alone miss cross-language questions.
 *
 * Why meaning decides: before v0.1.34 lexical coverage ≥ 0.35 alone made an
 * answer relevant, so meaning could never veto. On a real vault of about
 * 500 notes, 4 of 5 questions without an answer passed on coverage — common words ("meeting", "decide", a client's name) are found
 * in some note of any real vault. Coverage measures that the words exist,
 * not that a passage answers.
 *
 * Why COVERAGE_RESCUE = 0.8: on the CI sample (117 questions, 01/12/2026)
 * the 9 negatives have a best-note coverage of 0.00–0.25, and real
 * negatives reach 0.35 and more (they passed the old gate); 0.8 sits far
 * above both and requires four words in five (weighted by rarity) in one
 * note — a near-quote, a code name. 42 of the 108 CI positives reach it
 * (same-language questions that keywords answer reliably). It is a
 * constant, not a setting: Measure shows each question's coverage
 * (`signals`), so it can be revisited on real numbers.
 *
 * Raised to 0.85 on 01/12/2026 after the first real-vault measure
 * (30 questions, ~470 notes, built-in provider): one question without an
 * answer reached coverage 0.81 (common words of a recurring meeting) with a
 * similarity under the threshold; no answerable question needed the rescue
 * (the four above 0.8 all had similarity ≥ 0.76).
 *
 * LEXICAL_MIN_COVERAGE (0.35, keywords only) is unchanged: on the CI sample
 * best-note coverage is 0.00–0.32 on the original 8 negatives and 0.13–1.00
 * on the positives; see tests/evals/recall/README.md.
 */
import { analyze } from "./analyze";
import { fuseScores, type ScoredHit } from "./fusion";
import type { EngineHit, EngineSearchOptions, EngineSearchResult, SearchEngine } from "./types";

export const LEXICAL_MIN_COVERAGE = 0.35;
/** With meaning on: keywords coverage that makes an answer relevant on its own (a near-quote). */
export const COVERAGE_RESCUE = 0.85;
export const WEAK_LEADS = 3;
/**
 * Added to the fused score (0–1 scale) of a note whose file name or title
 * the question names in full (half for a partial match on a proper noun):
 * enough to lift a person's or a project's own page above the many meeting
 * notes that mention the same name about as often, not enough to beat a
 * note that is clearly closer in both keywords and meaning (a gap > 0.15).
 */
export const ENTITY_BOOST = 0.15;
/** Depth of each engine's ranking before fusion (notes). */
const FUSION_DEPTH = 50;
/** `foundBy` names an engine when it ranked the note within its first FOUND_BY_TOP notes. */
const FOUND_BY_TOP = 10;

export type FoundBy = "keywords" | "meaning";

export interface HybridHit extends ScoredHit {
  /**
   * The engines that found the note on their own: keywords when the note is
   * in its first 10; meaning when it is in its first 10 and close enough
   * (similarity ≥ the threshold).
   */
  foundBy: FoundBy[];
}

export type VectorState = "off" | "on" | "failed";

/** Which signal decides relevance: meaning (on and answering) or keywords alone. */
export type Gate = "meaning" | "keywords";

export interface HybridSignals {
  /** Best keywords note's coverage of the question (0–1, IDF-weighted). */
  coverage: number;
  /** Best meaning similarity (0–1), null when meaning was not searched. */
  similarity: number | null;
  /** The similarity threshold in use, null when meaning does not decide. */
  threshold: number | null;
}

export interface HybridResult {
  /** The page of fused results (whatever `relevant` says). */
  hits: HybridHit[];
  /** Notes found in all (not just this page). */
  total: number;
  relevant: boolean;
  /** The first WEAK_LEADS notes when nothing is relevant, else empty. */
  weakLeads: HybridHit[];
  vector: VectorState;
  /** Why the vector engine failed (safe to show). */
  vectorError?: string | undefined;
  gate: Gate;
  /** The relevance signals of this query (numbers only). */
  signals: HybridSignals;
}

export interface HybridOptions {
  lexical: Pick<SearchEngine, "search">;
  vector?: Pick<SearchEngine, "search"> | null | undefined;
  minSimilarity?: number | undefined;
  minCoverage?: number | undefined;
  /** Share of meaning in the fusion (default `MEANING_WEIGHT`). */
  meaningWeight?: number | undefined;
  /** Entity boost (default `ENTITY_BOOST`; 0 turns it off). */
  entityBoost?: number | undefined;
}

const DATE_OR_NUMBER = /^\d+$/;

/** The distinct name terms of a file name or title (dates and numbers dropped). */
function nameTerms(name: string): string[] {
  return [...new Set(analyze(name).filter((t) => !DATE_OR_NUMBER.test(t)))];
}

/** Terms of the words written with a capital letter in the question (names, projects). */
function properTerms(query: string): Set<string> {
  const out = new Set<string>();
  for (const w of query.match(/\p{Lu}[\p{L}\p{N}'’-]*/gu) ?? []) {
    for (const t of analyze(w)) out.add(t);
  }
  return out;
}

/**
 * How much the question names this note (0, 0.5 or 1): its file name or
 * title (first heading) in full → 1 (“Who is Margaux Lefèvre?” →
 * `people/margaux-lefevre.md`); at least half of it, through a word the
 * question capitalises → 0.5 (“What does Margaux think?”). Names of more
 * than 5 terms (sentences used as titles) never match.
 */
export function entityMatch(query: string, hit: Pick<EngineHit, "path" | "title">): number {
  const q = new Set(analyze(query));
  if (q.size === 0) return 0;
  const proper = properTerms(query);
  const file = (hit.path.split("/").pop() ?? hit.path).replace(/\.md$/i, "");
  let best = 0;
  for (const name of [file, hit.title]) {
    const terms = nameTerms(name);
    if (terms.length === 0 || terms.length > 5) continue;
    const got = terms.filter((t) => q.has(t));
    if (got.length === terms.length) return 1;
    if (got.length * 2 >= terms.length && got.some((t) => proper.has(t))) best = 0.5;
  }
  return best;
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
  const threshold = o.minSimilarity ?? null;
  const fused: HybridHit[] = fuseScores(lex.hits, vec ? vec.hits : null, {
    meaningWeight: o.meaningWeight,
    boost: (h) => (o.entityBoost ?? ENTITY_BOOST) * entityMatch(query, h),
  }).map((h) => ({
    ...h,
    foundBy: [
      ...(h.ranks[0] !== null && h.ranks[0] <= FOUND_BY_TOP ? (["keywords"] as const) : []),
      ...(h.ranks[1] !== null &&
      h.ranks[1] <= FOUND_BY_TOP &&
      (threshold === null || (h.similarity ?? 0) >= threshold)
        ? (["meaning"] as const)
        : []),
    ],
  }));
  const coverage = lex.hits[0]?.coverage ?? 0;
  const bestSim = vec ? Math.max(0, ...vec.hits.map((h) => h.similarity ?? 0)) : null;
  const gate: Gate = vec && vec.hits.length > 0 && threshold !== null ? "meaning" : "keywords";
  const relevant =
    gate === "meaning"
      ? (bestSim ?? 0) >= threshold! || coverage >= COVERAGE_RESCUE
      : coverage >= (o.minCoverage ?? LEXICAL_MIN_COVERAGE);
  // Notes beyond the fusion depth (lexical total) are still counted.
  const vectorOnly = fused.filter((h) => h.ranks[0] === null).length;
  return {
    hits: fused.slice(offset, offset + opts.k),
    total: Math.max(fused.length, lex.total + vectorOnly),
    relevant,
    weakLeads: relevant ? [] : fused.slice(0, WEAK_LEADS),
    vector,
    vectorError,
    gate,
    signals: { coverage, similarity: bestSim, threshold: gate === "meaning" ? threshold : null },
  };
}

/**
 * How the answer is given:
 *   - "relevant": the results;
 *   - "nothing": meaning decided and found nothing close — "Nothing
 *     relevant found." and the weak leads;
 *   - "low": keywords only, below the threshold — the results, flagged low
 *     confidence.
 */
export type AnswerMode = "relevant" | "nothing" | "low";

export function answerMode(r: Pick<HybridResult, "relevant" | "gate">): AnswerMode {
  if (r.relevant) return "relevant";
  return r.gate === "meaning" ? "nothing" : "low";
}

/** The notes the client sees, in order (for the evaluations). */
export function answerPaths(r: HybridResult): string[] {
  return (answerMode(r) === "nothing" ? r.weakLeads : r.hits).map((h) => h.path);
}

export const LOW_CONFIDENCE_NOTE =
  "Low confidence: no note matches most words of this question; the results below may be unrelated. If the question is in another language than the notes, try rephrasing in that language.";
