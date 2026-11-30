/**
 * /api/admin/vault/search-eval — Memory spec v2 (MSR-04, MSR-08): the
 * owner measures search on his own questions from his deployed instance,
 * without a terminal.
 *
 * POST { questions: [{ question, expected: path | path[] | null, lang?,
 *        kind?, category? }] } (at most 60) → for "keywords" and, when search
 * by meaning is on, "keywords + meaning": R@1/5/10, MRR, by category, false
 * positives on the questions without answer, latency p50/p95, the rank of
 * the expected note per question, and a similarity threshold calibrated on
 * the negatives. Numbers, ranks only: no note content, and the questions
 * are not stored. The summary is kept for the Search screen.
 *
 * Only the provider configured on this instance can be measured here (one
 * vector index); comparing providers is the bake-off script's job
 * (`npm run eval:bakeoff`). Each question costs one query to the vector
 * provider (Upstash free tier: 10 000 queries a day).
 *
 * Admin only; a browser-session POST (it spends the provider's quota).
 */
import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  browserSessionStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { errorResponse } from "@/core/error-response";
import { getContextKVStore } from "@/core/request-context";
import { getVaultSearchEngine, getVaultSemantic } from "@/connectors/vault/lib/select";
import { answerMode, answerPaths, hybridSearch } from "@/connectors/vault/lib/search/hybrid";
import { SearchIndexNotReadyError } from "@/connectors/vault/lib/search/lexical";
import { minSimilarityFor } from "@/connectors/vault/lib/search/semantic";
import {
  evaluateEngine,
  parseEvalQuestions,
  suggestMinSimilarity,
  type EvalReport,
} from "@/connectors/vault/lib/search/evaluate";
import { writeLastEval } from "@/connectors/vault/lib/search/eval-store";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_QUESTIONS = 60;

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let questions;
  try {
    const body = (await ctx.request.json()) as { questions?: unknown };
    questions = parseEvalQuestions(body.questions, MAX_QUESTIONS);
  } catch (err) {
    return Response.json(
      {
        ok: false,
        error: "invalid_questions",
        message: err instanceof Error ? err.message : "Invalid questions",
      },
      { status: 400, headers: NO_STORE }
    );
  }
  try {
    const lexical = getVaultSearchEngine();
    const semantic = await getVaultSemantic();
    const minSimilarity = minSimilarityFor(semantic.settings);
    const run = (vector: Parameters<typeof hybridSearch>[0]["vector"]) => async (q: string) => {
      const r = await hybridSearch({ lexical, vector, minSimilarity }, q, { k: 10 });
      return {
        paths: answerPaths(r),
        mode: answerMode(r),
        relevant: r.relevant,
        similarity: r.signals.similarity,
        coverage: r.signals.coverage,
      };
    };
    const reports: EvalReport[] = [await evaluateEngine("keywords", questions, run(null))];
    let suggested: number | null = null;
    if (semantic.state === "on") {
      const hybrid = await evaluateEngine("keywords + meaning", questions, run(semantic.engine));
      reports.push(hybrid);
      suggested = suggestMinSimilarity(questions, hybrid, 0);
    }
    const summary = reports.map((r) => ({
      engine: r.engine,
      overall: r.overall,
      byCategory: r.byCategory,
      negatives: r.negatives,
      falsePositives: r.falsePositives,
      lowConfidence: r.lowConfidence,
      latency: { p50: Math.round(r.latency.p50), p95: Math.round(r.latency.p95) },
    }));
    await writeLastEval(getContextKVStore(), {
      at: new Date().toISOString(),
      questions: questions.length,
      engines: summary,
      suggestedMinSimilarity: suggested,
      provider: semantic.state === "on" ? semantic.settings.provider : null,
    });
    return Response.json(
      {
        ok: true,
        questions: questions.length,
        engines: summary,
        ranks: Object.fromEntries(reports.map((r) => [r.engine, r.ranks])),
        minSimilarity,
        suggestedMinSimilarity: suggested,
      },
      { headers: NO_STORE }
    );
  } catch (err) {
    if (err instanceof SearchIndexNotReadyError) {
      return Response.json(
        { ok: false, error: "index_not_ready", message: "The keywords index is not built yet." },
        { status: 409, headers: NO_STORE }
      );
    }
    return errorResponse(err, { status: 500, route: "admin/vault/search-eval" });
  }
}

export const POST = composeRequestPipeline(
  [rehydrateStep, browserSessionStep, authStep("admin"), hydrateCredentialsStep],
  postHandler
);
