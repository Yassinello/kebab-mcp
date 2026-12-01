// The only subprocesses the supervisor can start. Each entry is a fixed
// argv: nothing typed in the web page ever reaches a command line, and no
// shell is involved (spawn without `shell`).
//
//   long-running, started from the page:
//     login    `claude auth login --claudeai`       (plain pipes, no TTY needed)
//     channel  `claude --channels plugin:telegram…` (needs a TTY: run under
//              util-linux `script`, which allocates a PTY; no node-pty)
//   short, read-only or setup helpers the supervisor runs itself:
//     status, version, plugin-list, marketplace-add, plugin-install (the
//     last three only outside the image: it ships the pinned plugin)

import { spawn } from "node:child_process";
import { TELEGRAM_PLUGIN } from "./plugin-pin.mjs";

const MARKETPLACE_REPO = "anthropics/claude-plugins-official";

/** Environment variables passed through to children (never secrets). */
const PASS_THROUGH = [
  "PATH",
  "LANG",
  "LC_ALL",
  "TZ",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
];

/**
 * The child environment: a short allowlist, plus HOME and CLAUDE_CONFIG_DIR
 * on the volume. ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN are deliberately
 * NOT passed: they would shadow the login made from the page.
 */
export function childEnv(cfg, parent = process.env, extra = {}) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const k of PASS_THROUGH) if (typeof parent[k] === "string") env[k] = parent[k];
  env.HOME = cfg.homeDir;
  env.CLAUDE_CONFIG_DIR = cfg.claudeConfigDir;
  // The plugin reads its state (token file, access.json) here: it must be
  // the folder the page writes to, even when TELEGRAM_STATE_DIR is custom.
  env.TELEGRAM_STATE_DIR = cfg.telegramStateDir;
  // Never try to open a browser on the server.
  env.BROWSER = "true";
  env.DISABLE_AUTOUPDATER = "1";
  return { ...env, ...extra };
}

/** Single-quote a value for the `sh -c` line of `script`. */
export function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** @param {{ model: string, claudeBin: string, claudeSettingsFile: string }} cfg */
function channelShellCommand(cfg) {
  // Built from constants, plus the binary path and model name that
  // config.mjs validated against strict character sets, and the settings
  // path, quoted. --settings carries the permission rules (claude-settings.mjs).
  return `exec ${cfg.claudeBin} --channels plugin:${TELEGRAM_PLUGIN} --permission-mode dontAsk --settings ${shQuote(cfg.claudeSettingsFile)} --model ${cfg.model}`;
}

/** name → (cfg) => { file, args, env extras } */
const COMMANDS = Object.freeze({
  login: (cfg) => ({ file: cfg.claudeBin, args: ["auth", "login", "--claudeai"] }),
  status: (cfg) => ({ file: cfg.claudeBin, args: ["auth", "status", "--json"] }),
  version: (cfg) => ({ file: cfg.claudeBin, args: ["--version"] }),
  "plugin-list": (cfg) => ({ file: cfg.claudeBin, args: ["plugin", "list"] }),
  "marketplace-add": (cfg) => ({
    file: cfg.claudeBin,
    args: ["plugin", "marketplace", "add", MARKETPLACE_REPO],
  }),
  "plugin-install": (cfg) => ({
    file: cfg.claudeBin,
    args: ["plugin", "install", TELEGRAM_PLUGIN],
  }),
  channel: (cfg) => ({
    file: "script",
    // The empty, dedicated folder (config.mjs sessionDir), not workDir.
    cwd: cfg.sessionDir,
    // -q quiet, -f flush, -e return the child's exit code, -c command; the
    // typescript goes to /dev/null, the output comes to us through the pipe.
    args: ["-qfec", channelShellCommand(cfg), "/dev/null"],
    env: { TERM: "xterm-256color", COLUMNS: "120", LINES: "40", SHELL: "/bin/sh" },
  }),
});

export const COMMAND_NAMES = Object.freeze(Object.keys(COMMANDS));

/**
 * Spawn one of the whitelisted commands.
 * @param {string} name
 * @param {object} cfg
 * @param {{ spawnImpl?: typeof spawn, detached?: boolean }} [opts]
 */
export function spawnWhitelisted(name, cfg, opts = {}) {
  if (!Object.hasOwn(COMMANDS, name)) throw new Error(`Command not allowed: ${name}`);
  const def = COMMANDS[name](cfg);
  const spawnImpl = opts.spawnImpl ?? spawn;
  return spawnImpl(def.file, def.args, {
    cwd: def.cwd ?? cfg.workDir,
    env: childEnv(cfg, process.env, def.env ?? {}),
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    detached: opts.detached ?? false,
  });
}

/** Describe a command for tests and the page, without running it. */
export function describeCommand(name, cfg) {
  if (!Object.hasOwn(COMMANDS, name)) throw new Error(`Command not allowed: ${name}`);
  const def = COMMANDS[name](cfg);
  return { file: def.file, args: [...def.args], cwd: def.cwd ?? cfg.workDir };
}

/**
 * Run a short command to completion. stdin is closed at once.
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
export function runToCompletion(name, cfg, { timeoutMs = 60_000, spawnImpl } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnWhitelisted(name, cfg, spawnImpl ? { spawnImpl } : {});
    } catch (err) {
      resolve({ code: null, stdout: "", stderr: String(err?.message ?? err) });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr + String(err.message) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end();
  });
}
