/**
 * Lot D — SKX-05 (official conformance suite, run by a repo script and by CI)
 * and SKX-06 (the docs describe the native channel; the relay and the
 * `skills_*` tools stay).
 *
 * The suite itself needs a running server and the network, so it runs in
 * its own CI job (`skills-conformance`). What is pinned here is everything
 * around it: the verdict logic (a SKIPPED check is a failure), the pinned
 * suite version, the scenarios, and the CI wiring.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONFORMANCE_PACKAGE,
  SCENARIOS,
  evaluateScenario,
} from "../../scripts/skills-conformance.mjs";
import { skillsConnector } from "@/connectors/skills/manifest";
import { relaySkillMd, masterRelaySkillMd } from "@/connectors/skills/lib/bundle";

const root = process.cwd();
const read = (...p: string[]) => readFileSync(join(root, ...p), "utf8");

const ok = (id: string) => ({ id, status: "SUCCESS", description: `${id} holds` });

describe("SKX-05 — conformance script verdict", () => {
  it("SKX-05 — passes only when every check succeeded and the suite exited 0", () => {
    const v = evaluateScenario("sep-2640-skills-manifest", [ok("a"), ok("b")], 0);
    expect(v.problems).toEqual([]);
    expect(v.counts).toEqual({ SUCCESS: 2 });
  });

  it("SKX-05 — fails when a check is SKIPPED (undeclared extension, empty listing)", () => {
    const v = evaluateScenario(
      "sep-2640-skills-enumeration",
      [
        ok("sep-2640-skills-list-implemented"),
        {
          id: "sep-2640-entry-uri-required",
          status: "SKIPPED",
          description: "skills/list returned no entries",
        },
      ],
      0 // the suite itself exits 0 on skips
    );
    expect(v.counts).toEqual({ SUCCESS: 1, SKIPPED: 1 });
    expect(v.problems).toEqual([
      "sep-2640-skills-enumeration: SKIPPED sep-2640-entry-uri-required — skills/list returned no entries",
    ]);
  });

  it("SKX-05 — fails when a check failed, with the suite's own message", () => {
    const v = evaluateScenario(
      "sep-2640-skills-directory",
      [
        ok("a"),
        {
          id: "sep-2640-directory-read-invalid-params",
          status: "FAILURE",
          description: "MUST return -32602",
          errorMessage: "got -32603",
        },
      ],
      1
    );
    expect(v.problems).toEqual([
      "sep-2640-skills-directory: FAILURE sep-2640-directory-read-invalid-params — got -32603",
    ]);
  });

  it("SKX-05 — fails when a scenario produced no check, or the suite exited non-zero", () => {
    expect(evaluateScenario("s", [], 0).problems).toEqual([
      "s: no check was produced (exit code 0)",
    ]);
    expect(evaluateScenario("s", [ok("a")], 3).problems).toEqual([
      "s: the suite exited with code 3",
    ]);
    // Warnings and informational checks do not fail the run.
    const v = evaluateScenario(
      "s",
      [ok("a"), { id: "w", status: "WARNING" }, { id: "i", status: "INFO" }],
      0
    );
    expect(v.problems).toEqual([]);
  });
});

describe("SKX-05 — pinned suite, scenarios and CI wiring", () => {
  it("SKX-05 — the suite version is pinned to an exact release", () => {
    expect(CONFORMANCE_PACKAGE).toMatch(
      /^@modelcontextprotocol\/conformance@\d+\.\d+\.\d+(-[0-9a-z.]+)?$/
    );
    expect(CONFORMANCE_PACKAGE).not.toMatch(/latest|\^|~|\*|>|</);
  });

  it("SKX-05 — the three SEP-2640 server scenarios are run", () => {
    expect(SCENARIOS).toEqual([
      "sep-2640-skills-enumeration",
      "sep-2640-skills-manifest",
      "sep-2640-skills-directory",
    ]);
  });

  it("SKX-05 — the script seeds a skill with bundled files, some in a subdirectory", () => {
    const script = read("scripts", "skills-conformance.mjs");
    expect(script).toContain('"/api/config/skills"');
    expect(script).toMatch(/\/api\/config\/skills\/\$\{sample\.id\}\/files/);
    expect(script).toMatch(/"references\/guide\.md"/);
    expect(script).toMatch(/"templates\/regional\/fr\.md"/);
    // Against a real server, on throw-away storage.
    expect(script).toContain('"start"');
    expect(script).toContain("MYMCP_KV_PATH");
  });

  it("SKX-05 — CI runs the script against a built server, in an upstream-only job", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["test:skills-conformance"]).toBe("node scripts/skills-conformance.mjs");

    const ci = read(".github", "workflows", "ci.yml");
    const job = /^ {2}skills-conformance:\n([\s\S]*?)(?=^ {2}[A-Za-z0-9_-]+:\s*$|(?![\s\S]))/m.exec(
      ci
    );
    expect(job, "ci.yml has a skills-conformance job").not.toBeNull();
    const body = job![1]!;
    expect(body).toContain(
      "    if: github.repository == 'Yassinello/doggybrain' || github.repository == 'Yassinello/kebab-mcp'"
    );
    const build = body.indexOf("npm run build");
    const suite = body.indexOf("npm run test:skills-conformance");
    expect(build).toBeGreaterThan(-1);
    expect(suite).toBeGreaterThan(build);
  });
});

describe("SKX-06 — docs describe the native channel; relay and tools stay", () => {
  const clients = read("docs", "CLIENTS.md");
  const adr = read("docs", "adr", "0003-skills-hub-over-mcp.md");

  it("SKX-06 — docs/CLIENTS.md documents the extension and the client matrix", () => {
    expect(clients).toContain("## Native skills (MCP skills extension)");
    expect(clients).toContain("io.modelcontextprotocol/skills");
    for (const method of ["skills/list", "skills/get", "resources/directory/read"]) {
      expect(clients, method).toContain(method);
    }
    // Official client matrix, November 2026 — the table of that section.
    const section = clients.split("## Native skills (MCP skills extension)")[1]!.split("\n## ")[0]!;
    const row = (client: string) =>
      section.split("\n").find((l) => l.startsWith("|") && l.includes(client)) ?? "";
    expect(row("**Claude** (web)")).toMatch(/Yes, public beta/);
    expect(row("**Claude Code**")).toMatch(/Yes, public beta/);
    expect(row("**Claude Code**")).toContain("v2.1.331");
    expect(row("**Claude Code**")).toContain("2026-07-28");
    expect(row("GitHub Copilot")).toMatch(/\| Yes\s+\|/);
    expect(row("**ChatGPT**")).toMatch(/Partial, rolled back/);
    expect(row("**Cursor**, **Claude Desktop**")).toMatch(/Not listed/);
    // What a 2025 client gets, tags, remote skills, invalid names.
    expect(clients).toMatch(/2025 client .* sees no change/);
    expect(clients).toContain('"dynamic"');
    expect(clients).toContain("Tools only");
  });

  it("SKX-06 — ADR 0003 is amended with the native channel", () => {
    expect(adr).toContain("## Amendment — 2026-11-29: the native channel");
    expect(adr).toContain("io.modelcontextprotocol/skills");
    expect(adr).toContain("ext-skills");
    expect(adr).toMatch(/Only for the 2026-07-28 generation/);
    expect(adr).toMatch(/resources: "dynamic"/);
    expect(adr).toContain("scripts/skills-conformance.mjs");
  });

  it("SKX-06 — the relay skill and the skills_* tools are still there", () => {
    const tools = skillsConnector.tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["skills_list", "skill_load", "skill_read_file"]));
    expect(relaySkillMd("meeting-prep", "Prepare a meeting")).toContain("skill_load");
    expect(masterRelaySkillMd(["meeting-prep"])).toContain("skills_list");
    // And both docs say so.
    expect(clients).toMatch(/`skills_list`, `skill_load` and `skill_read_file`.*all stay/);
    expect(adr).toMatch(/The other three channels stay, unchanged/);
  });
});
