/**
 * MEM-03 — ranking facts. Pure: takes the notes' text, returns facts.
 *
 * Uses the vault's existing ranking (src/connectors/vault/lib/search-rank.ts)
 * at the level of one fact: the query's terms (stopwords dropped, accents
 * and case folded, light stemming), a term found in the subject counting
 * double (the "title" of a fact is its note's subject), one found in the
 * fact itself, its category or its tags counting once. Ties: the fact that
 * matches more terms in its own text, then the most recent.
 *
 * Shared by the `memory_recall` tool and the recall evaluation
 * (tests/evals/recall), so both measure the same thing.
 */
import { queryTerms, scoreNote, searchable, termMatches } from "@/connectors/vault/lib/search-rank";
import { noteAgent, noteProvenance } from "@/connectors/vault/lib/provenance";
import { noteSubject, parseMemoryNote, sameSubject, subjectSlug, type MemoryFact } from "./format";

export interface MemorySource {
  path: string;
  content: string;
}

export interface RecalledFact {
  id: string;
  subject: string;
  fact: string;
  category: string;
  tags: string[];
  source: string | null;
  date: string | null;
  path: string;
  /** The note was written by an unattended agent or comes from outside: framed when shown. */
  untrusted: boolean;
}

export interface RecallOptions {
  query?: string | undefined;
  subject?: string | undefined;
  k: number;
}

interface Candidate {
  fact: MemoryFact;
  recalled: RecalledFact;
  order: number;
}

export function factsOf(src: MemorySource): RecalledFact[] {
  const note = parseMemoryNote(src.content);
  const subject = noteSubject(src.path, note);
  const untrusted = noteAgent(src.content) !== null || noteProvenance(src.content) === "external";
  return note.facts.map((f) => ({
    id: f.id,
    subject,
    fact: f.text,
    category: f.category,
    tags: f.tags,
    source: f.source,
    date: f.date,
    path: src.path,
    untrusted,
  }));
}

/** The notes about a subject: same title or same slug as the file name. */
export function notesForSubject(notes: readonly MemorySource[], subject: string): MemorySource[] {
  const slug = subjectSlug(subject);
  return notes.filter((n) => {
    const base = (n.path.split("/").pop() ?? "").replace(/\.md$/i, "");
    if (subjectSlug(base) === slug) return true;
    const title = parseMemoryNote(n.content).title;
    return title !== null && sameSubject(title, subject);
  });
}

function byDateDesc(a: Candidate, b: Candidate): number {
  const da = a.recalled.date ?? "";
  const db = b.recalled.date ?? "";
  if (da !== db) return da < db ? 1 : -1;
  return a.order - b.order;
}

export function recallFacts(notes: readonly MemorySource[], opts: RecallOptions): RecalledFact[] {
  const pool = opts.subject ? notesForSubject(notes, opts.subject) : [...notes];
  const candidates: Candidate[] = [];
  let order = 0;
  for (const n of pool) {
    const note = parseMemoryNote(n.content);
    const recalled = factsOf(n);
    note.facts.forEach((fact, i) => {
      candidates.push({ fact, recalled: recalled[i]!, order: order++ });
    });
  }
  const query = (opts.query ?? "").trim();
  if (!query) {
    // A subject's facts in note order; otherwise the most recent facts.
    const list = opts.subject ? candidates : [...candidates].sort(byDateDesc);
    return list.slice(0, opts.k).map((c) => c.recalled);
  }
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const scored: { c: Candidate; score: number; own: number }[] = [];
  for (const c of candidates) {
    const title = searchable(c.recalled.subject);
    const body = searchable(
      [c.recalled.fact, c.recalled.category, c.recalled.tags.join(" "), c.fact.context].join(" ")
    );
    const { score } = scoreNote(terms, title, body);
    if (score <= 0) continue;
    const factOnly = searchable(c.recalled.fact);
    const own = terms.filter((t) => termMatches(factOnly, t)).length;
    scored.push({ c, score, own });
  }
  scored.sort((a, b) => b.score - a.score || b.own - a.own || byDateDesc(a.c, b.c));
  return scored.slice(0, opts.k).map((s) => s.c.recalled);
}

/**
 * Up to `k` facts of the same subject nearest to a text (shared terms,
 * then most recent). Used to show the owner and the agent what is already
 * known when a fact is remembered.
 */
export function nearbyFacts(
  facts: readonly RecalledFact[],
  text: string,
  k = 5,
  excludeId?: string
): RecalledFact[] {
  const terms = queryTerms(text);
  const ranked = facts
    .filter((f) => f.id !== excludeId)
    .map((f, i) => {
      const s = searchable(`${f.fact} ${f.category} ${f.tags.join(" ")}`);
      return { f, i, score: terms.filter((t) => termMatches(s, t)).length };
    });
  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      ((b.f.date ?? "") > (a.f.date ?? "") ? 1 : (b.f.date ?? "") < (a.f.date ?? "") ? -1 : 0) ||
      a.i - b.i
  );
  return ranked.slice(0, k).map((r) => r.f);
}
