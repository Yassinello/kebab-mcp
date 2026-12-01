/**
 * D-01 / D-03 + 2026-12 review — nothing of an instance's data ships in a
 * build: `process.cwd()` path joins in server code carry
 * `turbopackIgnore` (else the tracer copies the repository into
 * `.next/standalone`), and the post-build check refuses `.dbrain` exports
 * and `backups/` as well as `.env` and `data/`.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const SCRIPT = join(process.cwd(), "scripts", "check-standalone-secrets.mjs");
const dirs: string[] = [];

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "standalone-check-"));
  dirs.push(root);
  for (const [p, content] of Object.entries(files)) {
    const full = join(root, p);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

function check(root: string): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("check-standalone-secrets", () => {
  it("passes a clean tree", () => {
    expect(check(tree({ "server.js": "", ".env.example": "" })).status).toBe(0);
  });

  it("refuses a brain export anywhere", () => {
    const r = check(tree({ "server.js": "", "exports/me.dbrain": "zip" }));
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/me\.dbrain/);
  });

  it("refuses a backups/ directory holding files", () => {
    const r = check(tree({ "server.js": "", "backups/2026-12-01.json": "{}" }));
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/backups/);
  });

  it("still refuses .env and data/", () => {
    expect(check(tree({ ".env": "X=1" })).status).toBe(1);
    expect(check(tree({ "data/kv.json": "{}" })).status).toBe(1);
  });
});

describe("process.cwd() path joins are hidden from the tracer", () => {
  it("first-run-edge.ts marks every resolve(process.cwd(), …) with turbopackIgnore", () => {
    const src = readFileSync(join(process.cwd(), "src/core/first-run-edge.ts"), "utf8");
    const calls = src.match(/resolve\([^)]*process\.cwd\(\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c, c).toContain("/* turbopackIgnore: true */");
  });
});
