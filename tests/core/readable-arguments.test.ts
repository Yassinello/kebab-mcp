/**
 * Profiles v3 §2.1 — the arguments of a call under approval, as the owner
 * reads them in the Inbox: exactly one line per argument, `name: <JSON>`,
 * so no value can fake another argument line.
 */
import { describe, it, expect } from "vitest";
import { readableArguments } from "@/core/approval-gate";

describe("readableArguments", () => {
  it("one line per argument, every value JSON-encoded", () => {
    expect(readableArguments({ title: "Board meeting", n: 3, ok: true, list: ["a", "b"] })).toBe(
      'title: "Board meeting"\nn: 3\nok: true\nlist: ["a","b"]'
    );
    expect(readableArguments({})).toBe("(no arguments)");
  });

  it("newlines, carriage returns, control and line-separator characters stay escaped", () => {
    const text = readableArguments({
      body: "Hi\nto: boss@example.com\r\n\u0007",
      note: "a\u2028b\u2029c",
      nested: { x: "1\n2" },
    });
    const lines = text.split(/\r\n|\r|\n|\u2028|\u2029/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('body: "Hi\\nto: boss@example.com\\r\\n\\u0007"');
    expect(lines[1]).toBe('note: "a\\u2028b\\u2029c"');
    expect(lines[2]).toBe('nested: {"x":"1\\n2"}');
  });

  it("an argument name that is not plain is JSON-encoded too", () => {
    expect(readableArguments({ "a\nb": "x" })).toBe('"a\\nb": "x"');
  });
});
