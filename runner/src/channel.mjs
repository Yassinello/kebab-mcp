// The Telegram channel session: `claude --channels plugin:telegram@…` in a
// PTY provided by util-linux `script` (the interactive session needs a TTY;
// see the findings). The supervisor keeps its stdin open (closing it reads
// as Ctrl-D) and never writes to it: no keystroke from the page reaches it.

import fs from "node:fs";
import path from "node:path";
import { runToCompletion, spawnWhitelisted, TELEGRAM_PLUGIN } from "./commands.mjs";

/**
 * Pre-accept the first-run screens, the way the chief-of-staff kit does:
 * onboarding done, the work folder trusted. Keeps whatever Claude Code
 * wrote in the file.
 */
export function prepareClaudeState(cfg) {
  for (const dir of [cfg.homeDir, cfg.workDir, cfg.claudeConfigDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const file = path.join(cfg.claudeConfigDir, ".claude.json");
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err?.code !== "ENOENT") throw new Error(".claude.json is unreadable; not overwriting it.");
  }
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error(".claude.json has an unexpected shape; not overwriting it.");
  }
  state.hasCompletedOnboarding = true;
  state.projects = state.projects && typeof state.projects === "object" ? state.projects : {};
  state.projects[cfg.workDir] = {
    ...(state.projects[cfg.workDir] ?? {}),
    hasTrustDialogAccepted: true,
  };
  const tmp = `${file}.runner.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function createChannel({ cfg, log, spawnImpl, hasToken }) {
  let state = { phase: "stopped", detail: null, since: Date.now(), exitCode: null };
  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  let killTimer = null;

  const set = (phase, detail = null, exitCode = null) => {
    state = { phase, detail, since: Date.now(), exitCode };
  };
  const opts = spawnImpl ? { spawnImpl } : {};

  async function ensurePlugin() {
    const list = await runToCompletion("plugin-list", cfg, opts);
    if (list.stdout.includes(TELEGRAM_PLUGIN)) return true;
    log.info("channel", "Telegram plugin not installed: installing it");
    const add = await runToCompletion("marketplace-add", cfg, { ...opts, timeoutMs: 120_000 });
    log.info("channel", `marketplace add: exit ${add.code} ${add.stdout} ${add.stderr}`);
    const inst = await runToCompletion("plugin-install", cfg, { ...opts, timeoutMs: 180_000 });
    log.info("channel", `plugin install: exit ${inst.code} ${inst.stdout} ${inst.stderr}`);
    return inst.code === 0;
  }

  return {
    state: () => ({ ...state, pid: child?.pid ?? null }),

    async start() {
      if (child || state.phase === "preparing") return { ok: true, already: true };
      if (!hasToken()) return { ok: false, error: "Save the bot token first." };
      set("preparing");
      try {
        prepareClaudeState(cfg);
        if (!(await ensurePlugin())) {
          set("failed", "The Telegram plugin could not be installed. See the log.");
          return { ok: false, error: state.detail };
        }
      } catch (err) {
        set("failed", String(err?.message ?? err));
        return { ok: false, error: state.detail };
      }
      try {
        // Own process group, so stop() reaches claude, bun and the plugin.
        child = spawnWhitelisted("channel", cfg, { ...opts, detached: true });
      } catch (err) {
        set("failed", String(err?.message ?? err));
        return { ok: false, error: state.detail };
      }
      const me = child;
      set("running");
      log.info("channel", "started the Telegram channel session");
      me.stdout.on("data", (d) => log.info("channel", d));
      me.stderr.on("data", (d) => log.info("channel", d));
      me.stdin.on("error", () => {});
      me.on("error", (err) => {
        log.info("channel", `could not start: ${err.message}`);
      });
      me.on("close", (code, signal) => {
        if (killTimer) clearTimeout(killTimer);
        killTimer = null;
        if (child === me) child = null;
        log.info("channel", `session ended (code ${code}${signal ? `, signal ${signal}` : ""})`);
        set(state.phase === "stopping" ? "stopped" : "exited", null, code);
      });
      return { ok: true };
    },

    stop() {
      if (!child) {
        if (state.phase !== "preparing") set("stopped");
        return { ok: true };
      }
      const pid = child.pid;
      set("stopping");
      log.info("channel", "stopping the Telegram channel session");
      const signalGroup = (sig) => {
        try {
          if (pid) process.kill(-pid, sig);
        } catch {
          child?.kill(sig);
        }
      };
      signalGroup("SIGTERM");
      killTimer = setTimeout(() => signalGroup("SIGKILL"), 5000);
      return { ok: true };
    },
  };
}
