/**
 * /api/admin/vault/continue — v0.1.34: the next link of a background job
 * of Memory → Search (the meaning index's indexing, a Measure run), called
 * by this deployment itself (`background.ts`), never by a person.
 *
 * POST { task: "vector" | "eval" } with the header `x-doggybrain-continue:
 * <token>` — the one-time token the previous link stored in the KV. A
 * wrong, used or expired token: 403. Answers 202 at once and does the work
 * after the response, then starts the next link if work remains.
 *
 * Auth: the token only (no admin session: the call comes from the server);
 * it lets the next step of a job already running happen, nothing else.
 * Admin features run in the default tenant, like the routes that start
 * the jobs.
 */
import {
  composeRequestPipeline,
  rehydrateStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { errorResponse } from "@/core/error-response";
import { getContextKVStore } from "@/core/request-context";
import {
  claimToken,
  CONTINUE_HEADER,
  continueInBackground,
  isBackgroundTask,
  originOf,
} from "@/connectors/vault/lib/search/background";
import { jobStep } from "@/connectors/vault/lib/search/jobs";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let task: unknown;
  try {
    task = ((await ctx.request.json()) as { task?: unknown }).task;
  } catch {
    task = null;
  }
  if (!isBackgroundTask(task)) {
    return Response.json({ ok: false, error: "invalid_task" }, { status: 400, headers: NO_STORE });
  }
  try {
    const link = await claimToken(
      getContextKVStore(),
      task,
      ctx.request.headers.get(CONTINUE_HEADER)
    );
    if (link === null) {
      return Response.json({ ok: false, error: "forbidden" }, { status: 403, headers: NO_STORE });
    }
    continueInBackground({
      kv: getContextKVStore,
      task,
      origin: originOf(ctx.request),
      link,
      step: jobStep(task),
    });
    return Response.json({ ok: true, task, link }, { status: 202, headers: NO_STORE });
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/vault/continue" });
  }
}

export const POST = composeRequestPipeline([rehydrateStep, hydrateCredentialsStep], postHandler);
