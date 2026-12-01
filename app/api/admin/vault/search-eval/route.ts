/**
 * /api/admin/vault/search-eval — Memory spec v2 (MSR-04, MSR-08): the
 * owner measures search on his own questions from his deployed instance,
 * without a terminal.
 *
 * v0.1.34: a resumable job (`eval-job.ts`), so the screen shows progress
 * and the measure goes on when the page is closed.
 *
 *   GET  → { job: progress | null, lastEval } — progress is "question i of
 *          n" for the engine being measured, searches done / to do and an
 *          estimate; never the questions.
 *   POST { questions: [{ question, expected: path | path[] | null, lang?,
 *          kind?, category? }] } (at most 60) → starts a measure (replacing
 *          an unfinished one), runs a first step and keeps going after the
 *          response and in the background (`background.ts`).
 *   POST { action: "step" } → resumes the measure in progress (the screen
 *          calls it when the job looks stalled, e.g. after it was closed).
 *   POST { action: "cancel" } → stops it and forgets its questions.
 *
 * Engines: "keywords" and, when search by meaning is on, "keywords +
 * meaning": R@1/5/10, MRR, by category, false positives on the questions
 * without answer, latency p50/p95, a similarity threshold calibrated on
 * the negatives, and per question (in the order pasted) the rank found,
 * the similarity and the coverage. Numbers and ranks only: no note
 * content; the questions stay in the KV only while the job runs.
 *
 * Only the provider configured on this instance can be measured here (one
 * vector index); comparing providers is the bake-off script's job
 * (`npm run eval:bakeoff`). Each question costs one query to the vector
 * provider.
 *
 * Admin only; POSTs are browser-session writes (they spend the provider's quota).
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
import { getVaultSearchEngine } from "@/connectors/vault/lib/select";
import { SearchIndexNotReadyError } from "@/connectors/vault/lib/search/lexical";
import { parseEvalQuestions } from "@/connectors/vault/lib/search/evaluate";
import { readLastEval } from "@/connectors/vault/lib/search/eval-store";
import {
  cancelEvalJob,
  evalJobView,
  readEvalJob,
  startEvalJob,
  stepEvalJob,
  type EvalJobResult,
} from "@/connectors/vault/lib/search/eval-job";
import { continueInBackground, originOf } from "@/connectors/vault/lib/search/background";
import { evalRunner, jobStep } from "@/connectors/vault/lib/search/jobs";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_QUESTIONS = 60;
/** Answered before the response (then after it, in the background). */
const STEP_BUDGET_MS = 12_000;
const AFTER_BUDGET_MS = 35_000;

async function getHandler(): Promise<Response> {
  try {
    const kv = getContextKVStore();
    const job = await readEvalJob(kv);
    return Response.json(
      { ok: true, job: job ? evalJobView(job) : null, lastEval: await readLastEval(kv) },
      { headers: NO_STORE }
    );
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/vault/search-eval" });
  }
}

function answer(r: EvalJobResult | null, ctx: PipelineContext): Response {
  if (r?.view.status === "running") {
    continueInBackground({
      kv: getContextKVStore,
      task: "eval",
      origin: originOf(ctx.request),
      link: 0,
      step: jobStep("eval"),
      budgetMs: AFTER_BUDGET_MS,
    });
  }
  const done = r?.finished;
  return Response.json(
    {
      ok: true,
      job: r?.view ?? null,
      ...(done
        ? {
            questions: done.stored.questions,
            engines: done.stored.engines,
            ranks: Object.fromEntries(done.reports.map((x) => [x.engine, x.ranks])),
            minSimilarity: done.stored.minSimilarity,
            suggestedMinSimilarity: done.stored.suggestedMinSimilarity,
          }
        : {}),
    },
    { headers: NO_STORE }
  );
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let body: { questions?: unknown; action?: unknown };
  try {
    body = (await ctx.request.json()) as typeof body;
  } catch {
    body = {};
  }
  const kv = getContextKVStore();
  try {
    if (body.action === "cancel") {
      await cancelEvalJob(kv);
      return Response.json({ ok: true, job: null }, { headers: NO_STORE });
    }
    if (body.action === "step") {
      const { run } = await evalRunner();
      return answer(await stepEvalJob(kv, run, { budgetMs: STEP_BUDGET_MS }), ctx);
    }
    let questions;
    try {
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
    // The keywords index must answer (else every question would fail).
    await getVaultSearchEngine().search("index", { k: 1 });
    const { run, engines, provider, minSimilarity } = await evalRunner();
    await startEvalJob(kv, { questions, engines, provider, minSimilarity });
    return answer(await stepEvalJob(kv, run, { budgetMs: STEP_BUDGET_MS }), ctx);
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

export const GET = composeRequestPipeline(
  [rehydrateStep, authStep("admin"), hydrateCredentialsStep],
  getHandler
);
export const POST = composeRequestPipeline(
  [rehydrateStep, browserSessionStep, authStep("admin"), hydrateCredentialsStep],
  postHandler
);
