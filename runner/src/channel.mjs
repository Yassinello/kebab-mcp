// The Telegram channel session: `claude --channels plugin:telegram@…` in a
// PTY provided by util-linux `script` (the interactive session needs a TTY;
// see the findings). The supervisor keeps its stdin open (closing it reads
// as Ctrl-D) and never writes to it: no keystroke from the page reaches it.
//
// Supervision (finding C-08): once the owner has started the channel, it is
// kept running. An unexpected exit is restarted after a growing delay; too
// many restarts in a short time stop the retries (anti-loop) and raise an
// alert. The session's output is the conversation: it is never logged, only
// matched against known start-up screens (screen-status.mjs).

import fs from "node:fs";
import path from "node:path";
import { writeClaudeSettings } from "./claude-settings.mjs";
import { runToCompletion, spawnWhitelisted } from "./commands.mjs";
import {
  installedPlugin,
  isPinnedInstalled,
  PINNED_PLUGIN_COMMIT,
  seedPlugin,
} from "./plugin-pin.mjs";
import { createScreenWatcher } from "./screen-status.mjs";

export const DEFAULT_RESTART_POLICY = Object.freeze({
  // Delay before restart n (the last one repeats).
  delaysMs: [5_000, 15_000, 30_000, 60_000, 120_000, 300_000],
  // More than `maxRestarts` restarts within `windowMs`: stop retrying.
  maxRestarts: 5,
  windowMs: 15 * 60_000,
  // A session that ran this long wipes the restart history.
  stableMs: 10 * 60_000,
  // Start-up screens are read for this long after each start.
  screenWindowMs: 120_000,
});

/** True when `a` is `b` or one contains the other. */
function overlaps(a, b) {
  const rel = path.relative(a, b);
  const back = path.relative(b, a);
  const inside = (r) => r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
  return inside(rel) || inside(back);
}

/**
 * The channel session's working directory (cfg.sessionDir): created mode
 * 700, emptied at every start, and refused when it overlaps a folder that
 * holds state (Claude Code's config and login, the Telegram token and
 * allowlist, HOME, the data folder's other contents). Claude Code's
 * built-in read tools may read their working directory without a rule:
 * there is nothing to read there.
 */
export function prepareSessionDir(cfg) {
  const dir = cfg.sessionDir;
  for (const other of [cfg.homeDir, cfg.workDir, cfg.claudeConfigDir, cfg.telegramStateDir]) {
    if (overlaps(dir, other)) {
      throw new Error(`The session folder ${dir} overlaps ${other}; refusing to start.`);
    }
  }
  if (path.resolve(dir) === path.resolve(cfg.dataDir)) {
    throw new Error(`The session folder cannot be the data folder (${dir}).`);
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  for (const entry of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
}

/**
 * Pre-accept the first-run screens, the way the chief-of-staff kit does:
 * onboarding done, the session folder trusted. Keeps whatever Claude Code
 * wrote in the file.
 */
export function prepareClaudeState(cfg) {
  for (const dir of [cfg.homeDir, cfg.workDir, cfg.claudeConfigDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  prepareSessionDir(cfg);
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
  state.projects[cfg.sessionDir] = {
    ...(state.projects[cfg.sessionDir] ?? {}),
    hasTrustDialogAccepted: true,
  };
  const tmp = `${file}.runner.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * @param {{
 *   cfg: any, log: any, spawnImpl?: any, hasToken: () => boolean,
 *   alert?: (text: string) => void, onWanted?: (wanted: boolean) => void,
 *   policy?: Partial<typeof DEFAULT_RESTART_POLICY>, now?: () => number,
 * }} deps
 */
export function createChannel({
  cfg,
  log,
  spawnImpl,
  hasToken,
  alert = () => {},
  onWanted = () => {},
  policy: policyOverrides = {},
  now = () => Date.now(),
}) {
  const policy = { ...DEFAULT_RESTART_POLICY, ...policyOverrides };
  let state = { phase: "stopped", detail: null, since: now(), exitCode: null };
  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  let killTimer = null;
  let restartTimer = null;
  /** The owner wants the channel running (Start pressed, Stop not). */
  let wanted = false;
  /** @type {number[]} */
  let restarts = [];
  /** Set when the supervisor itself stops the session to restart it. */
  let restartReason = null;
  let screen = null;
  let pluginNote = null;

  const set = (phase, detail = null, exitCode = null) => {
    state = { phase, detail, since: now(), exitCode };
  };
  const opts = spawnImpl ? { spawnImpl } : {};
  const setWanted = (w) => {
    if (w !== wanted) {
      wanted = w;
      onWanted(w);
    }
  };

  async function ensurePlugin() {
    if (isPinnedInstalled(cfg.claudeConfigDir)) {
      pluginNote = null;
      return true;
    }
    if (cfg.pluginSeedDir) {
      const was = installedPlugin(cfg.claudeConfigDir);
      log.info(
        "channel",
        was
          ? `Telegram plugin at another commit (${String(was.commit).slice(0, 7)}): restoring the pinned one`
          : "installing the pinned Telegram plugin from the image"
      );
      const r = seedPlugin({ seedDir: cfg.pluginSeedDir, claudeConfigDir: cfg.claudeConfigDir });
      if (!r.ok) {
        log.info("channel", `plugin install failed: ${r.error}`);
        return false;
      }
      pluginNote = null;
      return true;
    }
    // Outside the image (local run): no seed, install from the network.
    const list = await runToCompletion("plugin-list", cfg, opts);
    if (!list.stdout.includes("telegram@claude-plugins-official")) {
      log.info("channel", "Telegram plugin not installed: installing it from the marketplace");
      const add = await runToCompletion("marketplace-add", cfg, { ...opts, timeoutMs: 120_000 });
      log.info("channel", `marketplace add: exit ${add.code} ${add.stdout} ${add.stderr}`);
      const inst = await runToCompletion("plugin-install", cfg, { ...opts, timeoutMs: 180_000 });
      log.info("channel", `plugin install: exit ${inst.code} ${inst.stdout} ${inst.stderr}`);
      if (inst.code !== 0) return false;
    }
    const commit = installedPlugin(cfg.claudeConfigDir)?.commit ?? null;
    if (commit !== PINNED_PLUGIN_COMMIT) {
      pluginNote = "Telegram plugin not pinned (local run without the image's seed).";
      log.info("channel", pluginNote);
    }
    return true;
  }

  function clearRestartTimer() {
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
  }

  /** Plan a restart after an unexpected end, or give up if it loops. */
  function scheduleRestart(reason) {
    if (!wanted) {
      set("stopped");
      return;
    }
    const t = now();
    restarts = restarts.filter((x) => x > t - policy.windowMs);
    if (restarts.length >= policy.maxRestarts) {
      const detail = `Stopped retrying: ${restarts.length} restarts in ${Math.round(policy.windowMs / 60_000)} minutes (last: ${reason}). Press Start to try again.`;
      set("failed", detail);
      log.info("channel", detail);
      alert(
        `Doggybrain Runner: the Telegram session keeps stopping (${reason}). I stopped retrying. Open the Runner page.`
      );
      return;
    }
    const delay = policy.delaysMs[Math.min(restarts.length, policy.delaysMs.length - 1)];
    restarts.push(t);
    set("backoff", `${reason}; restarting in ${Math.round(delay / 1000)} s`);
    log.info("channel", `${reason}: restarting in ${Math.round(delay / 1000)} s`);
    clearRestartTimer();
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (wanted) void launch();
    }, delay);
    restartTimer.unref?.();
  }

  /** Prepare and spawn the session. */
  async function launch() {
    if (child || state.phase === "preparing") return { ok: true, already: true };
    if (!hasToken()) {
      set("failed", "Save the bot token first.");
      return { ok: false, error: state.detail };
    }
    set("preparing");
    try {
      prepareClaudeState(cfg);
      writeClaudeSettings(cfg);
      if (!(await ensurePlugin())) {
        const detail = "The Telegram plugin could not be installed. See the log.";
        scheduleRestart("plugin install failed");
        if (state.phase !== "failed") state = { ...state, detail };
        return { ok: false, error: detail };
      }
    } catch (err) {
      const detail = String(err?.message ?? err);
      set("failed", detail);
      return { ok: false, error: detail };
    }
    if (!wanted) {
      set("stopped");
      return { ok: false, error: "Stopped." };
    }
    try {
      // Own process group, so stop() reaches claude, bun and the plugin.
      child = spawnWhitelisted("channel", cfg, { ...opts, detached: true });
    } catch (err) {
      set("failed", String(err?.message ?? err));
      return { ok: false, error: state.detail };
    }
    const me = child;
    const startedAt = now();
    screen = null;
    set("running");
    log.info("channel", "started the Telegram channel session");
    const watcher = createScreenWatcher(
      (s) => {
        if (child !== me) return;
        screen = s;
        log.info("channel", `screen: ${s.message}`);
      },
      { windowMs: policy.screenWindowMs, now }
    );
    // The output is the conversation: matched, counted, never stored.
    me.stdout.on("data", (d) => watcher.write(d));
    me.stderr.on("data", (d) => watcher.write(d));
    me.stdin.on("error", () => {});
    me.on("error", (err) => {
      log.info("channel", `could not start: ${err.message}`);
    });
    me.on("close", (code, signal) => {
      if (killTimer) clearTimeout(killTimer);
      killTimer = null;
      if (child !== me) return;
      child = null;
      log.info("channel", `session ended (code ${code}${signal ? `, signal ${signal}` : ""})`);
      if (now() - startedAt >= policy.stableMs) restarts = [];
      const requested = restartReason;
      restartReason = null;
      if (state.phase === "stopping" && !requested) {
        set("stopped", null, code);
        return;
      }
      scheduleRestart(requested ?? `session ended with code ${code}`);
    });
    return { ok: true };
  }

  function signalGroup(sig) {
    const pid = child?.pid;
    try {
      if (pid) process.kill(-pid, sig);
    } catch {
      child?.kill(sig);
    }
  }

  function terminate() {
    signalGroup("SIGTERM");
    if (killTimer) clearTimeout(killTimer);
    killTimer = setTimeout(() => signalGroup("SIGKILL"), 5000);
    killTimer.unref?.();
  }

  return {
    state: () => ({
      ...state,
      pid: child?.pid ?? null,
      wanted,
      restarts: restarts.length,
      screen: screen
        ? { key: screen.key, message: screen.message, blocking: screen.blocking }
        : null,
      pluginNote,
    }),

    /** Owner pressed Start (or the runner restored it at boot with `auto`). */
    async start({ auto = false } = {}) {
      if (!hasToken()) return { ok: false, error: "Save the bot token first." };
      if (!auto) restarts = [];
      clearRestartTimer();
      setWanted(true);
      return launch();
    },

    /** Owner pressed Stop: no restart until Start again. */
    stop() {
      setWanted(false);
      clearRestartTimer();
      restartReason = null;
      if (!child) {
        if (state.phase !== "preparing") set("stopped");
        return { ok: true };
      }
      set("stopping");
      log.info("channel", "stopping the Telegram channel session");
      terminate();
      return { ok: true };
    },

    /** The runner itself is stopping: end the session, keep the owner's wish. */
    shutdown() {
      clearRestartTimer();
      restartReason = null;
      if (child) {
        set("stopping");
        terminate();
      }
    },

    /** Supervisor-initiated restart (the watchdog found the bot deaf). */
    restart(reason) {
      if (!wanted) return { ok: false, error: "The channel is stopped." };
      if (!child) return { ok: false, error: "No session to restart." };
      restartReason = reason;
      set("stopping", reason);
      log.info("channel", `restarting the session: ${reason}`);
      terminate();
      return { ok: true };
    },
  };
}
