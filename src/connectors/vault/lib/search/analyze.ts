/**
 * MSR-01: the text analysis of the lexical index — the same normalisation as
 * the legacy ranking (`../search-rank.ts`: accent- and case-insensitive
 * tokens, the shared FR/EN stopword list), plus a slightly deeper FR/EN
 * stemmer: BM25 compares whole terms (no substring match), so "lancement",
 * "lancer" and "lancé" must reduce to the same stem, and so must "launch",
 * "launched" and "launching".
 *
 * The stemmer is deliberately small (two steps, no dictionary): it strips a
 * plural, then one inflectional or derivational ending, and never leaves a
 * stem shorter than three letters. It is only used to compare words, never
 * shown.
 */
import { isStopword, tokenize } from "../search-rank";

/** Endings removed by step 2, longest first. */
const ENDINGS = [
  "issement",
  "atrice",
  "ement",
  "ation",
  "ateur",
  "ment",
  "ence",
  "ance",
  "able",
  "ible",
  "iste",
  "isme",
  "ique",
  "euse",
  "ing",
  "eur",
  "ite",
  "ive",
  "ied",
  "ed",
  "er",
  "ez",
  "ee",
  "e",
];

/** FR/EN light stem of a folded token. */
export function stemTerm(token: string): string {
  let t = token;
  if (t.length <= 3 || /^\d+$/.test(t)) return t;
  // Step 1: plurals ("réunions", "prices", "bureaux", "companies").
  if (t.endsWith("ies") && t.length > 4) t = `${t.slice(0, -3)}y`;
  else if (t.endsWith("eaux") && t.length > 5) t = t.slice(0, -1);
  else if ((t.endsWith("s") || t.endsWith("x")) && !t.endsWith("ss") && t.length > 4) {
    t = t.slice(0, -1);
  }
  // Step 2: one ending.
  for (const end of ENDINGS) {
    if (t.endsWith(end) && t.length - end.length >= 3) {
      const base = t.slice(0, -end.length);
      return end === "ied" ? `${base}y` : base;
    }
  }
  return t;
}

/**
 * The index terms of a text, in order (duplicates kept: their count is the
 * term frequency). Stopwords, one-letter tokens and very long tokens
 * (hashes, base64) are dropped.
 */
export function analyze(text: string): string[] {
  const out: string[] = [];
  for (const tok of tokenize(text)) {
    if (tok.length < 2 || tok.length > 40 || isStopword(tok)) continue;
    out.push(stemTerm(tok));
  }
  return out;
}

/** The distinct terms of a query (stopwords are not indexed, so they are dropped too). */
export function queryTermsOf(query: string): string[] {
  return [...new Set(analyze(query))];
}
