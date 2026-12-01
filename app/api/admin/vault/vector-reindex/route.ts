/**
 * /api/admin/vault/vector-reindex — Memory spec v2 (MSR-03, MSR-07): the
 * vector equivalent of `/api/admin/vault/reindex`.
 *
 * GET  → the vector index status: notes and passages indexed, last sync,
 *        progress, estimated time left, today's updates.
 * POST → `{ restart?: boolean }` runs one step (≤ ~15 s) of the progressive
 *        indexing: notes missing from the vector index (or changed) are
 *        embedded in batches, within the daily budget of updates (Upstash
 *        free tier: 10 000 a day). v0.1.34: when work remains, the indexing
 *        goes on on the server after the response, link after link
 *        (`background.ts`) — the page only shows the progress and can be
 *        closed. `restart: true` deletes this instance's vectors first and
 *        indexes everything again.
 *
 * 409 when search by meaning is off or not set up. Admin only; the POST is
 * a browser-session write like the other dashboard decisions.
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
import { continueInBackground, originOf } from "@/connectors/vault/lib/search/background";
import { jobStep } from "@/connectors/vault/lib/search/jobs";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
const STEP_BUDGET_MS = 15_000;

async function engineOr409() {
  const s = await getVaultSemantic();
  if (s.state === "on") return { engine: s.engine };
  return {
    response: Response.json(
      {
        ok: false,
        error: s.state === "off" ? "semantic_off" : "not_configured",
        message:
          s.state === "off"
            ? "Search by meaning is off."
            : `Search by meaning is not set up: ${s.problem}`,
      },
      { status: 409, headers: NO_STORE }
    ),
  };
}

async function getHandler(): Promise<Response> {
  try {
    const r = await engineOr409();
    if ("response" in r) return r.response;
    const lexical = await getVaultSearchEngine().status();
    const status = await r.engine.status({ totalNotes: lexical.notes });
    return Response.json({ ok: true, status }, { headers: NO_STORE });
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/vault/vector-reindex" });
  }
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let restart = false;
  try {
    const body = (await ctx.request.json()) as { restart?: unknown };
    restart = body.restart === true;
  } catch {
    // An empty body runs (or resumes) the indexing.
  }
  try {
    const r = await engineOr409();
    if ("response" in r) return r.response;
    const progress = await r.engine.reindex(undefined, { budgetMs: STEP_BUDGET_MS, restart });
    if (!progress.finished && !progress.pausedUntil && !progress.full) {
      continueInBackground({
        kv: getContextKVStore,
        task: "vector",
        origin: originOf(ctx.request),
        link: 0,
        step: jobStep("vector"),
      });
    }
    const lexical = await getVaultSearchEngine().status();
    const status = await r.engine.status({ totalNotes: lexical.notes });
    return Response.json({ ok: true, progress, status }, { headers: NO_STORE });
  } catch (err) {
    return errorResponse(err, { status: 502, route: "admin/vault/vector-reindex" });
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
