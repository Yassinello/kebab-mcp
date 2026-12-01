/**
 * MSR-07 / MSR-08: the last evaluation run from the Search screen (numbers
 * only — no question, no note content), kept so the screen can show it:
 * the summary per engine and, since v0.1.34, the numbers of each question
 * (in the order pasted: rank found, similarity, coverage — never its text).
 * Derived data under `vsearch:` (left out of exports and backups).
 */
import type { KVStore } from "@/core/kv-store";
import type { EvalMetrics } from "./evaluate";

const LAST_EVAL = "vsearch:eval:last";

export interface StoredEvalEngine {
  engine: string;
  overall: EvalMetrics;
  byCategory: Record<string, EvalMetrics>;
  negatives: number;
  falsePositives: number;
  /** Negatives answered with results flagged low confidence (keywords only). */
  lowConfidence?: number;
  latency: { p50: number; p95: number };
}

/** One question of the last measure: numbers only (no question text, no path). */
export interface StoredQuestionRow {
  /** The question has an answer in the notes (false: a negative). */
  expected: boolean;
  category: string;
  /** One per engine, in the order of `StoredEval.engines`. */
  results: Array<{
    /** Rank of the expected note in what the client sees (1–10), null when absent. */
    rank: number | null;
    similarity: number | null;
    coverage: number | null;
    mode: "relevant" | "nothing" | "low" | null;
    ms: number;
  }>;
}

export interface StoredEval {
  at: string;
  questions: number;
  engines: StoredEvalEngine[];
  /** Calibrated similarity threshold for the current provider, if any. */
  suggestedMinSimilarity: number | null;
  provider: string | null;
  /** The similarity threshold in use during the measure (v0.1.34). */
  minSimilarity?: number | undefined;
  /** Per question (v0.1.34). */
  perQuestion?: StoredQuestionRow[] | undefined;
}

export async function readLastEval(kv: KVStore): Promise<StoredEval | null> {
  try {
    const raw = await kv.get(LAST_EVAL);
    return raw ? (JSON.parse(raw) as StoredEval) : null;
  } catch {
    return null;
  }
}

export async function writeLastEval(kv: KVStore, e: StoredEval): Promise<void> {
  await kv.set(LAST_EVAL, JSON.stringify(e));
}
