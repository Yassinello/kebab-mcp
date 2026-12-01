/**
 * MSR-00 — the vault_search evaluation in CI (public bilingual sample).
 *
 * Baselines are the engines that answered vault_search before the index:
 * the GitHub tree grep (the owner's vault) and the KV scan. The index must
 * not regress (by more than two questions on a recall figure, never on MRR)
 * and must clearly beat the GitHub baseline on same-language questions.
 * Cross-language stays weak with words alone: that is the job of MSR-03.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  SEARCH_SAMPLE_DIR,
  evaluateSearch,
  formatSearchReports,
  loadSearchQuestions,
  sampleEngines,
  type Metrics,
  type SampleEngines,
  type SearchReport,
} from "./search-eval";
import { loadVaultDir } from "./eval";
import { evaluateEngine, type EvalReport } from "@/connectors/vault/lib/search/evaluate";

const questions = loadSearchQuestions();
let engines: SampleEngines;
let github: SearchReport;
let kv: SearchReport;
let index: SearchReport;
let keywords: EvalReport;
let fakeHybrid: EvalReport;
let toyHybrid: EvalReport;

beforeAll(async () => {
  engines = await sampleEngines();
  github = await evaluateSearch("legacy GitHub (tree grep)", questions, engines.legacyGithub);
  kv = await evaluateSearch("legacy KV", questions, engines.legacyKv);
  index = await evaluateSearch("index (BM25)", questions, engines.index);
  keywords = await evaluateEngine("keywords + threshold", questions, engines.keywords);
  fakeHybrid = await evaluateEngine("keywords + fake vectors", questions, engines.fakeHybrid);
  toyHybrid = await evaluateEngine(
    "keywords + toy bilingual vectors",
    questions,
    engines.toyHybrid
  );
  console.info(formatSearchReports([github, kv, index]));
  for (const r of [keywords, fakeHybrid, toyHybrid]) {
    console.info(
      `${r.engine}: R@5 ${(r.overall.r5 * 100).toFixed(1)} %, MRR ${r.overall.mrr.toFixed(2)}, negatives: ${r.falsePositives} confident, ${r.lowConfidence} low confidence, ${r.nothing} nothing relevant (of ${r.negatives})`
    );
  }
}, 60_000);

afterAll(() => engines?.restore());

/** Recall figures may differ by at most `slack` questions (substring luck of the legacy engines). */
function noRegression(got: Metrics, base: Metrics, slack = 2) {
  const tol = slack / Math.max(1, base.n) + 1e-9;
  expect(got.r1).toBeGreaterThanOrEqual(base.r1 - tol);
  expect(got.r5).toBeGreaterThanOrEqual(base.r5 - tol);
  expect(got.r10).toBeGreaterThanOrEqual(base.r10 - tol);
}

describe("MSR-00 — vault_search evaluation (bilingual sample)", () => {
  it("the sample: ≥ 40 notes FR/EN, ≥ 60 questions of every kind, expected notes exist", () => {
    const notes = loadVaultDir(SEARCH_SAMPLE_DIR);
    expect(notes.length).toBeGreaterThanOrEqual(40);
    expect(notes.filter((n) => n.path.startsWith("LinkedIn/")).length).toBeGreaterThanOrEqual(4);
    expect(
      notes.filter((n) => n.path.startsWith("Meetings/") && n.content.length > 1200).length
    ).toBeGreaterThanOrEqual(6);
    expect(questions.length).toBeGreaterThanOrEqual(60);
    for (const kind of ["same", "paraphrase", "cross", "negative"]) {
      expect(
        questions.some((q) => q.kind === kind),
        kind
      ).toBe(true);
    }
    for (const lang of ["fr", "en"]) expect(questions.some((q) => q.lang === lang)).toBe(true);
    for (const q of questions) {
      const expected =
        q.expected === null ? [] : Array.isArray(q.expected) ? q.expected : [q.expected];
      for (const p of expected) expect(existsSync(join(SEARCH_SAMPLE_DIR, p)), p).toBe(true);
    }
  });

  it("the index finds every note it should (no note ignored)", () => {
    expect(index.overall.r10).toBeGreaterThanOrEqual(0.95);
  });

  it("no regression against the legacy engines", () => {
    for (const base of [github, kv]) {
      noRegression(index.overall, base.overall);
      expect(index.overall.mrr).toBeGreaterThanOrEqual(base.overall.mrr);
      noRegression(index.byKind["same+paraphrase"]!, base.byKind["same+paraphrase"]!);
      expect(index.byKind["same+paraphrase"]!.mrr).toBeGreaterThanOrEqual(
        base.byKind["same+paraphrase"]!.mrr - 0.02
      );
      noRegression(index.byKind["cross"]!, base.byKind["cross"]!);
      expect(index.byKind["cross"]!.mrr).toBeGreaterThanOrEqual(base.byKind["cross"]!.mrr);
    }
  });

  it("a clear gain over the GitHub baseline on same-language questions", () => {
    const g = github.byKind["same+paraphrase"]!;
    const i = index.byKind["same+paraphrase"]!;
    expect(i.r5).toBeGreaterThanOrEqual(g.r5 + 0.15);
    expect(i.mrr).toBeGreaterThanOrEqual(g.mrr + 0.2);
    expect(i.r5).toBeGreaterThanOrEqual(0.95);
  });

  it("MSR-04: keywords only — negatives flagged low confidence, never empty, no loss of R@5", async () => {
    // Owner's criterion: at most 1 negative answered with confidence.
    expect(keywords.falsePositives).toBeLessThanOrEqual(1);
    // Keywords only: below the threshold the results still come, flagged low confidence.
    // "Nothing" only when no note shares a single word with the question.
    let empty = 0;
    for (const q of questions) {
      if (q.expected === null && (await engines.index(q.question)).length === 0) empty++;
    }
    expect(keywords.nothing).toBe(empty);
    expect(keywords.lowConfidence + keywords.falsePositives + empty).toBe(keywords.negatives);
    // Weak leads count (the client sees them): the expected note is still within the first 5.
    expect(keywords.overall.r5).toBeGreaterThanOrEqual(index.overall.r5 - 1e-9);
    expect(keywords.overall.r10).toBeGreaterThanOrEqual(index.overall.r10 - 3 / 95);
  });

  it("MSR-03/04: fusion with a vector engine (fake embedder): plumbing and the meaning gate", () => {
    // The fake's similarity has no meaning (bag of hashed stems): only the plumbing is checked.
    expect(fakeHybrid.falsePositives).toBe(0);
    // Meaning on: below the threshold, "Nothing relevant found." (weak leads only), never "low".
    expect(fakeHybrid.lowConfidence).toBe(0);
    expect(fakeHybrid.nothing + fakeHybrid.falsePositives).toBe(fakeHybrid.negatives);
    const tol = (k: number) => k / Math.max(1, index.overall.n) + 1e-9;
    expect(fakeHybrid.overall.r1).toBeGreaterThanOrEqual(index.overall.r1 - tol(2));
    // Meaning decides: positives the fake scores low come back as 3 weak leads, so R@5 may lose a few.
    expect(fakeHybrid.overall.r5).toBeGreaterThanOrEqual(index.overall.r5 - tol(6));
  });

  it("v0.1.34: fusion uses meaning — the toy bilingual embedder beats keywords, no wrong answer", () => {
    expect(toyHybrid.falsePositives).toBe(0);
    expect(toyHybrid.nothing).toBe(toyHybrid.negatives);
    expect(toyHybrid.overall.r1).toBeGreaterThanOrEqual(keywords.overall.r1);
    expect(toyHybrid.overall.mrr).toBeGreaterThan(keywords.overall.mrr);
    expect(toyHybrid.overall.r5).toBeGreaterThanOrEqual(keywords.overall.r5 - 1e-9);
    // One specific meeting among similar ones, asked in the other language.
    const series = toyHybrid.byCategory["meeting series"]!;
    expect(series.n).toBe(7);
    expect(series.r1).toBeGreaterThanOrEqual(keywords.byCategory["meeting series"]!.r1 + 0.4);
    expect(series.r5).toBe(1);
  });

  it("v0.1.34: a person's or project's own page beats the meeting notes that mention it", () => {
    for (const r of [keywords, toyHybrid]) {
      const hub = r.byCategory["entity hub"]!;
      expect(hub.n).toBe(6);
      expect(hub.r1, r.engine).toBe(1);
    }
  });
});
