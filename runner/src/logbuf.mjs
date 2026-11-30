// The supervisor's log: the last N lines, every line redacted before it is
// stored, mirrored (redacted too) to stdout for the host's log viewer.

import { stripAnsi } from "./redact.mjs";

export function createLog({ redactor, max = 200, mirror = true, now = () => new Date() }) {
  /** @type {string[]} */
  const lines = [];
  let lastBySource = new Map();

  function push(source, text) {
    for (const raw of String(text).split(/\r?\n|\r/)) {
      const clean = redactor.redact(stripAnsi(raw)).replace(/\s+/g, " ").trim();
      // Skip blank lines and pure drawing (the TUI's animated logo).
      if (!clean || !/[\p{L}\p{N}]/u.test(clean)) continue;
      // A TUI redraws the same line over and over: keep one copy.
      if (lastBySource.get(source) === clean) continue;
      lastBySource.set(source, clean);
      const line = `${now().toISOString()} [${source}] ${clean.slice(0, 500)}`;
      lines.push(line);
      if (lines.length > max) lines.splice(0, lines.length - max);
      if (mirror) process.stdout.write(line + "\n");
    }
  }

  return {
    info: (source, text) => push(source, text),
    lines: () => [...lines],
  };
}
