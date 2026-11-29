/**
 * MEM-05 — the recall evaluation in CI: the sample vault and its 20
 * questions reach the spec threshold (16/20 in the first 5 results), and
 * the instance mode reads the memory_recall output it gets over MCP.
 */
import { describe, it, expect } from "vitest";
import {
  SAMPLE_DIR,
  SAMPLE_QUESTIONS,
  SAMPLE_THRESHOLD,
  evaluateRecall,
  formatReport,
  loadQuestions,
  loadVaultDir,
  localRecaller,
  refsFromRecallText,
} from "./eval";
import { parseMemoryNote } from "@/connectors/memory/lib/format";
import { frameText } from "@/core/untrusted-content";

describe("MEM-05 — recall evaluation", () => {
  const notes = loadVaultDir(SAMPLE_DIR);
  const questions = loadQuestions(SAMPLE_QUESTIONS);

  it("MEM-05 — the sample: 20+ notes in the memory format, 20 questions with an existing note", () => {
    expect(notes.length).toBeGreaterThanOrEqual(20);
    for (const n of notes) {
      expect(n.path).toMatch(/^Memory\/[a-z0-9-]+\.md$/);
      const parsed = parseMemoryNote(n.content);
      expect(parsed.frontmatter, n.path).toMatchObject({ type: "memory" });
      expect(parsed.facts.length, n.path).toBeGreaterThan(0);
      for (const f of parsed.facts) expect(f.source, f.raw).not.toBeNull();
    }
    expect(questions).toHaveLength(20);
    const paths = new Set(notes.map((n) => n.path));
    for (const q of questions) expect(paths.has(q.expected), q.expected).toBe(true);
  });

  it(`MEM-05 — recall@5 on the sample is at least ${SAMPLE_THRESHOLD}/20`, async () => {
    const report = await evaluateRecall(questions, localRecaller(notes));
    expect(report.total).toBe(20);
    expect(report.hits, formatReport(report)).toBeGreaterThanOrEqual(SAMPLE_THRESHOLD);
  });

  it("MEM-05 — instance mode: facts are read from the memory_recall text, framed blocks included", () => {
    const trusted = JSON.stringify({
      count: 1,
      facts: [{ id: "1", subject: "Maria Dupont", fact: "x", path: "Memory/maria-dupont.md" }],
    });
    const framed = frameText(
      JSON.stringify({
        facts: [{ id: "2", subject: "Rumour", fact: "y", path: "Memory/rumour.md" }],
      }),
      "memory_recall"
    );
    expect(refsFromRecallText([trusted, framed])).toEqual([
      { subject: "Maria Dupont", path: "Memory/maria-dupont.md" },
      { subject: "Rumour", path: "Memory/rumour.md" },
    ]);
  });
});
