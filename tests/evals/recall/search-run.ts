/**
 * MSR-00 — `npm run eval:search`: the vault_search evaluation on the public
 * bilingual sample, for the legacy engines and the index. Prints the table
 * recorded in tests/evals/recall/README.md and the questions each engine misses.
 */
import { evaluateEngine } from "@/connectors/vault/lib/search/evaluate";
import {
  evaluateSearch,
  formatSearchReports,
  loadSearchQuestions,
  sampleEngines,
} from "./search-eval";

async function main() {
  const questions = loadSearchQuestions();
  const engines = await sampleEngines();
  try {
    const reports = [
      await evaluateSearch("legacy GitHub (tree grep)", questions, engines.legacyGithub),
      await evaluateSearch("legacy KV", questions, engines.legacyKv),
      await evaluateSearch("index (BM25)", questions, engines.index),
    ];
    console.log(formatSearchReports(reports));
    // MSR-04: with the "nothing relevant" threshold (weak leads count in the recall figures).
    for (const [name, f] of [
      ["keywords + threshold", engines.keywords],
      ["keywords + fake vectors (CI plumbing only)", engines.fakeHybrid],
      ["keywords + toy bilingual vectors", engines.toyHybrid],
    ] as const) {
      const r = await evaluateEngine(name, questions, f);
      const pct = (x: number) => `${(x * 100).toFixed(0)} %`;
      const cats = Object.entries(r.byCategory)
        .map(([k, m]) => `${k} R@1 ${pct(m.r1)} R@5 ${pct(m.r5)} (n ${m.n})`)
        .join("; ");
      console.log(
        `\n${name}: R@1 ${pct(r.overall.r1)}, R@5 ${pct(r.overall.r5)}, R@10 ${pct(r.overall.r10)}, MRR ${r.overall.mrr.toFixed(2)}; negatives: ${r.falsePositives} confident, ${r.lowConfidence} low confidence, ${r.nothing} "nothing relevant" (of ${r.negatives}); below the threshold on ${r.signals.filter((x) => !x.relevant).length} questions\n  ${cats}`
      );
      if (process.argv.includes("--misses")) {
        questions.forEach((q, i) => {
          const rank = r.ranks[i] ?? null;
          if (q.expected !== null && (rank === null || rank > 1)) {
            console.log(`  - rank ${rank ?? "–"}: ${q.question} → ${String(q.expected)}`);
          }
          if (q.expected === null && r.signals[i]!.relevant) {
            console.log(`  - answered (negative): ${q.question}`);
          }
        });
      }
    }
    if (process.argv.includes("--misses")) {
      for (const r of reports) {
        console.log(`\n## ${r.engine} — misses at 5 (${r.misses.length})`);
        for (const m of r.misses) console.log(`- ${m}`);
      }
    }
  } finally {
    engines.restore();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
