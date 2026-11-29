/**
 * MEM-01 — the memory note format: parse, write, round-trip, ids.
 */
import { describe, it, expect } from "vitest";
import {
  appendObservation,
  factId,
  formatObservation,
  newMemoryNote,
  parseMemoryNote,
  removeObservation,
  replaceObservation,
  serializeMemoryNote,
  subjectPath,
  subjectSlug,
} from "./format";

const SPEC_NOTE = `---
title: Maria Dupont
type: memory
updated: 2026-11-29
---

# Maria Dupont

## Observations

- [préférence] Préfère les réunions le matin #agenda (source: Telegram, 2026-11-29)

## Relations

- travaille_chez [[Cartelis]]
`;

/** Edited by hand in Obsidian: CRLF, `*` bullets, prose, a task, code, odd spacing. */
const HAND_EDITED = [
  "---",
  "title: Tom Becker",
  "aliases: [Tom]",
  "---",
  "# Tom Becker",
  "",
  "Some prose the user wrote, kept as is.",
  "",
  "## Observations",
  "*   [role]   CTO of Northwind Labs   (source: kickoff, 2026-10-02)",
  "- [x] a Markdown task, not a fact",
  "- [diet] Vegetarian",
  "- not an observation at all",
  "```",
  "- [code] inside a fence is not a fact",
  "```",
  "<!-- a comment -->",
  "## Relations",
  "- works_at [[Northwind Labs]]",
  "- [weird] a bracket line under Relations",
  "",
].join("\r\n");

describe("MEM-01 — parsing", () => {
  it("MEM-01 — reads the spec example: title, fact fields, relation", () => {
    const note = parseMemoryNote(SPEC_NOTE);
    expect(note.title).toBe("Maria Dupont");
    expect(note.frontmatter).toMatchObject({ type: "memory" });
    expect(note.facts).toHaveLength(1);
    expect(note.facts[0]).toMatchObject({
      category: "préférence",
      text: "Préfère les réunions le matin",
      tags: ["agenda"],
      context: "source: Telegram, 2026-11-29",
      source: "Telegram",
      date: "2026-11-29",
    });
    expect(note.relations).toEqual([
      expect.objectContaining({ relation: "travaille_chez", target: "Cartelis" }),
    ]);
  });

  it("MEM-01 — a hand-edited note: only real observations are facts", () => {
    const note = parseMemoryNote(HAND_EDITED);
    expect(note.title).toBe("Tom Becker");
    expect(note.facts.map((f) => [f.category, f.text])).toEqual([
      ["role", "CTO of Northwind Labs"],
      ["diet", "Vegetarian"],
    ]);
    expect(note.facts[1]!.source).toBeNull();
    expect(note.relations.map((r) => r.target)).toEqual(["Northwind Labs"]);
  });

  it("MEM-01 — the title falls back to the first heading", () => {
    expect(parseMemoryNote("# Léa\n\n- [date] 2 juillet\n").title).toBe("Léa");
    expect(parseMemoryNote("- [date] 2 juillet\n").title).toBeNull();
  });
});

describe("MEM-01 — lossless round-trip", () => {
  for (const [name, text] of [
    ["spec note", SPEC_NOTE],
    ["hand-edited note (CRLF)", HAND_EDITED],
    ["empty", ""],
    ["no trailing newline", "# X\n- [a] b"],
    ["broken frontmatter", "---\ntitle: [unclosed\n---\n- [a] b\n"],
  ] as const) {
    it(`MEM-01 — parse then write gives the same bytes: ${name}`, () => {
      expect(serializeMemoryNote(parseMemoryNote(text))).toBe(text);
    });
  }

  it("MEM-01 — an append keeps every other line byte for byte", () => {
    const line = formatObservation({
      category: "contact",
      text: "Joignable sur Telegram",
      source: "conversation",
      date: "2026-12-01",
    });
    const next = appendObservation(HAND_EDITED, line, "2026-12-01");
    const before = HAND_EDITED.split("\r\n");
    const after = next.split("\n").map((l) => l.replace(/\r$/, ""));
    // One line added in the Observations section, one `updated:` line in the frontmatter.
    expect(after).toHaveLength(before.length + 2);
    expect(after.filter((l) => !before.includes(l)).sort()).toEqual(
      [line, "updated: 2026-12-01"].sort()
    );
    for (const l of before) expect(after).toContain(l);
    // Added after the last fact, inside the section, with the note's CRLF.
    expect(next).toContain(`- [diet] Vegetarian\r\n${line}\r\n`);
    expect(parseMemoryNote(next).facts.map((f) => f.text)).toContain("Joignable sur Telegram");
  });

  it("MEM-01 — append into a note without an Observations section creates it", () => {
    const next = appendObservation("# Yoga\n\nNotes.\n", "- [horaire] Mardi 19 h", "2026-12-01");
    expect(next).toBe("# Yoga\n\nNotes.\n\n## Observations\n\n- [horaire] Mardi 19 h\n");
  });

  it("MEM-01 — append into an empty Observations section", () => {
    const next = appendObservation(
      "---\ntitle: X\nupdated: 2025-01-01\n---\n## Observations\n\n## Relations\n- a [[B]]\n",
      "- [a] b",
      "2026-12-01"
    );
    expect(next).toBe(
      "---\ntitle: X\nupdated: 2026-12-01\n---\n## Observations\n\n- [a] b\n\n## Relations\n- a [[B]]\n"
    );
  });

  it("MEM-01 — a new note is in the spec format and parses back", () => {
    const line = formatObservation({
      category: "préférence",
      text: "Préfère les réunions le matin",
      tags: ["agenda"],
      source: "Telegram",
      date: "2026-11-29",
    });
    const note = newMemoryNote("Maria Dupont", line, "2026-11-29");
    expect(note).toBe(SPEC_NOTE.split("\n## Relations")[0]!.replace(/\n$/, "") + "\n");
    expect(parseMemoryNote(note).facts[0]!.text).toBe("Préfère les réunions le matin");
  });
});

describe("MEM-01 — fact ids", () => {
  it("MEM-01 — 8 hex characters of the SHA-256 of the normalised line", () => {
    const id = factId("- [a] b (source: c, 2026-01-01)");
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    // Normalisation: spacing, bullet, trailing CR, NFC.
    expect(factId("*   [a]  b   (source: c, 2026-01-01)\r")).toBe(id);
    expect(factId("- [é] x")).toBe(factId("- [é] x"));
    expect(factId("- [a] b (source: c, 2026-01-02)")).not.toBe(id);
  });

  it("MEM-01 — ids are stable across parses and edits elsewhere in the note", () => {
    const ids = parseMemoryNote(HAND_EDITED).facts.map((f) => f.id);
    const edited = appendObservation(HAND_EDITED, "- [new] fact", "2026-12-02");
    const after = parseMemoryNote(edited).facts.map((f) => f.id);
    expect(after.slice(0, 2)).toEqual(ids);
    expect(parseMemoryNote(HAND_EDITED).facts.map((f) => f.id)).toEqual(ids);
  });

  it("MEM-01 — replace and remove act on the line of that id only", () => {
    const [role, diet] = parseMemoryNote(HAND_EDITED).facts;
    const replaced = replaceObservation(HAND_EDITED, diet!.id, "- [diet] Vegan", "2026-12-03")!;
    expect(replaced).toContain("- [diet] Vegan\r\n");
    expect(replaced).not.toContain("Vegetarian");
    expect(replaced).toContain(role!.raw);
    const removed = removeObservation(HAND_EDITED, role!.id, "2026-12-03")!;
    expect(parseMemoryNote(removed).facts.map((f) => f.text)).toEqual(["Vegetarian"]);
    expect(removed).toContain("Some prose the user wrote, kept as is.");
    expect(replaceObservation(HAND_EDITED, "00000000", "- [a] b", "2026-12-03")).toBeNull();
    expect(removeObservation(HAND_EDITED, "00000000", "2026-12-03")).toBeNull();
  });
});

describe("MEM-01 — writing a line", () => {
  it("MEM-01 — a fact is one line; a trailing parenthesis of the text is not read as its source", () => {
    const line = formatObservation({
      category: "a]b",
      text: "Line one\nline two (aside)",
      tags: ["#ok tag"],
      source: "chat (Slack)",
      date: "2026-12-01",
    });
    expect(line).toBe("- [ab] Line one line two [aside] #ok-tag (source: chat Slack, 2026-12-01)");
    expect(parseMemoryNote(line).facts[0]).toMatchObject({
      category: "ab",
      text: "Line one line two [aside]",
      tags: ["ok-tag"],
      source: "chat Slack",
      date: "2026-12-01",
    });
  });

  it("MEM-01 — slug and path from the subject", () => {
    expect(subjectSlug("Maria Dupont")).toBe("maria-dupont");
    expect(subjectSlug("  Projet Hermès !")).toBe("projet-hermes");
    expect(subjectPath("Léa")).toBe("Memory/lea.md");
    expect(subjectPath("!!!")).toBeNull();
  });
});

describe("U14 — a fact's date is written once", () => {
  it("U14 — a source that already ends with the date does not get it twice", () => {
    const line = formatObservation({
      category: "preference",
      text: "Prefers morning meetings",
      source: "Telegram, 2026-11-29",
      date: "2026-11-29",
    });
    expect(line).toBe("- [preference] Prefers morning meetings (source: Telegram, 2026-11-29)");
    expect(parseMemoryNote(line).facts[0]).toMatchObject({
      source: "Telegram",
      date: "2026-11-29",
    });
  });

  it("U14 — a source dated another day keeps its own date, once", () => {
    const line = formatObservation({
      category: "event",
      text: "Kickoff held",
      source: "kickoff notes 2026-11-20",
      date: "2026-11-29",
    });
    expect(line).toBe("- [event] Kickoff held (source: kickoff notes, 2026-11-20)");
    expect(parseMemoryNote(line).facts[0]).toMatchObject({
      source: "kickoff notes",
      date: "2026-11-20",
    });
  });

  it("U14 — a line written before the fix stays readable and is kept byte for byte", () => {
    const old = "- [preference] Prefers mornings (source: Telegram, 2026-11-29, 2026-11-29)";
    const note = parseMemoryNote(old);
    expect(note.facts[0]).toMatchObject({
      source: "Telegram",
      date: "2026-11-29",
      raw: old,
    });
    expect(serializeMemoryNote(note)).toBe(old);
  });
});
