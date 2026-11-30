/**
 * MSR-08 — the embeddings bake-off, run locally by the owner:
 *
 *   npm run eval:bakeoff -- --questions ~/my-questions.json --vault ~/my-vault
 *   npm run eval:bakeoff -- --questions ~/my-questions.json --vault github   # GITHUB_PAT + GITHUB_REPO
 *   npm run eval:bakeoff                                                     # the CI sample
 *
 * Engines compared on the same questions, each fused with the keywords
 * index by RRF (k = 60) and judged with the "nothing relevant" threshold:
 *
 *   keywords        the lexical index alone (always)
 *   upstash-3-small Upstash Vector, hosted openai/text-embedding-3-small
 *                   (UPSTASH_VECTOR_REST_URL / _TOKEN of an index created with
 *                   that model; vectors go to namespace "bakeoff")
 *   bge-m3          Workers AI @cf/baai/bge-m3 (WORKERS_AI_ACCOUNT_ID /
 *                   WORKERS_AI_API_TOKEN), exact search in memory
 *   qwen3-0.6b      Workers AI @cf/qwen/qwen3-embedding-0.6b (add --qwen)
 *   fake            the CI fake embedder (add --fake; checks the script itself)
 *
 * Questions file: [{ question, expected: path | path[] | null, lang?,
 * kind?, category? }] — `category` (fr→en, paraphrase, negative…) groups the
 * figures. Keep it outside the repository: it describes your notes.
 *
 * Output: R@1/5/10 and MRR overall and per category, the negatives
 * answered with confidence (and, keywords only, with low confidence), latency p50/p95 of a search, the similarity threshold
 * calibrated on the negatives, and per question its number, category and
 * the rank of the expected note for each engine. Never note content.
 *
 * Options: --min-sim <0–1> (threshold for every vector engine instead of
 * each provider's default), --paths (also print the expected path per
 * question), --json <file> (write the figures as JSON).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  categoryOf,
  parseEvalQuestions,
  suggestMinSimilarity,
  type EvalQuestion,
} from "@/connectors/vault/lib/search/evaluate";
import { vaultReadBlob, vaultTree } from "@/connectors/vault/lib/github";
import { loadVaultDir } from "./eval";
import { SEARCH_QUESTIONS, SEARCH_SAMPLE_DIR } from "./search-eval";
import { runBakeoff } from "./bakeoff-lib";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const env = (k: string) => process.env[k]?.trim() || undefined;

async function loadNotes(
  vault: string | undefined
): Promise<Array<{ path: string; content: string }>> {
  if (vault === "github") {
    if (!env("GITHUB_PAT") || !env("GITHUB_REPO")) {
      throw new Error("--vault github needs GITHUB_PAT and GITHUB_REPO in the environment");
    }
    const tree = (await vaultTree()).filter((f) => f.path.toLowerCase().endsWith(".md") && f.sha);
    const out: Array<{ path: string; content: string }> = [];
    for (let i = 0; i < tree.length; i += 6) {
      const batch = tree.slice(i, i + 6);
      const read = await Promise.all(
        batch.map(async (f) => {
          try {
            return { path: f.path, content: (await vaultReadBlob(f.sha!)).content };
          } catch {
            return null;
          }
        })
      );
      for (const r of read) if (r) out.push(r);
      process.stderr.write(`\rread ${out.length}/${tree.length} notes from GitHub`);
    }
    process.stderr.write("\n");
    return out;
  }
  return loadVaultDir(vault ? resolve(vault) : SEARCH_SAMPLE_DIR);
}

const pct = (x: number) => `${Math.round(x * 100)} %`;

async function main() {
  const questions: EvalQuestion[] = parseEvalQuestions(
    JSON.parse(readFileSync(arg("questions") ?? SEARCH_QUESTIONS, "utf8")),
    2000
  );
  const notes = await loadNotes(arg("vault"));
  const minSimArg = arg("min-sim") !== undefined ? Number(arg("min-sim")) : undefined;
  console.log(`${notes.length} notes, ${questions.length} questions`);

  const reports = await runBakeoff(notes, questions, {
    minSim: minSimArg,
    qwen: flag("qwen"),
    fake: flag("fake"),
    log: (line) => console.error(line),
  });
  console.log(
    "\n| Engine | n | R@1 | R@5 | R@10 | MRR | negatives answered | low confidence | p50 ms | p95 ms |"
  );
  console.log(
    "| ------ | - | --- | --- | ---- | --- | ------------------ | -------------- | ------ | ------ |"
  );
  for (const r of reports) {
    const m = r.overall;
    console.log(
      `| ${r.engine} | ${m.n} | ${pct(m.r1)} | ${pct(m.r5)} | ${pct(m.r10)} | ${m.mrr.toFixed(2)} | ${r.falsePositives}/${r.negatives} | ${r.lowConfidence}/${r.negatives} | ${Math.round(r.latency.p50)} | ${Math.round(r.latency.p95)} |`
    );
  }
  const cats = [...new Set(questions.filter((q) => q.expected !== null).map(categoryOf))].sort();
  console.log("\nR@5 / MRR by category:\n");
  console.log(`| Category | n | ${reports.map((r) => r.engine).join(" | ")} |`);
  console.log(`| -------- | - | ${reports.map(() => "---").join(" | ")} |`);
  for (const c of cats) {
    const n = reports[0]!.byCategory[c]?.n ?? 0;
    const cells = reports.map((r) => {
      const m = r.byCategory[c];
      return m ? `${pct(m.r5)} / ${m.mrr.toFixed(2)}` : "-";
    });
    console.log(`| ${c} | ${n} | ${cells.join(" | ")} |`);
  }

  console.log("\nSimilarity threshold (MSR-04) calibrated on the negatives:");
  for (const r of reports.slice(1)) {
    const zero = suggestMinSimilarity(questions, r, 0);
    const one = suggestMinSimilarity(questions, r, 1);
    const pos = r.signals
      .filter((_, i) => questions[i]!.expected !== null)
      .map((s) => s.similarity ?? 0);
    const kept = (t: number | null) =>
      t === null ? "-" : `${pos.filter((x) => x >= t).length}/${pos.length}`;
    console.log(
      `- ${r.engine}: no negative above ${zero ?? "-"} (positives above: ${kept(zero)}); at most one above ${one ?? "-"} (${kept(one)})`
    );
  }

  console.log(`\nRanks per question (expected note, "-" = not in the first 10):\n`);
  console.log(
    `| # | category | ${reports.map((r) => r.engine).join(" | ")}${flag("paths") ? " | expected |" : " |"}`
  );
  console.log(
    `| - | -------- | ${reports.map(() => "---").join(" | ")}${flag("paths") ? " | --- |" : " |"}`
  );
  questions.forEach((q, i) => {
    const cells = reports.map((r) => {
      const sig = r.signals[i]!;
      if (q.expected === null)
        return sig.relevant ? "answered" : sig.mode === "low" ? "low" : "nothing";
      const rank = r.ranks[i];
      return rank === null || rank === undefined ? "-" : String(rank);
    });
    const exp = flag("paths")
      ? ` | ${q.expected === null ? "-" : [q.expected].flat().join(", ")} |`
      : " |";
    console.log(`| ${i + 1} | ${categoryOf(q)} | ${cells.join(" | ")}${exp}`);
  });

  const out = arg("json");
  if (out) {
    writeFileSync(
      out,
      JSON.stringify(
        reports.map((r) => ({
          engine: r.engine,
          overall: r.overall,
          byCategory: r.byCategory,
          falsePositives: r.falsePositives,
          negatives: r.negatives,
          latency: r.latency,
          ranks: r.ranks,
        })),
        null,
        2
      )
    );
    console.log(`\nFigures written to ${out}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
