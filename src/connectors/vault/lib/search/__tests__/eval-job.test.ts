/**
 * v0.1.34: the Measure run as a resumable job (progress, resume, result,
 * numbers only) and the background chain's one-time token.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { makeMemoryKV } from "../../__tests__/memory-kv";
import {
  cancelEvalJob,
  EVAL_JOB_KEY,
  evalJobView,
  HYBRID_ENGINE,
  readEvalJob,
  startEvalJob,
  stepEvalJob,
  type EvalRunner,
} from "../eval-job";
import { readLastEval } from "../eval-store";
import { parseEvalQuestions } from "../evaluate";
import {
  claimToken,
  CONTINUE_HEADER,
  CONTINUE_PATH,
  continueInBackground,
  runLink,
} from "../background";

const questions = parseEvalQuestions([
  { question: "Where does Margaux live?", expected: "Wiki/people/margaux.md" },
  { question: "Quartzline billing", expected: ["Meetings/a.md", "Meetings/b.md"] },
  { question: "What is the wifi password?", expected: null },
]);

/** keywords: always the same order; meaning: a negative below the threshold. */
const runner: EvalRunner = (engine) => async (q) => {
  const meaning = engine === HYBRID_ENGINE;
  if (q.startsWith("What is the wifi")) {
    return meaning
      ? { paths: ["X.md"], relevant: false, mode: "nothing", similarity: 0.61, coverage: 0.4 }
      : { paths: ["X.md"], relevant: true, mode: "relevant", coverage: 0.4 };
  }
  if (q.startsWith("Where")) {
    return {
      paths: meaning ? ["Wiki/people/margaux.md"] : ["Meetings/a.md", "Wiki/people/margaux.md"],
      relevant: true,
      mode: "relevant",
      similarity: meaning ? 0.8123456 : null,
      coverage: 0.5,
    };
  }
  return { paths: ["Meetings/b.md"], relevant: true, mode: "relevant", coverage: 1 };
};

afterEach(() => vi.unstubAllGlobals());

describe("Measure as a job", () => {
  it("progresses question by question, resumes, then keeps numbers only", async () => {
    const kv = makeMemoryKV({ shared: true });
    await startEvalJob(kv, {
      questions,
      engines: ["keywords", HYBRID_ENGINE],
      provider: "redis",
      minSimilarity: 0.7,
    });
    // A budget that runs out after the first search: one answer per step.
    let t = 0;
    const now = () => (t += 10);
    const first = await stepEvalJob(kv, runner, { budgetMs: 15, now });
    expect(first!.view).toMatchObject({
      status: "running",
      done: 1,
      total: 6,
      questions: 3,
      engine: "keywords",
      question: 2,
    });
    expect(first!.view.etaMs).not.toBeNull();
    // The job survives in the KV (another request resumes it); no question in the view.
    expect(JSON.stringify(first!.view)).not.toContain("Margaux");
    for (let i = 0; i < 3; i++) await stepEvalJob(kv, runner, { budgetMs: 15, now });
    const mid = evalJobView((await readEvalJob(kv))!);
    expect(mid).toMatchObject({ done: 4, engine: HYBRID_ENGINE, question: 2 });

    const end = await stepEvalJob(kv, runner, { budgetMs: 60_000 });
    expect(end!.view.status).toBe("done");
    expect(end!.finished!.reports.map((r) => r.overall.r1)).toEqual([0.5, 1]);
    // The questions are gone with the job; the result keeps numbers only.
    expect(kv.store.has(EVAL_JOB_KEY)).toBe(false);
    const last = (await readLastEval(kv))!;
    expect(JSON.stringify(last)).not.toMatch(/Margaux|wifi|Quartzline|Meetings|Wiki/);
    expect(last.engines.map((e) => [e.engine, e.falsePositives])).toEqual([
      ["keywords", 1],
      [HYBRID_ENGINE, 0],
    ]);
    expect(last.suggestedMinSimilarity).toBe(0.615);
    expect(last.minSimilarity).toBe(0.7);
    expect(last.perQuestion).toEqual([
      {
        expected: true,
        category: "positive",
        results: [
          expect.objectContaining({ rank: 2, similarity: null, coverage: 0.5 }),
          expect.objectContaining({ rank: 1, similarity: 0.812, mode: "relevant" }),
        ],
      },
      expect.objectContaining({ expected: true }),
      {
        expected: false,
        category: "negative",
        results: [
          expect.objectContaining({ rank: null, mode: "relevant" }),
          expect.objectContaining({ rank: null, similarity: 0.61, mode: "nothing" }),
        ],
      },
    ]);
  });

  it("another step running: the job as it stands; a failing search stops the job", async () => {
    const kv = makeMemoryKV({ shared: true });
    await startEvalJob(kv, {
      questions,
      engines: ["keywords"],
      provider: null,
      minSimilarity: 0.7,
    });
    await kv.set("vsearch:eval:lock", "someone-else");
    const locked = await stepEvalJob(kv, runner, { budgetMs: 60_000 });
    expect(locked!.view).toMatchObject({ status: "running", done: 0 });
    await kv.delete("vsearch:eval:lock");
    const failing: EvalRunner = () => async () => {
      throw new Error("Search by meaning failed: down");
    };
    const r = await stepEvalJob(kv, failing, { budgetMs: 60_000 });
    expect(r!.view).toMatchObject({ status: "failed", error: "Search by meaning failed: down" });
    await cancelEvalJob(kv);
    expect(await stepEvalJob(kv, runner, { budgetMs: 1000 })).toBeNull();
  });
});

describe("background chain", () => {
  it("a link works, then hands over with a one-time token", async () => {
    const kv = makeMemoryKV();
    const posts: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        posts.push({
          url,
          headers: init.headers as Record<string, string>,
          body: String(init.body),
        });
        return new Response(null, { status: 202 });
      })
    );
    let steps = 0;
    continueInBackground({
      kv: () => kv,
      task: "eval",
      origin: "https://brain.test",
      link: 0,
      budgetMs: 1_500,
      step: async () => {
        steps++;
        await new Promise((r) => setTimeout(r, 600));
        return "more";
      },
    });
    await vi.waitFor(() => expect(posts).toHaveLength(1), { timeout: 5000 });
    expect(steps).toBeGreaterThan(0);
    expect(posts[0]!.url).toBe(`https://brain.test${CONTINUE_PATH}`);
    expect(JSON.parse(posts[0]!.body)).toEqual({ task: "eval" });
    const token = posts[0]!.headers[CONTINUE_HEADER]!;
    expect(token).toMatch(/^[0-9a-f]{36}$/);
    // Wrong task or token: refused; the right one works once.
    expect(await claimToken(kv, "vector", token)).toBeNull();
    expect(await claimToken(kv, "eval", "nope")).toBeNull();
    expect(await claimToken(kv, "eval", token)).toBe(1);
    expect(await claimToken(kv, "eval", token)).toBeNull();
  });

  it("the chain stops when the job is done, and a failing step stops it too", async () => {
    expect(await runLink(async () => "done", 10_000)).toBe(false);
    expect(
      await runLink(async () => {
        throw new Error("boom");
      }, 10_000)
    ).toBe(false);
    let n = 0;
    const more = await runLink(async () => {
      n++;
      await new Promise((r) => setTimeout(r, 700));
      return "more";
    }, 2_000);
    expect(more).toBe(true);
    expect(n).toBeGreaterThanOrEqual(1);
  });
});
