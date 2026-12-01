import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareClaudeState, prepareSessionDir } from "../src/channel.mjs";
import { resolvePaths } from "../src/config.mjs";

const dirs = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "runner-session-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("channel session folder", () => {
  it("is a dedicated folder of the data volume, emptied at every start", () => {
    const data = tmp();
    const cfg = resolvePaths({ RUNNER_DATA_DIR: data });
    expect(cfg.sessionDir).toBe(path.join(data, "session"));
    fs.mkdirSync(path.join(cfg.sessionDir, "left", "over"), { recursive: true });
    fs.writeFileSync(path.join(cfg.sessionDir, "notes.txt"), "x");
    prepareClaudeState(cfg);
    expect(fs.readdirSync(cfg.sessionDir)).toEqual([]);
    expect(fs.statSync(cfg.sessionDir).mode & 0o777).toBe(0o700);
    // Claude Code's state, the Telegram state and HOME are elsewhere.
    for (const other of [cfg.claudeConfigDir, cfg.telegramStateDir, cfg.homeDir]) {
      expect(path.relative(cfg.sessionDir, other).startsWith("..")).toBe(true);
    }
    const state = JSON.parse(
      fs.readFileSync(path.join(cfg.claudeConfigDir, ".claude.json"), "utf8")
    );
    expect(state.projects[cfg.sessionDir].hasTrustDialogAccepted).toBe(true);
  });

  it("refuses a session folder that overlaps a folder holding state", () => {
    const data = tmp();
    const cfg = {
      ...resolvePaths({ RUNNER_DATA_DIR: data }),
      claudeConfigDir: path.join(data, "session", "claude"),
    };
    expect(() => prepareSessionDir(cfg)).toThrow(/overlaps/);
  });
});
