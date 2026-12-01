/**
 * v0.1.34: long search jobs (the meaning index's first build, a Measure
 * run) go on on the server after the owner closes the page.
 *
 * A serverless function lives at most `maxDuration` (60 s here). So a job
 * runs as a chain of short links:
 *
 *   1. a request does a first step, answers, then keeps working after the
 *      response (`after()`, `runAfterResponse`) for a time budget;
 *   2. if work remains, it issues a one-time token (tenant KV,
 *      `vsearch:cont:<task>`, TOKEN_TTL_S) and POSTs it to its own
 *      `/api/admin/vault/continue` — that invocation answers 202 at once and
 *      does the next link after its response, and so on;
 *   3. the chain stops when the job is done, paused (daily budget, plan
 *      limit), failed, or after MAX_LINKS links (a runaway guard: ~3 h).
 *
 * The token is the only credential of the continue endpoint: random,
 * single use (deleted when claimed), and it only lets the next step of a
 * job that is already running happen. Each job keeps its own lock, so a
 * link, the open page and a search never run two steps at once. If the
 * self-call cannot get through (a protected deployment URL, a network
 * error), nothing is lost: the job resumes when the page is opened again,
 * after a search (meaning index), or from the daily cron.
 */
import { AsyncResource } from "node:async_hooks";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { KVStore } from "@/core/kv-store";
import { runAfterResponse } from "@/core/after-response";
import { toMsg } from "@/core/error-utils";

export type BackgroundTask = "vector" | "eval";
export const CONTINUE_PATH = "/api/admin/vault/continue";
export const CONTINUE_HEADER = "x-doggybrain-continue";
const TOKEN_TTL_S = 300;
export const MAX_LINKS = 250;
/** Work done by one link after its response (leaves room under maxDuration = 60 s). */
export const LINK_BUDGET_MS = 40_000;
/** A step that answered at once found the job locked by another step: wait this long. */
const LOCKED_WAIT_MS = 3_000;

const tokenKey = (task: BackgroundTask) => `vsearch:cont:${task}`;

export function isBackgroundTask(v: unknown): v is BackgroundTask {
  return v === "vector" || v === "eval";
}

/**
 * One step of a job for at most `budgetMs`. Returns "more" when work
 * remains, "done" when the job is finished, paused or failed (stop the
 * chain), "locked" when another step holds the job.
 */
export type JobStep = (budgetMs: number) => Promise<"more" | "done" | "locked">;

async function issueToken(kv: KVStore, task: BackgroundTask, link: number): Promise<string> {
  const token = randomBytes(18).toString("hex");
  await kv.set(tokenKey(task), JSON.stringify({ t: token, n: link }), TOKEN_TTL_S);
  return token;
}

/** The link number when `token` is the pending one (it is then used up), else null. */
export async function claimToken(
  kv: KVStore,
  task: BackgroundTask,
  token: string | null
): Promise<number | null> {
  if (!token) return null;
  const raw = await kv.get(tokenKey(task));
  let stored: { t?: unknown; n?: unknown } | null;
  try {
    stored = JSON.parse(raw ?? "null") as { t?: unknown; n?: unknown } | null;
  } catch {
    return null;
  }
  if (!stored || typeof stored.t !== "string") return null;
  const a = Buffer.from(stored.t);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  await kv.delete(tokenKey(task));
  return typeof stored.n === "number" ? stored.n : 0;
}

/** Ask a fresh invocation of this deployment to do link `link` (never throws). */
async function kickNext(
  kv: KVStore,
  task: BackgroundTask,
  origin: string,
  link: number
): Promise<void> {
  try {
    const token = await issueToken(kv, task, link);
    // The continue endpoint answers 202 at once and works after its response.
    await fetch(`${origin}${CONTINUE_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [CONTINUE_HEADER]: token },
      body: JSON.stringify({ task }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    console.warn(`[Doggybrain] background ${task}: next step not started (${toMsg(err)})`);
  }
}

/**
 * Work on the job for `budgetMs` (a step that finds the job locked waits
 * and tries again), then decide whether the chain goes on.
 */
export async function runLink(step: JobStep, budgetMs: number): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const left = deadline - Date.now();
    if (left < 1_000) return true;
    const t0 = Date.now();
    let r: Awaited<ReturnType<JobStep>>;
    try {
      r = await step(left);
    } catch (err) {
      console.warn(`[Doggybrain] background step failed: ${toMsg(err)}`);
      return false;
    }
    if (r === "done") return false;
    if (r === "locked" || Date.now() - t0 < 500) {
      await new Promise((res) => setTimeout(res, Math.min(LOCKED_WAIT_MS, Math.max(0, left))));
    }
  }
}

/**
 * After the response: one link of `task`, then the next one in a fresh
 * invocation when work remains (`origin`: this deployment, from the request).
 */
export function continueInBackground(o: {
  kv: () => KVStore;
  task: BackgroundTask;
  origin: string | null;
  link: number;
  step: JobStep;
  budgetMs?: number | undefined;
}): void {
  // fire-and-forget OK: the job is resumable; the page, a search or the cron picks it up if this link is lost
  // Bound to the request's context: the tenant KV and the hydrated credentials.
  runAfterResponse(
    AsyncResource.bind(async () => {
      const more = await runLink(o.step, o.budgetMs ?? LINK_BUDGET_MS);
      if (more && o.origin && o.link < MAX_LINKS) {
        await kickNext(o.kv(), o.task, o.origin, o.link + 1);
      }
    }),
    `vault.background.${o.task}`
  );
}

/** This deployment's origin, from the request that starts or continues a chain. */
export function originOf(request: Request): string | null {
  try {
    return new URL(request.url).origin;
  } catch {
    return null;
  }
}
