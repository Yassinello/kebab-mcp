// The supervisor's log: the last N lines, every line redacted before it is
// stored, mirrored (redacted too) to stdout for the host's log viewer.
//
// Only supervisor events and the output of setup commands go here, never
// what the channel session prints (that is the conversation, finding C-03).
//
// A subprocess writes in chunks that can cut a secret in two (C-04):
// `stream(source)` keeps the unfinished line until its end arrives, or until
// the process has been quiet for a moment, and only then redacts and logs it.

import { stripAnsi } from "./redact.mjs";

const IDLE_FLUSH_MS = 1000;
const MAX_PENDING = 16 * 1024;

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

  /**
   * A line-buffered writer for a subprocess's output.
   * @param {string} source
   * @param {{ idleMs?: number }} [opts]
   */
  function stream(source, { idleMs = IDLE_FLUSH_MS } = {}) {
    let pending = "";
    let timer = null;
    const flush = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (pending) push(source, pending);
      pending = "";
    };
    return {
      write(chunk) {
        pending += String(chunk);
        const cut = Math.max(pending.lastIndexOf("\n"), pending.lastIndexOf("\r"));
        if (cut >= 0) {
          push(source, pending.slice(0, cut));
          pending = pending.slice(cut + 1);
        }
        if (pending.length > MAX_PENDING) flush();
        if (timer) clearTimeout(timer);
        timer = pending ? setTimeout(flush, idleMs) : null;
        timer?.unref?.();
      },
      flush,
    };
  }

  return {
    info: (source, text) => push(source, text),
    stream,
    lines: () => [...lines],
  };
}
