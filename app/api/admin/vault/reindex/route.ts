/**
 * /api/admin/vault/reindex — Memory spec v2 (MSR-01, MSR-02).
 *
 * GET  → the search index status: state (empty / building / ready), notes
 *        and passages indexed, when it was built and last synced, and the
 *        reindex in progress, if any.
 * POST → `{ restart?: boolean }` runs (or resumes) a full reindex of the
 *        vault for at most ~40 s and returns its progress. The reindex is
 *        resumable across calls (its cursor lives in the KV): call again
 *        until `progress.finished`. Idempotent: notes already read (same
 *        version) are not read again. `restart: true` drops a reindex in
 *        progress and starts over from a fresh list of the notes.
 *
 * POST `{ mode: "sync" }` → brings a built index up to date with the notes
 *        (notes changed outside Doggybrain, e.g. in Obsidian → GitHub) —
 *        or, when it is not built yet, runs one build step — for at most
 *        ~40 s, and returns the sync report and the status. The Search
 *        screen sends it when it opens (UX 2026-11).
 *
 * Admin only; the POST is a browser-session write like the other dashboard
 * decisions (no app key, same origin). Credentials saved from the dashboard
 * are hydrated so a GitHub vault configured in /config can be read.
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
import { getVaultSearchEngine } from "@/connectors/vault/lib/select";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
/** Leaves room for the response within maxDuration. */
const STEP_BUDGET_MS = 40_000;

async function getHandler(): Promise<Response> {
  try {
    const status = await getVaultSearchEngine().status();
    return Response.json({ ok: true, status }, { headers: NO_STORE });
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/vault/reindex" });
  }
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let restart = false;
  let sync = false;
  try {
    const body = (await ctx.request.json()) as { restart?: unknown; mode?: unknown };
    restart = body.restart === true;
    sync = body.mode === "sync";
  } catch {
    // An empty body resumes (or starts) the reindex.
  }
  try {
    const engine = getVaultSearchEngine();
    if (sync) {
      const report = await engine.sync({ budgetMs: STEP_BUDGET_MS });
      const status = await engine.status();
      return Response.json({ ok: true, sync: report, status }, { headers: NO_STORE });
    }
    const progress = await engine.reindex(undefined, { budgetMs: STEP_BUDGET_MS, restart });
    const status = await engine.status();
    return Response.json({ ok: true, progress, status }, { headers: NO_STORE });
  } catch (err) {
    return errorResponse(err, { status: 502, route: "admin/vault/reindex" });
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
