#!/usr/bin/env node
/* global process, console, fetch */
/**
 * Recall of `vault_search` on a real instance, with your own questions.
 *
 *   read -s KEBAB_EVAL_TOKEN && export KEBAB_EVAL_TOKEN
 *   node vault-search-eval.mjs --url https://<instance>/api/mcp --questions ~/kebab-recall.json
 *
 * Questions file: [{ "question": "…", "expected": "Folder/note.md" | null, "lang": "fr" }, …]
 * `expected: null` marks a question whose answer is NOT in the vault.
 *
 * Read-only: it only calls the `vault_search` tool. No dependency (Node 18+).
 * The token is read from the KEBAB_EVAL_TOKEN environment variable only.
 * The report holds ranks and paths, never note content.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { homedir } from "node:os";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const url = arg("url");
const questionsPath = arg("questions");
const tool = arg("tool", "vault_search");
const limit = Number(arg("limit", "10"));
const token = process.env.KEBAB_EVAL_TOKEN;

if (!url || !questionsPath || !token) {
  console.error(
    "Usage: KEBAB_EVAL_TOKEN=… node vault-search-eval.mjs --url https://<instance>/api/mcp --questions <file.json> [--limit 10]"
  );
  process.exit(2);
}

const expand = (p) => resolve(p.replace(/^~(?=\/|$)/, homedir()));
const questions = JSON.parse(readFileSync(expand(questionsPath), "utf8"));

const norm = (p) =>
  String(p).normalize("NFC").replace(/^\/+/, "").replace(/\.md$/i, "").toLowerCase();

async function search(query, id) {
  const started = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
      "User-Agent": "kebab-recall-eval/1",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: tool, arguments: { query, limit } },
    }),
  });
  const raw = await res.text();
  const ms = Date.now() - started;
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 200)}`);
  // Streamable HTTP may answer as JSON or as one SSE "data:" line.
  const line = raw
    .split("\n")
    .map((l) => l.replace(/^data:\s?/, ""))
    .find((l) => l.trim().startsWith("{"));
  const rpc = JSON.parse(line ?? raw);
  if (rpc.error) throw new Error(`MCP error: ${JSON.stringify(rpc.error).slice(0, 200)}`);
  const text = (rpc.result?.content ?? []).map((c) => c.text ?? "").join("\n");
  if (rpc.result?.isError) throw new Error(`Tool error: ${text.slice(0, 200)}`);
  // The result is JSON, possibly framed as untrusted content: take the paths in order.
  const paths = [...text.matchAll(/"path":\s*"((?:[^"\\]|\\.)*)"/g)].map((m) =>
    JSON.parse(`"${m[1]}"`)
  );
  const method = /"method":\s*"([^"]+)"/.exec(text)?.[1] ?? "?";
  return { paths: [...new Set(paths)], ms, method };
}

const rows = [];
for (const [i, q] of questions.entries()) {
  try {
    const { paths, ms, method } = await search(q.question, i + 1);
    const rank = q.expected ? paths.findIndex((p) => norm(p) === norm(q.expected)) + 1 : 0;
    rows.push({
      n: i + 1,
      lang: q.lang ?? "?",
      expected: q.expected,
      rank,
      returned: paths.length,
      top: paths[0] ?? null,
      ms,
      method,
    });
  } catch (err) {
    rows.push({
      n: i + 1,
      lang: q.lang ?? "?",
      expected: q.expected,
      rank: 0,
      returned: 0,
      top: null,
      ms: 0,
      error: String(err.message ?? err),
    });
  }
}

const answerable = rows.filter((r) => r.expected);
const negatives = rows.filter((r) => !r.expected);
const at = (k, set) => set.filter((r) => r.rank > 0 && r.rank <= k).length;
const mrr = (set) =>
  set.length ? set.reduce((s, r) => s + (r.rank > 0 ? 1 / r.rank : 0), 0) / set.length : 0;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

console.log(
  `\nDoggybrain vault_search recall — ${new Date().toISOString().slice(0, 10)} — ${rows.length} questions\n`
);
for (const r of rows) {
  const verdict = r.error
    ? `ERROR ${r.error}`
    : r.expected
      ? r.rank > 0
        ? `found at rank ${r.rank}`
        : `MISSED (${r.returned} results)`
      : `no answer expected — ${r.returned} results returned`;
  console.log(`#${String(r.n).padStart(2)} [${r.lang}] ${verdict}`);
}

console.log("\nSummary");
const line = (label, set) =>
  `  ${label.padEnd(10)} n=${String(set.length).padStart(2)}  recall@1 ${at(1, set)}/${set.length}  recall@5 ${at(5, set)}/${set.length}  recall@10 ${at(10, set)}/${set.length}  MRR ${mrr(set).toFixed(2)}`;
console.log(line("all", answerable));
for (const lang of [...new Set(answerable.map((r) => r.lang))]) {
  console.log(
    line(
      lang,
      answerable.filter((r) => r.lang === lang)
    )
  );
}
console.log(
  `  negatives  n=${String(negatives.length).padStart(2)}  returned something for ${negatives.filter((r) => r.returned > 0).length}/${negatives.length}`
);
console.log(`  latency    median ${median(rows.filter((r) => !r.error).map((r) => r.ms))} ms`);
console.log(`  engine     ${[...new Set(rows.map((r) => r.method).filter(Boolean))].join(", ")}`);
const errors = rows.filter((r) => r.error).length;
if (errors) console.log(`  errors     ${errors}`);

const out = expand(arg("out", "kebab-recall-report.json"));
writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), tool, limit, rows }, null, 2));
console.log(`\nReport (ranks and paths only, no note content): ${out}\n`);
