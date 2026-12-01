// Permission rules of the Telegram channel session (finding C-01).
//
// The session runs in `dontAsk`: any tool not allowed here is refused
// without a prompt. Without these rules Claude cannot even call the
// plugin's `reply` tool, and the bot stays mute.
//
// Tool names checked against the plugin source (telegram@claude-plugins-official
// v0.0.7, server.ts ListTools: reply, react, download_attachment,
// edit_message) and against Claude Code 2.1.33x, which names a plugin's MCP
// server `plugin:<plugin>:<server>` and its tools `mcp__plugin_telegram_telegram__<tool>`.
//
// Written two ways, from the same function:
//   - at image build, as root, to /etc/claude-code/managed-settings.json
//     (the session's user cannot change it);
//   - at every channel start, to $CLAUDE_CONFIG_DIR/runner-settings.json,
//     passed with --settings (covers a local run and custom folders).
//
//   node src/claude-settings.mjs    prints the rules for the current env

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolvePaths } from "./config.mjs";

const PLUGIN_TOOL_PREFIX = "mcp__plugin_telegram_telegram__";
export const TELEGRAM_TOOLS = Object.freeze(
  ["reply", "react", "edit_message", "download_attachment"].map((t) => PLUGIN_TOOL_PREFIX + t)
);

// `//abs/path` is an absolute path in Claude Code permission rules.
const abs = (p) => "/" + path.resolve(p);

/**
 * @param {{ claudeConfigDir: string, telegramStateDir: string }} paths
 */
export function buildClaudeSettings({ claudeConfigDir, telegramStateDir }) {
  const state = abs(telegramStateDir);
  const config = abs(claudeConfigDir);
  return {
    permissions: {
      defaultMode: "dontAsk",
      allow: [
        ...TELEGRAM_TOOLS,
        // Photos and downloaded attachments land in <state>/inbox: the
        // plugin tells Claude to Read them. Nothing else in <state>.
        `Read(${state}/inbox/**)`,
      ],
      // A deny rule wins over any allow rule, from any settings file.
      deny: [
        "Bash",
        "Read(//proc/**)",
        "Read(//run/**)",
        "Read(**/.credentials.json)",
        `Read(${config}/.credentials.json)`,
        "Read(**/.env)",
        // The Telegram state folder, except inbox/: the bot token (.env),
        // the allowlist (access.json and its backups), approvals, pid.
        `Read(${state}/.*)`,
        `Read(${state}/*.json)`,
        `Read(${state}/*.json.*)`,
        `Read(${state}/approved/**)`,
        `Read(${state}/bot.pid)`,
        // No writing to Claude Code's own config (these rules, the login,
        // the plugin) nor to the Telegram state.
        `Edit(${config}/**)`,
        `Edit(${state}/**)`,
        "Edit(//proc/**)",
        "Edit(//run/**)",
      ],
    },
  };
}

/** Write the rules for the channel session, mode 600, replacing any edit. */
export function writeClaudeSettings(cfg) {
  const file = cfg.claudeSettingsFile;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(buildClaudeSettings(cfg), null, 2) + "\n", {
    mode: 0o600,
  });
  fs.renameSync(tmp, file);
  return file;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.stdout.write(JSON.stringify(buildClaudeSettings(resolvePaths()), null, 2) + "\n");
}
