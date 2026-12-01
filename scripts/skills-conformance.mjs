#!/usr/bin/env node
/**
 * scripts/skills-conformance.mjs — SKX-05
 *
 * Runs the official MCP conformance suite for the skills extension
 * (io.modelcontextprotocol/skills, SEP-2640) against a REAL running Doggybrain
 * House server, and fails unless every check passes.
 *
 * Why a script and not a bare `npx conformance …`: the suite exits 0 with
 * every check SKIPPED when the extension is not declared or when the
 * listing is empty. So this script
 *   1. starts the production server (`next start`, needs `npm run build`),
 *      on a throw-away filesystem KV — or uses the one given with --url;
 *   2. seeds, through the dashboard API, a skill WITH bundled files (some
 *      of them in subdirectories);
 *   3. runs the three server scenarios, one per run (the CLI takes one);
 *   4. reads each run's checks.json and FAILS if any check is SKIPPED or
 *      FAILURE (or if a scenario produced no check at all).
 *
 * Usage:
 *   npm run build && npm run test:skills-conformance
 *   node scripts/skills-conformance.mjs --url http://localhost:3000 --token <MCP token>
 *   node scripts/skills-conformance.mjs --no-seed     # negative control: must fail
 *
 * With --url the server must accept the token for MCP (MCP_AUTH_TOKEN) and
 * for the dashboard API (ADMIN_AUTH_TOKEN, or KEBAB_ADMIN_TOKEN_FALLBACK=1).
 *
 * Exit codes: 0 all checks passed · 1 a check was skipped or failed ·
 * 2 infrastructure error (server did not start, seeding failed).
 */
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { randomInt } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Pinned: a newer suite must be adopted on purpose, not by a CI run. */
export const CONFORMANCE_PACKAGE = "@modelcontextprotocol/conformance@0.2.0-alpha.12";
export const SCENARIOS = [
  "sep-2640-skills-enumeration",
  "sep-2640-skills-manifest",
  "sep-2640-skills-directory",
];
const STARTUP_TIMEOUT_MS = 60_000;
const SCENARIO_TIMEOUT_MS = 180_000;

const SEED_SKILL = {
  name: "Conformance sample",
  description: "Sample skill seeded by scripts/skills-conformance.mjs for the MCP skills suite.",
  content:
    "# Conformance sample\n\nRead `references/guide.md`, then pick a template from `templates/`.\n",
  tags: ["conformance"],
  source: { type: "inline" },
};
const SEED_FILES = {
  "references/guide.md": "# Guide\n\nA bundled reference file.\n",
  "templates/note.md": "# Note\n\nTitle:\nBody:\n",
  "templates/regional/fr.md": "# Note (FR)\n\nTitre :\nCorps :\n",
  "NOTICE.txt": "Seeded for conformance runs. Safe to delete.\n",
};

/**
 * The verdict on one scenario run. `checks` is the content of the suite's
 * checks.json (`[{ id, status, description, errorMessage? }]`), `exitCode`
 * the suite's own exit code. A scenario passes only when it produced checks,
 * none of them SKIPPED or FAILURE, and the suite exited 0.
 *
 * @param {string} scenario
 * @param {Array<{ id?: string, name?: string, status: string, description?: string, errorMessage?: string }>} checks
 * @param {number} exitCode
 * @returns {{ counts: Record<string, number>, problems: string[] }}
 */
export function evaluateScenario(scenario, checks, exitCode) {
  /** @type {Record<string, number>} */
  const counts = {};
  /** @type {string[]} */
  const problems = [];
  if (!Array.isArray(checks) || checks.length === 0) {
    return {
      counts,
      problems: [`${scenario}: no check was produced (exit code ${exitCode})`],
    };
  }
  for (const check of checks) {
    counts[check.status] = (counts[check.status] ?? 0) + 1;
    if (check.status === "FAILURE" || check.status === "SKIPPED") {
      const why = check.errorMessage ?? check.description ?? "";
      problems.push(`${scenario}: ${check.status} ${check.id ?? check.name} — ${why}`);
    }
  }
  if (exitCode !== 0 && problems.length === 0) {
    problems.push(`${scenario}: the suite exited with code ${exitCode}`);
  }
  return { counts, problems };
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function fail(code, message) {
  console.error(`\n[skills-conformance] ${message}`);
  process.exitCode = code;
}

async function waitForReady(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server not ready at ${url} after ${timeoutMs} ms`);
}

/** Run a command, streaming its output; resolves with the exit code. */
function run(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "inherit", ...options });
    const timer = setTimeout(() => child.kill("SIGKILL"), SCENARIO_TIMEOUT_MS);
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });
}

/**
 * The conformance suite only takes a URL, and /api/mcp refuses a key in the
 * URL (`?token=`): a local relay on 127.0.0.1 adds `Authorization: Bearer`
 * and forwards everything else unchanged (streams included).
 */
function startAuthRelay(base, token) {
  const target = new URL(base);
  const relay = createServer((req, res) => {
    const headers = { ...req.headers, host: target.host, authorization: `Bearer ${token}` };
    const upstream = httpRequest(
      { hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      }
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  return new Promise((resolve) => {
    relay.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (relay.address());
      resolve({ url: `http://127.0.0.1:${port}`, close: () => relay.close() });
    });
  });
}

async function api(base, token, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/** Create the sample skill unless a previous run left it there. */
async function seed(base, token) {
  const existing = (await api(base, token, "GET", "/api/config/skills")).skills ?? [];
  let sample = existing.find((s) => s.name === SEED_SKILL.name);
  if (!sample) sample = (await api(base, token, "POST", "/api/config/skills", SEED_SKILL)).skill;
  await api(base, token, "PUT", `/api/config/skills/${sample.id}/files`, { files: SEED_FILES });
  return sample.id;
}

function findChecksFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findChecksFiles(p));
    else if (entry.name === "checks.json") out.push(p);
  }
  return out;
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "kebab-skills-conformance-"));
  const externalUrl = arg("url");
  const token = arg("token") ?? `conformance-${randomInt(1e9).toString(36)}`;
  let server = null;
  let relay = null;
  let stopping = false;
  let base = externalUrl?.replace(/\/+$/, "");

  try {
    if (!base) {
      // 3200-3599: clear of the ports fetch() refuses to connect to (3659).
      const port = Number(arg("port") ?? 3200 + randomInt(400));
      base = `http://localhost:${port}`;
      console.log(`[skills-conformance] starting next start on ${base}`);
      // Next's own entry point, run by this Node: the child IS the server,
      // so stopping it below leaves no orphan (an `npx` wrapper would).
      const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
      server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
        env: {
          ...process.env,
          NODE_ENV: "production",
          PORT: String(port),
          MCP_AUTH_TOKEN: token,
          // The same token opens the dashboard API used for seeding.
          KEBAB_ADMIN_TOKEN_FALLBACK: "1",
          // Throw-away storage: never the developer's ./data/kv.json.
          MYMCP_KV_PATH: join(work, "kv.json"),
        },
        stdio: ["ignore", "ignore", "inherit"],
      });
      server.on("exit", (code) => {
        if (!stopping) console.error(`[skills-conformance] server exited early (code ${code})`);
      });
    }
    await waitForReady(`${base}/api/health`, STARTUP_TIMEOUT_MS);
    if (process.argv.includes("--no-seed")) {
      // Negative control: with nothing to list the suite skips its checks,
      // and this script must then FAIL.
      console.log("[skills-conformance] --no-seed: no skill seeded (expect a failure)");
    } else {
      const id = await seed(base, token);
      const n = Object.keys(SEED_FILES).length;
      console.log(`[skills-conformance] seeded skill "${id}" with ${n} bundled files`);
    }

    relay = await startAuthRelay(base, token);
    const mcpUrl = `${relay.url}/api/mcp`;
    const totals = {};
    const problems = [];
    for (const scenario of SCENARIOS) {
      const outDir = join(work, scenario);
      console.log(`\n[skills-conformance] ── ${scenario} ──`);
      const suiteArgs = ["server", "--url", mcpUrl, "--scenario", scenario, "-o", outDir];
      const code = await run("npx", ["--yes", CONFORMANCE_PACKAGE, ...suiteArgs], {
        shell: process.platform === "win32",
      });
      let checks = [];
      try {
        checks = findChecksFiles(outDir).flatMap((f) => JSON.parse(readFileSync(f, "utf8")));
      } catch {
        // no output directory: evaluateScenario reports "no check"
      }
      const verdict = evaluateScenario(scenario, checks, code);
      problems.push(...verdict.problems);
      for (const [status, n] of Object.entries(verdict.counts)) {
        totals[status] = (totals[status] ?? 0) + n;
      }
      const summary = Object.entries(verdict.counts)
        .map(([status, n]) => `${n} ${status}`)
        .join(", ");
      console.log(
        `[skills-conformance] ${scenario}: ${checks.length} checks — ${summary || "none"} (exit code ${code})`
      );
    }

    const total = Object.entries(totals)
      .map(([status, n]) => `${n} ${status}`)
      .join(", ");
    console.log(`\n[skills-conformance] total: ${total || "no check"}`);
    if (problems.length > 0) {
      fail(1, `${problems.length} check(s) skipped or failed:\n  - ${problems.join("\n  - ")}`);
    } else {
      console.log("[skills-conformance] OK — no check skipped, no check failed");
    }
  } catch (err) {
    fail(2, err instanceof Error ? err.message : String(err));
  } finally {
    if (relay) relay.close();
    stopping = true;
    if (server) server.kill("SIGTERM");
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
}

// Run only when executed (`node scripts/skills-conformance.mjs`), not when a
// test imports evaluateScenario.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
