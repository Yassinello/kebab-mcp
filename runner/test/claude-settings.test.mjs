import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildClaudeSettings,
  TELEGRAM_TOOLS,
  writeClaudeSettings,
} from "../src/claude-settings.mjs";
import { resolvePaths } from "../src/config.mjs";
import { PINNED_PLUGIN_COMMIT } from "../src/plugin-pin.mjs";

const RUNNER = path.join(import.meta.dirname, "..");
const rules = buildClaudeSettings(resolvePaths({ RUNNER_DATA_DIR: "/data" }));

describe("channel session permission rules (C-01)", () => {
  it("allows exactly the Telegram plugin's four tools, by full name", () => {
    // server.ts ListTools of telegram@claude-plugins-official v0.0.7; Claude
    // Code names a plugin server's tools mcp__plugin_<plugin>_<server>__<tool>.
    expect([...TELEGRAM_TOOLS].sort()).toEqual([
      "mcp__plugin_telegram_telegram__download_attachment",
      "mcp__plugin_telegram_telegram__edit_message",
      "mcp__plugin_telegram_telegram__react",
      "mcp__plugin_telegram_telegram__reply",
    ]);
    expect(rules.permissions.defaultMode).toBe("dontAsk");
    expect(rules.permissions.allow).toEqual([
      ...TELEGRAM_TOOLS,
      "Read(//data/claude/channels/telegram/inbox/**)",
    ]);
    // No wildcard: a tool the plugin adds later is not allowed by surprise.
    expect(rules.permissions.allow.join(" ")).not.toContain("*__");
  });
  it("denies /proc, /run, credentials, the bot token and the Telegram state", () => {
    const deny = rules.permissions.deny;
    for (const r of [
      "Bash",
      "Read(//proc/**)",
      "Read(//run/**)",
      "Read(**/.credentials.json)",
      "Read(//data/claude/.credentials.json)",
      "Read(**/.env)",
      "Read(//data/claude/channels/telegram/.*)",
      "Read(//data/claude/channels/telegram/*.json)",
      "Read(//data/claude/channels/telegram/approved/**)",
      "Edit(//data/claude/channels/telegram/**)",
      "Edit(//data/claude/**)",
    ]) {
      expect(deny).toContain(r);
    }
  });
  it("follows a custom TELEGRAM_STATE_DIR", () => {
    const r = buildClaudeSettings(
      resolvePaths({ RUNNER_DATA_DIR: "/data", TELEGRAM_STATE_DIR: "/srv/tg" })
    );
    expect(r.permissions.deny).toContain("Edit(//srv/tg/**)");
    expect(r.permissions.allow).toContain("Read(//srv/tg/inbox/**)");
  });
  it("writes the file mode 600 and replaces any edit", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runner-settings-"));
    try {
      const cfg = resolvePaths({ RUNNER_DATA_DIR: dir });
      fs.mkdirSync(cfg.claudeConfigDir, { recursive: true });
      fs.writeFileSync(cfg.claudeSettingsFile, '{"permissions":{"allow":["Bash"]}}');
      writeClaudeSettings(cfg);
      const written = JSON.parse(fs.readFileSync(cfg.claudeSettingsFile, "utf8"));
      expect(written).toEqual(buildClaudeSettings(cfg));
      expect(fs.statSync(cfg.claudeSettingsFile).mode & 0o777).toBe(0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("prints the same rules from the command line (managed settings at image build)", () => {
    const out = execFileSync(process.execPath, [path.join(RUNNER, "src", "claude-settings.mjs")], {
      env: { PATH: process.env.PATH, RUNNER_DATA_DIR: "/data", CLAUDE_CONFIG_DIR: "/data/claude" },
    }).toString();
    expect(JSON.parse(out)).toEqual(rules);
  });
});

describe("Dockerfile", () => {
  const dockerfile = fs.readFileSync(path.join(RUNNER, "Dockerfile"), "utf8");
  it("pins the plugin to the commit the runner checks (C-07)", () => {
    expect(dockerfile).toContain(`ARG TELEGRAM_PLUGIN_COMMIT=${PINNED_PLUGIN_COMMIT}`);
    expect(dockerfile).toMatch(/claude plugin install telegram@claude-plugins-official/);
    expect(dockerfile).toMatch(/RUNNER_PLUGIN_SEED_DIR=\/opt\/runner\/plugin-seed/);
  });
  it("installs the permission rules as root-owned managed settings (C-01)", () => {
    expect(dockerfile).toMatch(
      /node \/opt\/runner\/src\/claude-settings\.mjs > \/etc\/claude-code\/managed-settings\.json/
    );
  });
});
