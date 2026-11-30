/**
 * MSR-07 / MSR-08: the last evaluation run from the Search screen (numbers
 * only — no question, no note content), kept so the screen can show it.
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

export interface StoredEval {
  at: string;
  questions: number;
  engines: StoredEvalEngine[];
  /** Calibrated similarity threshold for the current provider, if any. */
  suggestedMinSimilarity: number | null;
  provider: string | null;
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
