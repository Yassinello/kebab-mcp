/**
 * MSR-03 tests: a deterministic embedder with no network — each text is a
 * bag of its index terms (the lexical analyzer's stems), hashed into
 * `dims` buckets, square-root weighted. It has no notion of meaning or
 * language: it only lets CI exercise the vector plumbing (indexing,
 * fusion, threshold, read zones, failures) with stable numbers.
 *
 * `bilingualEmbedder()` adds a small FR/EN lexicon on top (both words of a
 * pair count as one concept): a toy stand-in for a multilingual model, so
 * the CI evaluation can exercise the fusion on cross-language questions.
 * It knows only the words listed in `TOY_LEXICON` — no real meaning.
 */
import { analyze } from "@/connectors/vault/lib/search/analyze";
import type { Embedder } from "@/connectors/vault/lib/search/embedders";

function bucket(term: string, dims: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < term.length; i++) {
    h ^= term.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % dims;
}

export function fakeEmbed(
  text: string,
  dims = 256,
  concepts?: ReadonlyMap<string, string>
): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const t of analyze(text)) v[bucket(concepts?.get(t) ?? t, dims)]! += 1;
  for (let i = 0; i < dims; i++) v[i] = Math.sqrt(v[i]!);
  return v;
}

export interface FakeEmbedder extends Embedder {
  calls: number;
  texts: number;
  /** Make the next `n` calls throw. */
  failNext(n: number): void;
}

/** FR/EN pairs (any form: they are stemmed like the index terms). */
export const TOY_LEXICON: ReadonlyArray<readonly string[]> = [
  ["billing", "facturation"],
  ["invoice", "facture"],
  ["annual", "annuelle", "annuel", "yearly"],
  ["monthly", "mensuelle", "mensuel"],
  ["discount", "remise"],
  ["commitment", "engagement"],
  ["three", "trois"],
  ["year", "ans", "an", "année"],
  ["postponed", "reporté", "postpone", "reporter"],
  ["month", "mois"],
  ["February", "février"],
  ["January", "janvier"],
  ["data", "données"],
  ["hosted", "hébergées", "hébergé", "héberger"],
  ["Frankfurt", "Francfort"],
  ["hire", "recrute", "recruter", "recrutement"],
  ["developer", "développeur"],
  ["second", "seconde"],
  ["payment", "paiement"],
  ["provider", "prestataire"],
  ["pick", "choisit", "choose", "chose", "choisir"],
  ["launch", "lancement"],
  ["decided", "décidé", "decision", "décision"],
  ["role", "rôle"],
  ["project", "projet"],
  ["owner", "responsable"],
  ["goal", "objectif"],
  ["customer", "client"],
  ["meeting", "réunion"],
  ["price", "prix"],
  ["rollout", "déploiement"],
];

/** Stem → concept of `lexicon` (the first word's stem). */
export function lexiconConcepts(
  lexicon: ReadonlyArray<readonly string[]> = TOY_LEXICON
): Map<string, string> {
  const out = new Map<string, string>();
  for (const group of lexicon) {
    const concept = `~${analyze(group[0]!)[0] ?? group[0]}`;
    for (const w of group) for (const t of analyze(w)) out.set(t, concept);
  }
  return out;
}

export function fakeEmbedder(
  dims = 256,
  opts: { concepts?: ReadonlyMap<string, string> } = {}
): FakeEmbedder {
  let failing = 0;
  const concepts = opts.concepts;
  const e: FakeEmbedder = {
    id: concepts ? `toy-bilingual:${dims}` : `fake:${dims}`,
    dims,
    batchSize: 32,
    calls: 0,
    texts: 0,
    failNext(n) {
      failing = n;
    },
    async embed(texts) {
      e.calls++;
      if (failing > 0) {
        failing--;
        throw new Error("fake embedder failure");
      }
      e.texts += texts.length;
      return texts.map((t) => fakeEmbed(t, dims, concepts));
    },
  };
  return e;
}

/** The toy multilingual embedder (bag of stems + `TOY_LEXICON`). */
export function bilingualEmbedder(dims = 256): FakeEmbedder {
  return fakeEmbedder(dims, { concepts: lexiconConcepts() });
}
