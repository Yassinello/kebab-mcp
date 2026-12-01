/**
 * cron-status.ts — D-07 (audit v0.1.32): scheduled jobs that work without a
 * manual secret, and whose failures show in Settings → Health.
 *
 * Vercel Cron calls each path of `vercel.json` once a day. It sends
 * `Authorization: Bearer $CRON_SECRET` only when the project defines
 * CRON_SECRET, which the Deploy button does not ask for: every call used to
 * be refused with a 503, silently.
 *
 * Without CRON_SECRET, on Vercel, a call whose user agent is Vercel Cron's
 * (`vercel-cron/…`) is now accepted as an UNSIGNED run. That header can be
 * forged, so an unsigned run is made no more useful than the schedule
 * itself:
 *   - it runs at most once per UNSIGNED_MIN_INTERVAL_SECONDS per job
 *     (a KV slot claimed with set-if-not-exists), so a forger can at most
 *     trigger the daily job a little early;
 *   - its response carries no detail (see `cronUnsigned` in the handlers).
 * With CRON_SECRET set, only the signed call is accepted, as before.
 *
 * Every run, and every refused call that comes from Vercel Cron, records
 * its outcome under `cron:last-run:<job>`; /api/admin/status exposes it and
 * the Health tab flags a failing or overdue job.
 */
import { getContextKVStore } from "./request-context";
import { getConfig } from "./config-facade";
import { toMsg } from "./error-utils";

/** The jobs of vercel.json (kept in sync by tests/core/cron-status.test.ts). */
export const CRON_JOBS = [
  { name: "health", path: "/api/cron/health", schedule: "0 8 * * *" },
  { name: "update-check", path: "/api/cron/update-check", schedule: "0 8 * * *" },
] as const;

export type CronJobName = (typeof CRON_JOBS)[number]["name"];

/** An unsigned run claims its slot for this long (20h: once a day, with slack). */
export const UNSIGNED_MIN_INTERVAL_SECONDS = 20 * 60 * 60;

/** A daily job not seen for this long is overdue. */
const OVERDUE_AFTER_MS = 36 * 60 * 60 * 1000;

const LAST_RUN_PREFIX = "cron:last-run:";
const UNSIGNED_SLOT_PREFIX = "cron:unsigned-slot:";

export interface CronRunRecord {
  at: string;
  ok: boolean;
  /** HTTP status the job answered (or was refused with). */
  status: number;
  /** Short machine reason ("ok", "unauthorized", "no-secret", a job reason…). */
  reason: string;
  /** How the call was authenticated. */
  auth: "secret" | "loopback" | "vercel-unsigned" | "refused";
}

export interface CronJobStatus {
  name: CronJobName;
  path: string;
  schedule: string;
  lastRun: CronRunRecord | null;
  /** "ok" | "failing" (last run failed) | "overdue" (no run for 36h on Vercel) | "never" */
  state: "ok" | "failing" | "overdue" | "never";
}

/** The job a cron path belongs to, or null. */
export function cronJobForPath(pathname: string): CronJobName | null {
  const job = CRON_JOBS.find((j) => pathname === j.path || pathname.startsWith(`${j.path}/`));
  return job ? job.name : null;
}

/** Vercel Cron's user agent (`vercel-cron/1.0`). Forgeable — see the header. */
export function looksLikeVercelCron(request: Request): boolean {
  return (request.headers.get("user-agent") ?? "").toLowerCase().startsWith("vercel-cron/");
}

/**
 * Claim the once-per-interval slot of an unsigned run. True when this call
 * may run the job. Fails closed when the KV has no atomic primitive.
 */
export async function claimUnsignedCronSlot(job: CronJobName): Promise<boolean> {
  const kv = getContextKVStore();
  if (typeof kv.setIfNotExists !== "function") return false;
  try {
    const res = await kv.setIfNotExists(`${UNSIGNED_SLOT_PREFIX}${job}`, new Date().toISOString(), {
      ttlSeconds: UNSIGNED_MIN_INTERVAL_SECONDS,
    });
    return res.ok;
  } catch (err) {
    console.warn(`[Doggybrain] cron slot claim failed for ${job}: ${toMsg(err)}`);
    return false;
  }
}

// Refusals are recorded at most once a minute per job and process, so a
// stream of forged calls cannot turn into a stream of KV writes.
const lastRefusalWrite = new Map<string, number>();

/** Record the outcome of a run (or of a refused Vercel Cron call). Never throws. */
export async function recordCronRun(
  job: CronJobName,
  record: Omit<CronRunRecord, "at">
): Promise<void> {
  if (record.auth === "refused") {
    const now = Date.now();
    const prev = lastRefusalWrite.get(job) ?? 0;
    if (now - prev < 60_000) return;
    lastRefusalWrite.set(job, now);
  }
  try {
    const full: CronRunRecord = { at: new Date().toISOString(), ...record };
    await getContextKVStore().set(`${LAST_RUN_PREFIX}${job}`, JSON.stringify(full));
  } catch (err) {
    // silent-swallow-ok: the status record is observability; a KV blip must not fail the job
    console.warn(`[Doggybrain] cron status write failed for ${job}: ${toMsg(err)}`);
  }
}

function parseRecord(raw: string | null): CronRunRecord | null {
  if (!raw) return null;
  // silent-swallow-ok: a malformed record reads as "never ran"
  try {
    const v = JSON.parse(raw) as Partial<CronRunRecord>;
    if (typeof v.at !== "string" || typeof v.ok !== "boolean") return null;
    return {
      at: v.at,
      ok: v.ok,
      status: typeof v.status === "number" ? v.status : 0,
      reason: typeof v.reason === "string" ? v.reason : "",
      auth: v.auth ?? "refused",
    };
  } catch {
    return null;
  }
}

/** Status of every scheduled job, for /api/admin/status (Health tab). */
export async function getCronStatuses(now = Date.now()): Promise<CronJobStatus[]> {
  const kv = getContextKVStore();
  const onVercel = getConfig("VERCEL") === "1";
  return Promise.all(
    CRON_JOBS.map(async (job) => {
      // silent-swallow-ok: unreadable status shows as "never"
      const lastRun = await kv
        .get(`${LAST_RUN_PREFIX}${job.name}`)
        .then(parseRecord)
        .catch(() => null);
      let state: CronJobStatus["state"];
      if (!lastRun) state = "never";
      else if (!lastRun.ok) state = "failing";
      else if (onVercel && now - Date.parse(lastRun.at) > OVERDUE_AFTER_MS) state = "overdue";
      else state = "ok";
      return { name: job.name, path: job.path, schedule: job.schedule, lastRun, state };
    })
  );
}
