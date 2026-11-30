// Runner configuration, from the environment only. Secrets are read here
// once and never written back anywhere.

import path from "node:path";

const BIN_RE = /^[A-Za-z0-9_./-]{1,200}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;

/** @param {NodeJS.ProcessEnv} env */
export function loadConfig(env = process.env) {
  const password = env.RUNNER_ADMIN_PASSWORD ?? "";
  if (password.length < 12) {
    throw new Error("RUNNER_ADMIN_PASSWORD must be set (12 characters or more).");
  }
  const dataDir = path.resolve(env.RUNNER_DATA_DIR || "/data");
  const claudeConfigDir = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(dataDir, "claude"));
  const bind = env.RUNNER_BIND || "127.0.0.1";
  const port = Number.parseInt(env.PORT || env.RUNNER_PORT || "8787", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("RUNNER_PORT is not a valid port.");
  const model = env.RUNNER_MODEL || "sonnet";
  if (!MODEL_RE.test(model)) throw new Error("RUNNER_MODEL is not a valid model name.");
  const claudeBin = env.RUNNER_CLAUDE_BIN || "claude";
  if (!BIN_RE.test(claudeBin)) throw new Error("RUNNER_CLAUDE_BIN is not a valid path.");
  const loopback = bind === "127.0.0.1" || bind === "::1" || bind === "localhost";
  const secureCookie =
    env.RUNNER_COOKIE_SECURE === "1" ? true : env.RUNNER_COOKIE_SECURE === "0" ? false : !loopback;

  return Object.freeze({
    password,
    bind,
    port,
    dataDir,
    homeDir: path.resolve(env.RUNNER_HOME_DIR || path.join(dataDir, "home")),
    workDir: path.resolve(env.RUNNER_WORK_DIR || path.join(dataDir, "work")),
    claudeConfigDir,
    telegramStateDir: path.resolve(
      env.TELEGRAM_STATE_DIR || path.join(claudeConfigDir, "channels", "telegram")
    ),
    claudeBin,
    model,
    secureCookie,
    trustProxy: env.RUNNER_TRUST_PROXY === "1",
  });
}
