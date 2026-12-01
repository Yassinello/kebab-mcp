// Runner configuration, from the environment only. Secrets are read here
// once and never written back anywhere.

import path from "node:path";
import { hashPassword, parsePasswordHash } from "./password.mjs";

const BIN_RE = /^[A-Za-z0-9_./-]{1,200}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;

/**
 * The folders the runner and Claude Code use. No secret involved: also used
 * at image build time to write the managed settings.
 * @param {NodeJS.ProcessEnv} env
 */
export function resolvePaths(env = process.env) {
  const dataDir = path.resolve(env.RUNNER_DATA_DIR || "/data");
  const claudeConfigDir = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(dataDir, "claude"));
  return {
    dataDir,
    homeDir: path.resolve(env.RUNNER_HOME_DIR || path.join(dataDir, "home")),
    workDir: path.resolve(env.RUNNER_WORK_DIR || path.join(dataDir, "work")),
    // Working directory of the Telegram channel session: dedicated, kept
    // empty (channel.mjs prepareSessionDir), never configurable. Claude
    // Code's read tools may read the working directory without a rule, so
    // nothing of the runner's state may sit there.
    sessionDir: path.join(dataDir, "session"),
    claudeConfigDir,
    telegramStateDir: path.resolve(
      env.TELEGRAM_STATE_DIR || path.join(claudeConfigDir, "channels", "telegram")
    ),
    // Permission rules of the channel session, rewritten at every start.
    claudeSettingsFile: path.join(claudeConfigDir, "runner-settings.json"),
    // The Telegram plugin installed at image build, pinned to one commit.
    pluginSeedDir: env.RUNNER_PLUGIN_SEED_DIR ? path.resolve(env.RUNNER_PLUGIN_SEED_DIR) : null,
  };
}

function intInRange(raw, fallback, min, max, name) {
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(n) || n < min || n > max || String(n) !== String(raw).trim())
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

/** @param {NodeJS.ProcessEnv} env */
export function loadConfig(env = process.env) {
  const hashText = env.RUNNER_ADMIN_PASSWORD_HASH ?? "";
  const plain = env.RUNNER_ADMIN_PASSWORD ?? "";
  let passwordHash;
  let passwordHashFromPlain = null;
  /** Values the log must mask: only the plain password, if one was given. */
  const redactValues = [];
  if (hashText) {
    passwordHash = parsePasswordHash(hashText);
    if (!passwordHash)
      throw new Error(
        "RUNNER_ADMIN_PASSWORD_HASH is not a valid scrypt hash (scrypt$N$r$p$salt$hash)."
      );
  } else {
    if (plain.length < 12) {
      throw new Error(
        "RUNNER_ADMIN_PASSWORD must be set (12 characters or more), or RUNNER_ADMIN_PASSWORD_HASH."
      );
    }
    passwordHashFromPlain = hashPassword(plain);
    passwordHash = parsePasswordHash(passwordHashFromPlain);
    redactValues.push(plain);
  }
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
    passwordHash,
    // Shown to the signed-in owner so they can swap the plain variable for
    // the hash; null when the hash was given.
    passwordHashFromPlain,
    redactValues: Object.freeze(redactValues),
    bind,
    port,
    ...resolvePaths(env),
    claudeBin,
    model,
    secureCookie,
    trustProxy: env.RUNNER_TRUST_PROXY === "1",
    // How many proxies append to X-Forwarded-For in front of the runner
    // (Railway: 1). The client address is that many entries from the right.
    trustProxyHops: intInRange(env.RUNNER_TRUST_PROXY_HOPS, 1, 1, 5, "RUNNER_TRUST_PROXY_HOPS"),
    // Minutes without Telegram messages being picked up before the bot is
    // called deaf.
    deafAfterMs: intInRange(env.RUNNER_DEAF_AFTER_MIN, 5, 2, 120, "RUNNER_DEAF_AFTER_MIN") * 60_000,
  });
}
