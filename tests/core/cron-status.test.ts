/**
 * D-07 (audit v0.1.32): Vercel crons without CRON_SECRET, and their status
 * in Settings → Health.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => mem.kv,
}));

const { authStep } = await import("@/core/pipeline/auth-step");
const { composeRequestPipeline } = await import("@/core/pipeline");
const { CRON_JOBS, getCronStatuses, UNSIGNED_MIN_INTERVAL_SECONDS, __resetCronThrottlesForTests } =
  await import("@/core/cron-status");

const VERCEL_CRON_UA = { "user-agent": "vercel-cron/1.0" };

function pipelineReturning(body: unknown, status = 200) {
  return composeRequestPipeline([authStep("cron")], async (ctx) =>
    Response.json({ ...(body as object), unsigned: ctx.cronUnsigned === true }, { status })
  );
}

describe("cron jobs (D-07)", () => {
  beforeEach(() => {
    mem.reset();
    __resetCronThrottlesForTests();
    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("VERCEL", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("CRON_JOBS matches vercel.json", () => {
    const vercel = JSON.parse(
      readFileSync(join(__dirname, "..", "..", "vercel.json"), "utf-8")
    ) as {
      crons: { path: string; schedule: string }[];
    };
    expect(CRON_JOBS.map((j) => ({ path: j.path, schedule: j.schedule }))).toEqual(vercel.crons);
  });

  it("without CRON_SECRET, accepts Vercel Cron's call once per slot, flagged unsigned", async () => {
    const run = pipelineReturning({ ok: true });
    const first = await run(
      new Request("https://x.vercel.app/api/cron/health", { headers: VERCEL_CRON_UA })
    );
    expect(first.status).toBe(200);
    expect(((await first.json()) as { unsigned: boolean }).unsigned).toBe(true);
    expect(mem.ttls.get("cron:unsigned-slot:health")).toBe(UNSIGNED_MIN_INTERVAL_SECONDS);

    // A second (possibly forged) call within the slot does not run the job.
    const second = await run(
      new Request("https://x.vercel.app/api/cron/health", { headers: VERCEL_CRON_UA })
    );
    expect(second.status).toBe(429);

    const [health] = await getCronStatuses();
    expect(health?.state).toBe("ok");
    expect(health?.lastRun?.auth).toBe("vercel-unsigned");
  });

  it("without CRON_SECRET, still refuses a call that is not Vercel Cron's (503) and records nothing", async () => {
    const res = await pipelineReturning({ ok: true })(
      new Request("https://x.vercel.app/api/cron/health")
    );
    expect(res.status).toBe(503);
    expect(mem.map.has("cron:last-run:health")).toBe(false);
  });

  it("off Vercel, the user agent alone opens nothing", async () => {
    vi.stubEnv("VERCEL", "");
    const res = await pipelineReturning({ ok: true })(
      new Request("https://example.org/api/cron/health", { headers: VERCEL_CRON_UA })
    );
    expect(res.status).toBe(503);
  });

  it("with CRON_SECRET, a wrong secret from Vercel Cron is refused and shows as failing", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret-value");
    const res = await pipelineReturning({ ok: true })(
      new Request("https://x.vercel.app/api/cron/update-check", {
        headers: { ...VERCEL_CRON_UA, authorization: "Bearer nope" },
      })
    );
    expect(res.status).toBe(401);
    const statuses = await getCronStatuses();
    const upd = statuses.find((s) => s.name === "update-check");
    expect(upd?.state).toBe("failing");
    expect(upd?.lastRun).toBeNull();
    expect(upd?.lastRefusal?.reason).toBe("unauthorized");
  });

  it("2026-12: a refused (possibly forged) call never overwrites the real last run", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret-value");
    await pipelineReturning({ ok: true })(
      new Request("https://x.vercel.app/api/cron/health", {
        headers: { authorization: "Bearer s3cret-value" },
      })
    );
    const forged = await pipelineReturning({ ok: true })(
      new Request("https://x.vercel.app/api/cron/health", {
        headers: { ...VERCEL_CRON_UA, authorization: "Bearer nope" },
      })
    );
    expect(forged.status).toBe(401);
    const health = (await getCronStatuses()).find((s) => s.name === "health");
    expect(health?.state).toBe("ok");
    expect(health?.lastRun?.auth).toBe("secret");
    expect(health?.lastRefusal?.reason).toBe("unauthorized");
  });

  it("2026-12: repeated calls on a taken unsigned slot do not hit the KV each time", async () => {
    const run = pipelineReturning({ ok: true });
    const call = () =>
      run(new Request("https://x.vercel.app/api/cron/health", { headers: VERCEL_CRON_UA }));
    expect((await call()).status).toBe(200);
    const setNx = vi.spyOn(mem.kv, "setIfNotExists");
    for (let i = 0; i < 5; i++) expect((await call()).status).toBe(429);
    expect(setNx).toHaveBeenCalledTimes(1);
  });

  it("a signed run records the job's own outcome; normal reasons are not failures", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret-value");
    const headers = { authorization: "Bearer s3cret-value" };
    await pipelineReturning({ ok: false, reason: "no-token" })(
      new Request("https://x.vercel.app/api/cron/update-check", { headers })
    );
    await pipelineReturning({ ok: false, reason: "degraded" })(
      new Request("https://x.vercel.app/api/cron/health", { headers })
    );
    const statuses = await getCronStatuses();
    expect(statuses.find((s) => s.name === "update-check")?.state).toBe("ok");
    const health = statuses.find((s) => s.name === "health");
    expect(health?.state).toBe("failing");
    expect(health?.lastRun?.auth).toBe("secret");
  });

  it("flags a job not seen for 36h as overdue, and a job that never ran", async () => {
    mem.map.set(
      "cron:last-run:health",
      JSON.stringify({
        at: "2026-01-01T08:00:00.000Z",
        ok: true,
        status: 200,
        reason: "ok",
        auth: "secret",
      })
    );
    const statuses = await getCronStatuses(Date.parse("2026-01-03T08:00:00.000Z"));
    expect(statuses.find((s) => s.name === "health")?.state).toBe("overdue");
    expect(statuses.find((s) => s.name === "update-check")?.state).toBe("never");
  });
});
