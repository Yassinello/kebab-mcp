/**
 * MSR-03 / MSR-08 — search by meaning on the CI sample with the real
 * providers. Runs only when asked and when keys are present (never in CI):
 *
 *   KEBAB_SEMANTIC_EVAL=1 UPSTASH_VECTOR_REST_URL=… UPSTASH_VECTOR_REST_TOKEN=… \
 *   WORKERS_AI_ACCOUNT_ID=… WORKERS_AI_API_TOKEN=… npx vitest run tests/evals/recall/search-semantic-eval.test.ts
 *
 * Each available provider, fused with the keywords index, must not lose
 * recall at 5 and must keep the negatives mostly unanswered; the figures
 * are printed (the bake-off script gives the full table).
 */
import { describe, it, expect } from "vitest";
import { loadVaultDir } from "./eval";
import { loadSearchQuestions, SEARCH_SAMPLE_DIR } from "./search-eval";
import { candidates, runBakeoff } from "./bakeoff-lib";

const enabled = process.env.KEBAB_SEMANTIC_EVAL === "1" && candidates({}).length > 0;

describe.skipIf(!enabled)("search by meaning on the CI sample (provider keys)", () => {
  it("each provider keeps R@5 and the threshold", async () => {
    const reports = await runBakeoff(loadVaultDir(SEARCH_SAMPLE_DIR), loadSearchQuestions(), {
      log: (l) => console.info(l),
    });
    const [keywords, ...vectors] = reports;
    expect(vectors.length).toBeGreaterThan(0);
    for (const r of vectors) {
      console.info(
        `${r.engine}: R@5 ${r.overall.r5.toFixed(3)} (keywords ${keywords!.overall.r5.toFixed(3)}), cross R@5 ${JSON.stringify(r.byCategory)}, false positives ${r.falsePositives}/${r.negatives}, p95 ${Math.round(r.latency.p95)} ms`
      );
      expect(r.overall.r5).toBeGreaterThanOrEqual(keywords!.overall.r5 - 2 / keywords!.overall.n);
      expect(r.falsePositives).toBeLessThanOrEqual(2);
    }
  }, 600_000);
});
