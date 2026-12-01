/**
 * MSR-04 / MSR-08: scoring a search engine on questions whose answer is
 * known — the bake-off script (`npm run eval:bakeoff`) and the Search
 * screen's evaluation (`/api/admin/vault/search-eval`) share this code.
 *
 * Only ranks, paths and numbers come out of it: never note content.
 *
 * Metrics on the questions that have an answer: R@1, R@5, R@10 (the
 * expected note within the first 1 / 5 / 10 notes, weak leads included,
 * or low-confidence results, since the client sees them), MRR. On the
 * questions without an answer (negatives): false positives (answers judged
 * relevant), low-confidence answers and "nothing relevant" answers. Latency: p50
 * and p95 of the search calls.
 */

export interface EvalQuestion {
  question: string;
  /** The note (or any of the notes) that answers it; null = not in the vault. */
  expected: string | string[] | null;
  lang?: string | undefined;
  /** same / paraphrase / cross / negative, or a free label (fr→en…). */
  kind?: string | undefined;
  category?: string | undefined;
}

export interface EvalAnswer {
  /** Notes in order (relevant results, or the weak leads). */
  paths: string[];
  relevant: boolean;
  /** Best vector similarity of the query (hybrid engines), for calibration. */
  similarity?: number | null | undefined;
  /** Best lexical coverage of the query. */
  coverage?: number | undefined;
  /** Below the threshold: weak leads only ("nothing") or results flagged low confidence ("low"). */
  mode?: "relevant" | "nothing" | "low" | undefined;
}

export interface EvalMetrics {
  n: number;
  r1: number;
  r5: number;
  r10: number;
  mrr: number;
}

export interface EvalReport {
  engine: string;
  overall: EvalMetrics;
  byCategory: Record<string, EvalMetrics>;
  negatives: number;
  /** Negatives answered with confidence (above the threshold). */
  falsePositives: number;
  /** Negatives answered with results flagged low confidence (keywords only). */
  lowConfidence: number;
  /** Negatives answered "Nothing relevant found." (weak leads at most). */
  nothing: number;
  latency: { p50: number; p95: number };
  /** Rank of the expected note per question (null = not in the first 10; negatives: null). */
  ranks: Array<number | null>;
  /** Per question: relevant or not, and the two signals. */
  signals: Array<{
    relevant: boolean;
    similarity: number | null;
    coverage: number | null;
    mode: EvalAnswer["mode"] | null;
  }>;
}

export function parseEvalQuestions(raw: unknown, max = 200): EvalQuestion[] {
  if (!Array.isArray(raw)) throw new Error("Expected a JSON array of questions");
  if (raw.length === 0) throw new Error("No question");
  if (raw.length > max) throw new Error(`At most ${max} questions`);
  return raw.map((q, i) => {
    const o = q as Record<string, unknown>;
    if (typeof o?.question !== "string" || !o.question.trim() || o.question.length > 500) {
      throw new Error(`Question ${i + 1}: "question" must be a non-empty string`);
    }
    const e = o.expected;
    const okExpected =
      e === null ||
      typeof e === "string" ||
      (Array.isArray(e) && e.every((x) => typeof x === "string"));
    if (!okExpected) {
      throw new Error(`Question ${i + 1}: "expected" must be a path, a list of paths, or null`);
    }
    const str = (v: unknown) => (typeof v === "string" && v.length <= 40 ? v : undefined);
    return {
      question: o.question,
      expected: e as EvalQuestion["expected"],
      lang: str(o.lang),
      kind: str(o.kind),
      category: str(o.category),
    };
  });
}

function metrics(ranks: Array<number | null>): EvalMetrics {
  const n = ranks.length;
  const at = (k: number) => ranks.filter((r) => r !== null && r <= k).length / Math.max(1, n);
  const mrr = ranks.reduce<number>((s, r) => s + (r === null ? 0 : 1 / r), 0) / Math.max(1, n);
  return { n, r1: at(1), r5: at(5), r10: at(10), mrr };
}

function percentile(xs: readonly number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

export function categoryOf(q: EvalQuestion): string {
  if (q.category) return q.category;
  if (q.expected === null) return "negative";
  return [q.kind, q.lang].filter(Boolean).join(" ") || "positive";
}

/** An answer to one question, with how long the search took (ms). */
export interface TimedAnswer extends EvalAnswer {
  ms: number;
}

/** Score answers already collected (one per question, in order). */
export function scoreAnswers(
  engine: string,
  questions: readonly EvalQuestion[],
  answers: readonly TimedAnswer[]
): EvalReport {
  const ranks: Array<number | null> = [];
  const latencies: number[] = [];
  const signals: EvalReport["signals"] = [];
  const byCat = new Map<string, Array<number | null>>();
  let negatives = 0;
  let falsePositives = 0;
  let lowConfidence = 0;
  let nothing = 0;
  const positives: Array<number | null> = [];
  questions.forEach((q, i) => {
    const a = answers[i];
    if (!a) return;
    latencies.push(a.ms);
    signals.push({
      relevant: a.relevant,
      similarity: a.similarity ?? null,
      coverage: a.coverage ?? null,
      mode: a.mode ?? null,
    });
    if (q.expected === null) {
      negatives++;
      if (a.relevant && a.paths.length > 0) falsePositives++;
      else if (a.mode === "low" && a.paths.length > 0) lowConfidence++;
      else nothing++;
      ranks.push(null);
      return;
    }
    const rank = rankOf(q, a.paths);
    ranks.push(rank);
    positives.push(rank);
    const cat = categoryOf(q);
    byCat.set(cat, [...(byCat.get(cat) ?? []), rank]);
  });
  return {
    engine,
    overall: metrics(positives),
    byCategory: Object.fromEntries([...byCat].map(([k, v]) => [k, metrics(v)])),
    negatives,
    falsePositives,
    lowConfidence,
    nothing,
    latency: { p50: percentile(latencies, 50), p95: percentile(latencies, 95) },
    ranks,
    signals,
  };
}

/** Rank (1–10) of the expected note among `paths`, null when absent (or no expected note). */
export function rankOf(q: EvalQuestion, paths: readonly string[]): number | null {
  if (q.expected === null) return null;
  const ok = Array.isArray(q.expected) ? q.expected : [q.expected];
  const idx = paths.slice(0, 10).findIndex((p) => ok.includes(p));
  return idx === -1 ? null : idx + 1;
}

export async function evaluateEngine(
  engine: string,
  questions: readonly EvalQuestion[],
  search: (q: string) => Promise<EvalAnswer>,
  clock: () => number = () => performance.now()
): Promise<EvalReport> {
  const answers: TimedAnswer[] = [];
  for (const q of questions) {
    const t0 = clock();
    const a = await search(q.question);
    answers.push({ ...a, ms: clock() - t0 });
  }
  return scoreAnswers(engine, questions, answers);
}

/**
 * MSR-04 calibration of the similarity threshold from one engine's run:
 * the lowest value (rounded up to 0.005) that lets at most `maxFalse`
 * negatives through on similarity alone. Null without negatives or
 * similarities.
 */
export function suggestMinSimilarity(
  questions: readonly EvalQuestion[],
  report: EvalReport,
  maxFalse = 0
): number | null {
  const neg = report.signals
    .filter((_, i) => questions[i]?.expected === null)
    .map((s) => s.similarity)
    .filter((x): x is number => typeof x === "number")
    .sort((a, b) => b - a);
  if (!neg.length) return null;
  const bar = neg[Math.min(maxFalse, neg.length - 1)]!;
  if (maxFalse >= neg.length) return null;
  return Math.min(0.995, Math.ceil((bar + 0.0001) * 200) / 200);
}
