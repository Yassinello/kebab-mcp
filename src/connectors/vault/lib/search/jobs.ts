/**
 * v0.1.34: the two background jobs of Memory → Search, as steps the
 * background chain (`background.ts`), the routes and the cron share:
 *
 *   - "vector": the progressive indexing of the meaning index
 *     (`VectorEngine.reindex`);
 *   - "eval": a Measure run (`eval-job.ts`), each question with keywords
 *     only, then with keywords + meaning.
 */
import { getContextKVStore } from "@/core/request-context";
import { getVaultSearchEngine, getVaultSemantic } from "../select";
import { answerMode, answerPaths, hybridSearch } from "./hybrid";
import { minSimilarityFor } from "./semantic";
import { HYBRID_ENGINE, readEvalJob, stepEvalJob, type EvalRunner } from "./eval-job";
import type { BackgroundTask, JobStep } from "./background";

/** Searches of a Measure run: the engines as they are configured now. */
export async function evalRunner(): Promise<{
  run: EvalRunner;
  engines: string[];
  provider: string | null;
  minSimilarity: number;
}> {
  const lexical = getVaultSearchEngine();
  const semantic = await getVaultSemantic();
  const minSimilarity = minSimilarityFor(semantic.settings);
  const vector = semantic.state === "on" ? semantic.engine : null;
  const run: EvalRunner = (engine) => async (q) => {
    const r = await hybridSearch(
      { lexical, vector: engine === HYBRID_ENGINE ? vector : null, minSimilarity },
      q,
      { k: 10 }
    );
    if (engine === HYBRID_ENGINE && r.vector === "failed") {
      // A measure of "keywords + meaning" without meaning would be wrong: stop it.
      throw new Error(`Search by meaning failed: ${r.vectorError ?? "error"}`);
    }
    return {
      paths: answerPaths(r),
      mode: answerMode(r),
      relevant: r.relevant,
      similarity: r.signals.similarity,
      coverage: r.signals.coverage,
    };
  };
  return {
    run,
    engines: vector ? ["keywords", HYBRID_ENGINE] : ["keywords"],
    provider: semantic.state === "on" ? semantic.settings.provider : null,
    minSimilarity,
  };
}

const vectorStep: JobStep = async (budgetMs) => {
  const s = await getVaultSemantic();
  if (s.state !== "on") return "done";
  const p = await s.engine.reindex(undefined, { budgetMs });
  return p.finished || p.pausedUntil || p.full ? "done" : "more";
};

const evalStep: JobStep = async (budgetMs) => {
  const kv = getContextKVStore();
  const job = await readEvalJob(kv);
  if (!job || job.status !== "running") return "done";
  const { run } = await evalRunner();
  const r = await stepEvalJob(kv, run, { budgetMs });
  if (!r || r.view.status !== "running") return "done";
  return "more";
};

export function jobStep(task: BackgroundTask): JobStep {
  return task === "vector" ? vectorStep : evalStep;
}
