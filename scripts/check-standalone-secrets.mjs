#!/usr/bin/env node
/**
 * D-01 / D-03 (audit v0.1.32): fail when a build output or a container
 * filesystem holds an instance's secrets or data.
 *
 *   node scripts/check-standalone-secrets.mjs [dir]
 *
 * `dir` defaults to `.next/standalone`. In the Dockerfile it runs against
 * the builder's `.next/standalone`; in CI it also runs against the root of
 * a container created from the final image (`docker export`).
 *
 * Refused, anywhere under `dir` (node_modules excluded):
 *   - `.env` and `.env.*` files, except `.env.example`
 *   - a `data/` directory holding files (the filesystem KV, `kv.json`)
 *   - a `backups/` directory holding files (local backups)
 *   - `kv.json` anywhere
 *   - `*.dbrain` files anywhere (a brain export: notes, settings, secrets)
 * An empty `data/` directory is allowed: the image creates `/app/data` as
 * the mount point of its volume.
 *
 * Exit 0 when clean, 1 with the offending paths otherwise, 2 when `dir`
 * does not exist.
 */
import { readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.argv[2] || ".next/standalone";

if (!existsSync(root)) {
  console.error(`[check-standalone-secrets] ${root} does not exist — run the build first.`);
  process.exit(2);
}

const SKIP_DIRS = new Set(["node_modules", "proc", "sys", "dev"]);
const offending = [];

function hasFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (e.isFile()) return true;
    if (e.isDirectory() && hasFiles(join(dir, e.name))) return true;
  }
  return false;
}

function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      if (e.name === "data" && hasFiles(full)) {
        offending.push(`${relative(root, full) || full}/ (instance data)`);
        continue;
      }
      if (e.name === "backups" && hasFiles(full)) {
        offending.push(`${relative(root, full) || full}/ (backups)`);
        continue;
      }
      walk(full);
    } else if (e.isFile() || e.isSymbolicLink()) {
      const isEnv = e.name === ".env" || (e.name.startsWith(".env.") && e.name !== ".env.example");
      if (isEnv) offending.push(`${relative(root, full)} (environment file)`);
      else if (e.name === "kv.json") offending.push(`${relative(root, full)} (filesystem KV)`);
      else if (e.name.endsWith(".dbrain")) offending.push(`${relative(root, full)} (brain export)`);
    }
  }
}

// statSync to fail loudly on a file passed by mistake.
if (!statSync(root).isDirectory()) {
  console.error(`[check-standalone-secrets] ${root} is not a directory.`);
  process.exit(2);
}

walk(root);

if (offending.length > 0) {
  console.error(
    `[check-standalone-secrets] ${root} contains files that must never ship:\n` +
      offending.map((p) => `  - ${p}`).join("\n") +
      "\nRemove them from the build context (.dockerignore) or the trace (next.config.ts outputFileTracingExcludes)."
  );
  process.exit(1);
}
console.log(`[check-standalone-secrets] ${root}: no .env file, no instance data, no backups.`);
