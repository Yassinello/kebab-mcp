/**
 * MEM-05 — `npm run eval:recall`.
 *
 *   npm run eval:recall
 *     The sample vault of this folder, the 20 sample questions; fails
 *     under 16/20.
 *
 *   KEBAB_EVAL_TOKEN=<device token> npm run eval:recall -- \
 *     --url https://<your-instance>/api/mcp --questions ~/kebab-recall.json [--min 16]
 *     The same questions format against a real instance (its memory_recall
 *     tool). Keep the questions file OUTSIDE the repository: it describes
 *     your own memory. The token is read from the environment only, never
 *     from the command line (shell history) nor from a file of the repo.
 *
 * See tests/evals/recall/README.md.
 */
import {
  SAMPLE_DIR,
  SAMPLE_QUESTIONS,
  SAMPLE_THRESHOLD,
  evaluateRecall,
  formatReport,
  instanceRecaller,
  loadQuestions,
  loadVaultDir,
  localRecaller,
} from "./eval";

function arg(name: string): string | undefined {
  const argv = process.argv.slice(2);
  const i = argv.indexOf(`--${name}`);
  if (i !== -1) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
}

async function main(): Promise<number> {
  const url = arg("url");
  const questionsFile = arg("questions");
  const min = Number(arg("min") ?? SAMPLE_THRESHOLD);
  if (url) {
    const token = process.env.KEBAB_EVAL_TOKEN;
    if (!token) {
      console.error(
        "Set KEBAB_EVAL_TOKEN to a device token of the instance (read access to Memory/)."
      );
      return 2;
    }
    if (!questionsFile) {
      console.error(
        "Pass --questions <file>: a JSON array of {question, expected}, kept outside the repo."
      );
      return 2;
    }
    const report = await evaluateRecall(loadQuestions(questionsFile), instanceRecaller(url, token));
    console.log(formatReport(report));
    return report.hits >= Math.min(min, report.total) ? 0 : 1;
  }
  const questions = loadQuestions(questionsFile ?? SAMPLE_QUESTIONS);
  const report = await evaluateRecall(questions, localRecaller(loadVaultDir(SAMPLE_DIR)));
  console.log(formatReport(report));
  if (report.hits < min) {
    console.error(`Below the threshold of ${min}/${report.total}.`);
    return 1;
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
);
