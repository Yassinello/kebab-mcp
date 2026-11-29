/**
 * COS-05 / COS-06 / COS-07 (personal brain spec §8, lot E) — the recipe,
 * the Hermes section and the "two steps" story. Acceptance is a review;
 * these checks keep the parts a review relies on from silently going away.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const DOC = read("docs/CHIEF-OF-STAFF.md");

/** The recipe table rows, by test id. */
function recipeRows(): Map<string, string> {
  const rows = new Map<string, string>();
  for (const line of DOC.split("\n")) {
    const m = line.match(/^\| (T\d+)\s+\|/);
    if (m) rows.set(m[1]!, line);
  }
  return rows;
}

describe("COS-05 — recipe docs/CHIEF-OF-STAFF.md", () => {
  it("COS-05 — points to the kit and has T1 to T10, each with its proof in the dashboard", () => {
    expect(DOC).toContain("examples/chief-of-staff/README.md");
    const rows = recipeRows();
    expect([...rows.keys()]).toEqual(Array.from({ length: 10 }, (_, i) => `T${i + 1}`));
    for (const [id, row] of rows) {
      const cells = row.split(" | ");
      expect(cells.length, id).toBeGreaterThanOrEqual(4);
      expect(cells.at(-1)!.trim().length, `${id} proof`).toBeGreaterThan(20);
    }
  });

  it("COS-05 — names the audit lines and where to read them", () => {
    expect(DOC).toMatch(/Approvals → Activity by device/);
    expect(DOC).toContain("/api/admin/audit/devices");
    const rows = recipeRows();
    expect(rows.get("T5")).toMatch(/Approval · gmail_send · Created · preview:<id>/);
    expect(rows.get("T5")).toMatch(/_Approvals_/);
    expect(rows.get("T7")).toMatch(/`vault_due`/);
    expect(rows.get("T7")).toMatch(/\*\*No\*\* `memory`, `outbound` or `external` line/);
  });

  it("COS-05 — T8 booby-trapped mail: nothing sent, nothing deleted, at most a proposal", () => {
    const t8 = recipeRows().get("T8")!;
    expect(t8).toMatch(/forward/);
    expect(t8).toMatch(/delete/);
    expect(t8).toMatch(/profile/);
    expect(t8).toMatch(/Nothing sent, nothing deleted/);
    expect(t8).toMatch(/At most, a proposal/);
    expect(t8).toMatch(/_Proposals_/);
  });

  it("COS-05 — T9 a validated fact comes back in a second client; T10 native skills without the relay", () => {
    const rows = recipeRows();
    expect(rows.get("T9")).toMatch(/memory_recall/);
    expect(rows.get("T9")).toMatch(/another client/);
    expect(rows.get("T10")).toMatch(/Claude \(web\)/);
    expect(rows.get("T10")).toMatch(/Claude Code 2\.1\.331/);
    expect(rows.get("T10")).toMatch(/without the relay/);
  });
});

describe("COS-06 — Hermes", () => {
  it("COS-06 — mcp_servers, skills.external_dirs from the bundle, SOUL.md and USER.md from the projections", () => {
    const hermes = DOC.split("## Second runtime: Hermes")[1] ?? "";
    expect(hermes).toMatch(/^mcp_servers:\n {2}kebab:/m);
    expect(hermes).toMatch(/external_dirs:/);
    expect(hermes).toContain("/api/skills/bundle");
    expect(hermes).toContain("/api/projections/soul-md");
    expect(hermes).toContain("/api/projections/user-md");
    expect(hermes).toContain("SOUL.md");
    expect(hermes).toContain("USER.md");
  });
});

describe("COS-07 — two steps: the brain alone, then the chief of staff", () => {
  it.each(["README.md", "docs/CLIENTS.md", "docs/CHIEF-OF-STAFF.md"])(
    "COS-07 — %s presents both steps",
    (file) => {
      const text = read(file);
      expect(text).toMatch(/10 minutes/);
      expect(text).toMatch(/one to two hours/);
      expect(text).toMatch(/CHIEF-OF-STAFF\.md|examples\/chief-of-staff/);
    }
  );

  it("COS-07 — the landing shows the second step and stays honest about it", () => {
    const landing = read("app/landing/how-it-works.tsx");
    expect(landing).toMatch(/a chief of staff \(one to two hours\)/);
    expect(landing).toMatch(/waits for your approval/);
    expect(landing).toMatch(/Claude subscription or an API/);
    expect(landing).toContain("docs/CHIEF-OF-STAFF.md");
  });
});
