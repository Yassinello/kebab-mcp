/**
 * Doggybrain rename — Contract test: no new "Kebab House" / "Kebab MCP"
 * product names in code people or models read.
 *
 * Same shape as `no-stray-mymcp.test.ts` (the MyMCP → Kebab precedent).
 * Scans `src/**\/*.ts` + `app/**\/*.{ts,tsx}` + `proxy.ts` (test files and
 * migrations excluded) for the former product names. Comment lines are
 * skipped: comments cite spec phases by their historical name ("Kebab
 * House phase 0" → docs/specs/kebab-house-phase-0.md). Everything else —
 * UI copy, tool descriptions, instructions, log prefixes — reads the name
 * from `PRODUCT.name` / `BRAND.displayName` (src/core/constants/brand.ts).
 *
 * Technical identifiers that keep the "kebab" name on purpose (env vars
 * `KEBAB_*`, cookie, KV keys, tool ids `kebab_*`, `kebab-house` URIs…) are
 * lowercase or hyphenated and do not match: they are listed in brand.ts.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

const FORMER_NAMES = /\bKebab (House|MCP)\b/;

const ALLOWLIST: readonly string[] = [
  // Owns LEGACY_PRODUCT_NAMES (matched when reading data written by older
  // releases, e.g. "chore: sync Kebab House vX.Y.Z" commits).
  "src/core/constants/brand.ts",
];

/**
 * The marketing landing is being rebuilt separately; these files still
 * carry the old name until that lands. Entries may disappear (no
 * existence check); never add a new one.
 */
const PENDING_LANDING: readonly string[] = [
  "app/landing/cta-section.tsx",
  "app/landing/faq.tsx",
  "app/landing/guardrails.tsx",
  "app/landing/hero.tsx",
  "app/landing/how-it-works.tsx",
  "app/landing/open-instance-button.tsx",
];

const ALLOWLIST_BUDGET = ALLOWLIST.length + 1;

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "coverage", "__tests__"]);

function toPosix(rel: string): string {
  return rel.replace(/\\/g, "/");
}

function walk(dir: string, acc: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, acc);
      continue;
    }
    if (!entry.isFile()) continue;
    const rel = toPosix(path.relative(PROJECT_ROOT, full));
    if (!rel.endsWith(".ts") && !rel.endsWith(".tsx")) continue;
    if (/\.(test|spec|e2e\.test)\.tsx?$/.test(rel)) continue;
    if (rel.includes("/migrations/")) continue;
    acc.push(rel);
  }
}

/** A line that is only a comment: `// …`, ` * …`, `/* …`, `{/* … *\/}`. */
function isCommentLine(text: string): boolean {
  return /^\s*(\/\/|\*|\/\*|\{\s*\/\*)/.test(text);
}

function scanFile(file: string): Array<{ line: number; text: string }> {
  const lines = fs.readFileSync(path.join(PROJECT_ROOT, file), "utf8").split(/\r?\n/);
  const hits: Array<{ line: number; text: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? "";
    if (isCommentLine(text)) continue;
    if (FORMER_NAMES.test(text)) hits.push({ line: i + 1, text: text.trim().slice(0, 200) });
  }
  return hits;
}

describe("Doggybrain rename — no stray Kebab House / Kebab MCP names", () => {
  it("src/ + app/ + proxy.ts carry no former product name outside the allowlist", () => {
    const files: string[] = [];
    walk(path.join(PROJECT_ROOT, "src"), files);
    walk(path.join(PROJECT_ROOT, "app"), files);
    if (fs.existsSync(path.join(PROJECT_ROOT, "proxy.ts"))) files.push("proxy.ts");
    expect(files.length).toBeGreaterThan(100);

    const allow = new Set([...ALLOWLIST, ...PENDING_LANDING]);
    const offenders: string[] = [];
    for (const file of files) {
      if (allow.has(file)) continue;
      for (const h of scanFile(file)) offenders.push(`  ${file}:${h.line}  ${h.text}`);
    }
    if (offenders.length > 0) {
      throw new Error(
        `Found ${offenders.length} former product name(s) — use PRODUCT.name / BRAND.displayName ` +
          `from src/core/constants/brand.ts:\n${offenders.join("\n")}`
      );
    }
  });

  it("allowlist stays within budget", () => {
    expect(ALLOWLIST.length).toBeLessThanOrEqual(ALLOWLIST_BUDGET);
  });

  it("every allowlist entry exists", () => {
    for (const rel of ALLOWLIST) {
      expect(fs.existsSync(path.join(PROJECT_ROOT, rel)), `missing: ${rel}`).toBe(true);
    }
  });

  it("self-test — the scan finds the legacy names in brand.ts", () => {
    expect(scanFile("src/core/constants/brand.ts").length).toBeGreaterThan(0);
  });

  it("self-test — comment lines are skipped, code lines are not", () => {
    expect(isCommentLine(" * Kebab House phase 0 (CTX-01)")).toBe(true);
    expect(isCommentLine("  // Kebab House phase 1")).toBe(true);
    expect(isCommentLine('  title: "Kebab House",')).toBe(false);
    expect(FORMER_NAMES.test("[Kebab MCP] boot")).toBe(true);
    expect(FORMER_NAMES.test("kebab_config")).toBe(false);
    expect(FORMER_NAMES.test("KEBAB_TIMEZONE")).toBe(false);
  });
});
