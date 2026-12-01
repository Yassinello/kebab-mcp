// "Deaf" detection (finding C-08): the session can be running while the
// bot hears nothing. Checked every minute while the channel runs:
//
//   1. the plugin's poller is alive: <state>/bot.pid names a live
//      `server.ts` process (the plugin writes it when it starts and removes
//      it when it stops);
//   2. Telegram is not holding unread messages: `getWebhookInfo`'s
//      pending_update_count, which a live poller keeps at 0 by picking
//      updates up; a backlog that does not shrink for `deafAfterMs` means
//      nobody polls or acknowledges;
//   3. the session did not stop on a start-up screen (organization policy,
//      a question), and Claude Code is still signed in.
//
// Deaf → logged, the paired users get one Telegram alert (the supervisor
// sends it with the bot token, which works without the poller), and the
// session is restarted when a restart can help (counted by the channel's
// anti-loop). /healthz reports it.

import fs from "node:fs";
import path from "node:path";
import { alertPairedUsers, getBacklog, readBotToken } from "./telegram.mjs";

const ALERT_EVERY_MS = 30 * 60_000;
const START_GRACE_MS = 3 * 60_000;
const AUTH_EVERY_MS = 5 * 60_000;

/** Is `pid` a live process whose command line mentions server.ts? */
export function isPollerAlive(stateDir, { procDir = "/proc" } = {}) {
  let pid;
  try {
    pid = Number.parseInt(fs.readFileSync(path.join(stateDir, "bot.pid"), "utf8").trim(), 10);
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid < 2) return false;
  try {
    const cmd = fs.readFileSync(path.join(procDir, String(pid), "cmdline"), "utf8");
    return cmd.includes("server.ts");
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   cfg: any, log: any, channel: any,
 *   getAuth?: () => Promise<{ loggedIn: boolean, parsed: boolean }>,
 *   fetchImpl?: typeof fetch, now?: () => number,
 *   pollerAlive?: () => boolean,
 * }} deps
 */
export function createWatchdog({
  cfg,
  log,
  channel,
  getAuth = async () => ({ loggedIn: true, parsed: false }),
  fetchImpl,
  now = () => Date.now(),
  pollerAlive = () => isPollerAlive(cfg.telegramStateDir),
}) {
  const fetchOpts = fetchImpl ? { fetchImpl } : {};
  /** @type {{ reason: string, since: number } | null} */
  let deaf = null;
  let listening = null;
  let lastCheck = null;
  let backlog = { since: null, last: 0 };
  let lastAlertAt = -Infinity;
  let lastAuthAt = -Infinity;
  let auth = { loggedIn: true, parsed: false };
  let timer = null;

  async function alertOnce(text) {
    if (now() - lastAlertAt < ALERT_EVERY_MS) return;
    lastAlertAt = now();
    for (const e of await alertPairedUsers(cfg.telegramStateDir, text, fetchOpts))
      log.info("watchdog", `alert not delivered: ${e}`);
  }

  async function check() {
    const ch = channel.state();
    lastCheck = now();
    if (ch.phase !== "running") {
      backlog = { since: null, last: 0 };
      listening = null;
      // A stop or a restart in progress is not deafness; a crash loop is
      // reported by the channel itself.
      if (ch.phase === "stopped") deaf = null;
      return status();
    }
    const runningFor = now() - ch.since;
    /** @type {{ reason: string, restart: boolean } | null} */
    let found = null;

    if (ch.screen?.blocking) {
      found = { reason: ch.screen.message, restart: ch.screen.key === "question" };
    }

    const alive = pollerAlive();
    listening = alive;
    if (!found && !alive && runningFor >= START_GRACE_MS) {
      found = { reason: "the Telegram plugin is not running in the session", restart: true };
    }

    if (!found) {
      const token = readBotToken(cfg.telegramStateDir);
      const b = token ? await getBacklog(token, fetchOpts) : null;
      if (b?.ok) {
        if (b.pending === 0) backlog = { since: null, last: 0 };
        else if (backlog.since === null || b.pending < backlog.last)
          backlog = { since: now(), last: b.pending };
        else backlog.last = b.pending;
        if (backlog.since !== null && now() - backlog.since >= cfg.deafAfterMs) {
          const minutes = Math.round((now() - backlog.since) / 60_000);
          found = {
            reason: `${b.pending} Telegram update(s) waiting unread for ${minutes} min`,
            restart: true,
          };
          listening = false;
        }
      }
    }

    if (!found && now() - lastAuthAt >= AUTH_EVERY_MS) {
      lastAuthAt = now();
      auth = await getAuth();
    }
    if (!found && auth.parsed && !auth.loggedIn) {
      found = { reason: "Claude Code is signed out", restart: false };
    }

    if (found) {
      const isNew = !deaf || deaf.reason !== found.reason;
      if (isNew) {
        deaf = { reason: found.reason, since: deaf?.since ?? now() };
        log.info("watchdog", `the bot is deaf: ${found.reason}`);
        await alertOnce(
          found.restart
            ? `Doggybrain Runner: your assistant stopped hearing Telegram (${found.reason}). Restarting it.`
            : `Doggybrain Runner: your assistant cannot answer (${found.reason}). Open the Runner page.`
        );
      }
      if (found.restart) {
        backlog = { since: null, last: 0 };
        channel.restart(`deaf: ${found.reason}`);
      }
    } else if (deaf && alive) {
      log.info("watchdog", "the bot is listening again");
      deaf = null;
    }
    return status();
  }

  function status() {
    return {
      deaf: deaf ? { ...deaf } : null,
      listening,
      lastCheck,
    };
  }

  return {
    check,
    status,
    /** Forget the signed-out state right after a new sign-in. */
    authChanged(value) {
      auth = value;
      lastAuthAt = now();
    },
    start(intervalMs = 60_000) {
      if (timer) return;
      timer = setInterval(() => {
        check().catch((err) => log.info("watchdog", `check failed: ${err?.message ?? err}`));
      }, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
