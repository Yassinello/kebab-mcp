/**
 * MEM-01 — property-based tests of the memory note format, on the model
 * of src/connectors/skills/lib/render.fuzz.test.ts.
 *
 * The generator builds notes out of the pieces a hand-edited note is made
 * of (frontmatter, headings, observations, relations, tasks, fences,
 * prose, CRLF, odd spacing, random unicode) and asserts:
 *
 *   1. parse → write is the identity, for ANY text (lossless);
 *   2. parsing never throws, and every fact id is 8 hex characters and
 *      equals the id of its own line;
 *   3. an append keeps every existing line and every existing fact id,
 *      and adds exactly the new fact;
 *   4. removing a fact removes it and nothing else that is a fact.
 */
import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import {
  appendObservation,
  factId,
  formatObservation,
  parseMemoryNote,
  removeObservation,
  serializeMemoryNote,
} from "./format";

const word = fc.stringMatching(/^[\p{L}\p{N}_-]{1,8}$/u);
const text = fc.oneof(
  fc.string({ maxLength: 30 }),
  fc.array(word, { minLength: 1, maxLength: 6 }).map((w) => w.join(" "))
);

const piece = fc.oneof(
  fc.constant("---"),
  fc.tuple(word, text).map(([k, v]) => `${k}: ${v}`),
  text.map((t) => `# ${t}`),
  fc.constantFrom("## Observations", "## Relations", "## Notes", "### Sub"),
  fc
    .tuple(fc.constantFrom("-", "*", "+", "  -"), word, text, fc.option(word), fc.option(text))
    .map(
      ([b, c, t, tag, ctx]) =>
        `${b} [${c}] ${t}${tag ? ` #${tag}` : ""}${ctx !== null ? ` (${ctx.replace(/[()]/g, "")})` : ""}`
    ),
  fc.tuple(word, text).map(([r, t]) => `- ${r} [[${t.replace(/[[\]]/g, "") || "X"}]]`),
  fc.constantFrom("- [ ] task", "- [x] done", "```", "~~~", "", "   ", "<!-- c -->"),
  text
);

const note = fc
  .tuple(fc.array(piece, { maxLength: 25 }), fc.constantFrom("\n", "\r\n"), fc.boolean())
  .map(([lines, nl, trailing]) => lines.join(nl) + (trailing ? nl : ""));

const anyText = fc.oneof(
  note,
  fc.string({ maxLength: 200 }),
  fc.string({ unit: "grapheme", maxLength: 120 })
);

const newFact = fc.record({
  category: word,
  text: fc.array(word, { minLength: 1, maxLength: 5 }).map((w) => w.join(" ")),
  tags: fc.array(word, { maxLength: 3 }),
  source: fc.array(word, { minLength: 1, maxLength: 3 }).map((w) => w.join(" ")),
  date: fc.constant("2026-12-01"),
});

describe("MEM-01 — fuzz", () => {
  test("MEM-01 — parse then write is lossless for any text", () => {
    fc.assert(
      fc.property(anyText, (t) => {
        expect(serializeMemoryNote(parseMemoryNote(t))).toBe(t);
      }),
      { numRuns: 500 }
    );
  });

  test("MEM-01 — parsing never throws; ids are 8 hex characters of their own line", () => {
    fc.assert(
      fc.property(anyText, (t) => {
        const n = parseMemoryNote(t);
        for (const f of n.facts) {
          expect(f.id).toMatch(/^[0-9a-f]{8}$/);
          expect(f.id).toBe(factId(f.raw));
          expect(n.lines[f.line]).toBe(f.raw);
        }
      }),
      { numRuns: 500 }
    );
  });

  test("MEM-01 — an append keeps every line and every fact id, and adds the fact", () => {
    fc.assert(
      fc.property(note, newFact, (t, f) => {
        const before = parseMemoryNote(t);
        const line = formatObservation(f);
        const next = appendObservation(t, line, f.date);
        const after = parseMemoryNote(next);
        const afterLines = after.lines.map((l) => l.replace(/\r$/, ""));
        for (const l of before.lines) {
          const plain = l.replace(/\r$/, "");
          // `updated:` of the frontmatter is the one line an append may rewrite.
          if (/^updated\s*:/.test(plain)) continue;
          expect(afterLines).toContain(plain);
        }
        const ids = after.facts.map((x) => x.id);
        for (const x of before.facts) expect(ids).toContain(x.id);
        expect(ids).toContain(factId(line));
      }),
      { numRuns: 300 }
    );
  });

  test("MEM-01 — removing a fact removes only that fact", () => {
    fc.assert(
      fc.property(note, newFact, (t, f) => {
        const line = formatObservation(f);
        const withFact = appendObservation(t, line, f.date);
        const id = factId(line);
        const removed = removeObservation(withFact, id, f.date);
        expect(removed).not.toBeNull();
        const left = parseMemoryNote(removed!).facts.map((x) => x.id);
        expect(left).not.toContain(id);
        const others = parseMemoryNote(withFact)
          .facts.map((x) => x.id)
          .filter((x) => x !== id);
        expect(left.sort()).toEqual(others.sort());
      }),
      { numRuns: 300 }
    );
  });
});
