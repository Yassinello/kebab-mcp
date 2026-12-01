import { describe, expect, it, vi } from "vitest";
import { createLog } from "../src/logbuf.mjs";
import { createRedactor, stripAnsi } from "../src/redact.mjs";

describe("redaction", () => {
  const r = createRedactor();
  r.addSecret("correct horse battery staple");

  it("masks registered secrets", () => {
    expect(r.redact("pw is correct horse battery staple!")).toBe("pw is [secret]!");
  });
  it("masks Telegram tokens, Anthropic tokens, Bearer headers and KEY= assignments", () => {
    expect(r.redact("token 123456789:AAHfiqksKZ8abcdefghijklmnopqrstuvwxyz")).toBe(
      "token [telegram-token]"
    );
    expect(r.redact("sk-ant-oat01-abcdefghijklmnop")).toBe("[anthropic-token]");
    expect(r.redact("Authorization: Bearer abc.def.ghi123")).toBe(
      "Authorization: Bearer [redacted]"
    );
    expect(r.redact("TELEGRAM_BOT_TOKEN=whatever")).toBe("TELEGRAM_BOT_TOKEN=[redacted]");
    expect(r.redact("CLAUDE_CODE_OAUTH_TOKEN='x y'")).toBe("CLAUDE_CODE_OAUTH_TOKEN=[redacted]");
  });
  it("masks JSON credential fields, OAuth URL queries and pasted login codes", () => {
    expect(r.redact('{"accessToken":"abc","refreshToken":"def"}')).toBe(
      '{"accessToken":"[redacted]","refreshToken":"[redacted]"}'
    );
    expect(r.redact("visit https://claude.ai/oauth/authorize?code=true&state=abc")).toBe(
      "visit https://claude.ai/oauth/authorize?[redacted]"
    );
    expect(r.redact("x?code=abc&state=def")).toBe("x?code=[redacted]&state=[redacted]");
    expect(r.redact("pasted Abcdefghijklmnopqrstu#Vwxyz12345")).toBe("pasted [login-code]");
  });
  it("leaves ordinary text alone", () => {
    expect(r.redact("Login successful. exit 0")).toBe("Login successful. exit 0");
  });
  it("strips ANSI and OSC sequences", () => {
    expect(stripAnsi("\x1b[31mWelcome\x1b[39m \x1b]8;id=1;https://x\x07link\x1b]8;;\x07")).toBe(
      "Welcome link"
    );
  });
});

describe("log buffer", () => {
  it("keeps the last N redacted lines, deduplicates TUI redraws", () => {
    const r = createRedactor();
    r.addSecret("supersecret-value");
    const log = createLog({ redactor: r, max: 3, mirror: false, now: () => new Date(0) });
    log.info("a", "one supersecret-value");
    log.info("a", "one supersecret-value");
    log.info("a", "\x1b[2mtwo\x1b[22m\nthree\r\nfour");
    const lines = log.lines();
    expect(lines).toHaveLength(3);
    expect(lines.join("\n")).not.toContain("supersecret");
    expect(lines.at(-1)).toBe("1970-01-01T00:00:00.000Z [a] four");
  });
});

describe("buffered log stream (C-04)", () => {
  const TOKEN = "123456789:AAHfiqksKZ8abcdefghijklmnopqrstuvwxyz";
  it("redacts a secret cut across two chunks", () => {
    const r = createRedactor();
    r.addSecret("supersecret-value-123");
    const log = createLog({ redactor: r, mirror: false });
    const s = log.stream("login");
    s.write("token is 123456789:AAHfiqksKZ8abc");
    s.write("defghijklmnopqrstuvwxyz and pw supersec");
    s.write("ret-value-123\nnext line\n");
    const text = log.lines().join("\n");
    expect(text).not.toContain("AAHfiqks");
    expect(text).not.toContain("defghijklmnop");
    expect(text).not.toContain("ret-value-123");
    expect(text).toContain("[telegram-token]");
    expect(text).toContain("[secret]");
    expect(text).toContain("next line");
  });
  it("flushes an unfinished line once the process goes quiet, redacted", () => {
    vi.useFakeTimers();
    try {
      const log = createLog({ redactor: createRedactor(), mirror: false });
      const s = log.stream("login");
      s.write(`Paste code here if prompted > ${TOKEN.slice(0, 20)}`);
      vi.advanceTimersByTime(500);
      s.write(TOKEN.slice(20));
      expect(log.lines()).toEqual([]);
      vi.advanceTimersByTime(1000);
      expect(log.lines()).toHaveLength(1);
      expect(log.lines()[0]).toContain("[telegram-token]");
      expect(log.lines()[0]).not.toContain("AAHfiqks");
    } finally {
      vi.useRealTimers();
    }
  });
  it("mirrors to stdout only redacted lines", () => {
    const writes = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((x) => {
      writes.push(String(x));
      return true;
    });
    try {
      const log = createLog({ redactor: createRedactor(), mirror: true });
      const s = log.stream("x");
      s.write(`a ${TOKEN.slice(0, 15)}`);
      s.write(`${TOKEN.slice(15)} b\n`);
    } finally {
      spy.mockRestore();
    }
    expect(writes.join("")).not.toContain("AAHfiqks");
    expect(writes.join("")).toContain("[telegram-token]");
  });
});
