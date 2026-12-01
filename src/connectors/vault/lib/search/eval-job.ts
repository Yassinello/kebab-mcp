/**
 * MSR-08 (v0.1.34): the Measure run of Memory → Search as a resumable job.
 *
 * A measure of 30 questions with search by meaning on is 60 searches (each
 * question with keywords only, then with keywords + meaning): too long for
 * one request, and the screen used to show "Measuring…" frozen until the
 * end. Now:
 *
 *   - `startEvalJob` stores the job in the tenant KV (`vsearch:eval:job`,
 *     derived data: never exported nor restored, TTL JOB_TTL_S) and
 *     `stepEvalJob` answers questions for a time budget, saving after each
 *     one; the next step resumes where it stopped — from the screen while
 *     it is open, after the response (`after()`), or when the owner comes
 *     back to the screen. A lock (SET NX) keeps two steps apart.
 *   - `evalJobView` is what the screen shows: "Question 12 of 30" for the
 *     current engine, and an estimate from the measured pace. No question
 *     text leaves the server.
 *   - When every answer is in, the reports are computed (`scoreAnswers`),
 *     the summary and the per-question numbers (rank, similarity,
 *     coverage — never the question) are kept (`eval-store.ts`), and the
 *     job — with the questions — is deleted. The questions live in the KV
 *     only while the job runs (at most JOB_TTL_S).
 */
import { randomBytes } from "node:crypto";
import type { KVStore } from "@/core/kv-store";
import { toMsg } from "@/core/error-utils";
import {
  categoryOf,
  rankOf,
  scoreAnswers,
  suggestMinSimilarity,
  type EvalAnswer,
  type EvalQuestion,
  type EvalReport,
  type TimedAnswer,
} from "./evaluate";
import { writeLastEval, type StoredEval, type StoredQuestionRow } from "./eval-store";

export const EVAL_JOB_KEY = "vsearch:eval:job";
const EVAL_LOCK_KEY = "vsearch:eval:lock";
export const JOB_TTL_S = 2 * 3600;
/** Paths kept per answer (the metrics look at the first 10). */
const KEEP_PATHS = 10;

export const HYBRID_ENGINE = "keywords + meaning";

interface StoredAnswer extends TimedAnswer {
  paths: string[];
}

export interface EvalJob {
  id: string;
  startedAt: string;
  updatedAt: string;
  questions: EvalQuestion[];
  engines: string[];
  /** answers[engine][question], null until answered. */
  answers: Array<Array<StoredAnswer | null>>;
  provider: string | null;
  minSimilarity: number;
  status: "running" | "failed";
  error?: string | undefined;
}

export interface EvalJobView {
  id: string;
  status: "running" | "failed" | "done";
  startedAt: string;
  /** Last saved answer: the screen resumes a measure that stopped moving. */
  updatedAt: string;
  /** Searches done and to do (questions × engines). */
  done: number;
  total: number;
  questions: number;
  /** The engine being measured, and its current question (1-based). */
  engine: string | null;
  question: number;
  engines: string[];
  /** Estimated time left (ms), null until a question was answered. */
  etaMs: number | null;
  error: string | null;
}

/** Runs one question with one engine (built by the route: it knows the engines). */
export type EvalRunner = (engine: string) => (question: string) => Promise<EvalAnswer>;

function parseJob(raw: string | null): EvalJob | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as EvalJob;
    return j && Array.isArray(j.questions) && Array.isArray(j.answers) ? j : null;
  } catch {
    return null;
  }
}

export async function readEvalJob(kv: KVStore): Promise<EvalJob | null> {
  return parseJob(await kv.get(EVAL_JOB_KEY));
}

async function saveJob(kv: KVStore, job: EvalJob): Promise<void> {
  job.updatedAt = new Date().toISOString();
  await kv.set(EVAL_JOB_KEY, JSON.stringify(job), JOB_TTL_S);
}

/** The next search to run: [engine index, question index], or null when all are done. */
function nextSearch(job: EvalJob): [number, number] | null {
  for (let e = 0; e < job.engines.length; e++) {
    const i = job.answers[e]!.findIndex((a) => a === null);
    if (i !== -1) return [e, i];
  }
  return null;
}

export function evalJobView(job: EvalJob, status?: EvalJobView["status"]): EvalJobView {
  const total = job.engines.length * job.questions.length;
  const answered = job.answers.flat().filter((a): a is StoredAnswer => a !== null);
  const next = nextSearch(job);
  const avg = answered.length ? answered.reduce((s, a) => s + a.ms, 0) / answered.length : null;
  // Meaning searches are slower than keywords: estimate each engine at its own pace.
  let etaMs: number | null = null;
  if (avg !== null) {
    etaMs = 0;
    job.engines.forEach((_, e) => {
      const mine = job.answers[e]!.filter((a): a is StoredAnswer => a !== null);
      const pace = mine.length ? mine.reduce((s, a) => s + a.ms, 0) / mine.length : avg;
      etaMs! += pace * (job.questions.length - mine.length);
    });
    etaMs = Math.round(etaMs);
  }
  return {
    id: job.id,
    status: status ?? job.status,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    done: answered.length,
    total,
    questions: job.questions.length,
    engine: next ? job.engines[next[0]]! : null,
    question: next ? next[1] + 1 : job.questions.length,
    engines: job.engines,
    etaMs: next ? etaMs : 0,
    error: job.error ?? null,
  };
}

export async function startEvalJob(
  kv: KVStore,
  o: {
    questions: EvalQuestion[];
    engines: string[];
    provider: string | null;
    minSimilarity: number;
  }
): Promise<EvalJob> {
  const now = new Date().toISOString();
  const job: EvalJob = {
    id: randomBytes(6).toString("hex"),
    startedAt: now,
    updatedAt: now,
    questions: o.questions,
    engines: o.engines,
    answers: o.engines.map(() => o.questions.map(() => null)),
    provider: o.provider,
    minSimilarity: o.minSimilarity,
    status: "running",
  };
  await saveJob(kv, job);
  return job;
}

export async function cancelEvalJob(kv: KVStore): Promise<void> {
  await kv.delete(EVAL_JOB_KEY);
}

export interface EvalJobResult {
  view: EvalJobView;
  /** When the job just finished: the reports and what was stored. */
  finished?: { reports: EvalReport[]; stored: StoredEval } | undefined;
}

/** Compute and keep the result of a complete job, then delete it (and its questions). */
async function finish(kv: KVStore, job: EvalJob): Promise<EvalJobResult> {
  const reports = job.engines.map((engine, e) =>
    scoreAnswers(
      engine,
      job.questions,
      job.answers[e]!.map((a) => a!)
    )
  );
  const hybrid = reports.find((r) => r.engine === HYBRID_ENGINE);
  const perQuestion: StoredQuestionRow[] = job.questions.map((q, i) => ({
    expected: q.expected !== null,
    category: categoryOf(q),
    results: job.engines.map((_, e) => {
      const a = job.answers[e]![i]!;
      const round = (x: number | null | undefined) =>
        typeof x === "number" ? Math.round(x * 1000) / 1000 : null;
      return {
        rank: rankOf(q, a.paths),
        similarity: round(a.similarity),
        coverage: round(a.coverage),
        mode: a.mode ?? null,
        ms: Math.round(a.ms),
      };
    }),
  }));
  const stored: StoredEval = {
    at: new Date().toISOString(),
    questions: job.questions.length,
    engines: reports.map((r) => ({
      engine: r.engine,
      overall: r.overall,
      byCategory: r.byCategory,
      negatives: r.negatives,
      falsePositives: r.falsePositives,
      lowConfidence: r.lowConfidence,
      latency: { p50: Math.round(r.latency.p50), p95: Math.round(r.latency.p95) },
    })),
    suggestedMinSimilarity: hybrid ? suggestMinSimilarity(job.questions, hybrid, 0) : null,
    provider: job.provider,
    minSimilarity: job.minSimilarity,
    perQuestion,
  };
  await writeLastEval(kv, stored);
  await kv.delete(EVAL_JOB_KEY);
  return { view: evalJobView(job, "done"), finished: { reports, stored } };
}

/**
 * Answer questions for at most `budgetMs`, saving after each; finish the
 * job when every answer is in. Another step running: the job as it stands.
 */
export async function stepEvalJob(
  kv: KVStore,
  run: EvalRunner,
  opts: { budgetMs: number; now?: () => number }
): Promise<EvalJobResult | null> {
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.budgetMs;
  const token = randomBytes(8).toString("hex");
  if (typeof kv.setIfNotExists === "function") {
    const lock = await kv.setIfNotExists(EVAL_LOCK_KEY, token, {
      ttlSeconds: Math.ceil(opts.budgetMs / 1000) + 30,
    });
    if (!lock.ok) {
      const job = await readEvalJob(kv);
      return job ? { view: evalJobView(job) } : null;
    }
  }
  try {
    const job = await readEvalJob(kv);
    if (!job) return null;
    if (job.status === "failed") return { view: evalJobView(job) };
    const runners = new Map<string, (q: string) => Promise<EvalAnswer>>();
    for (;;) {
      const next = nextSearch(job);
      if (!next) return await finish(kv, job);
      if (now() >= deadline) break;
      const [e, i] = next;
      const engine = job.engines[e]!;
      let fn = runners.get(engine);
      if (!fn) runners.set(engine, (fn = run(engine)));
      const t0 = performance.now();
      try {
        const a = await fn(job.questions[i]!.question);
        job.answers[e]![i] = {
          ...a,
          paths: a.paths.slice(0, KEEP_PATHS),
          ms: performance.now() - t0,
        };
      } catch (err) {
        job.status = "failed";
        job.error = toMsg(err).slice(0, 300);
        await saveJob(kv, job);
        return { view: evalJobView(job) };
      }
      await saveJob(kv, job);
    }
    return { view: evalJobView(job) };
  } finally {
    try {
      if ((await kv.get(EVAL_LOCK_KEY)) === token) await kv.delete(EVAL_LOCK_KEY);
    } catch {
      // silent-swallow-ok: the lock expires on its own (TTL).
    }
  }
}
