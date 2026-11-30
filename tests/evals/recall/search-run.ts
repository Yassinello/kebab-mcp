/**
 * MSR-00 — `npm run eval:search`: the vault_search evaluation on the public
 * bilingual sample, for the legacy engines and the index. Prints the table
 * recorded in tests/evals/recall/README.md and the questions each engine misses.
 */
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
