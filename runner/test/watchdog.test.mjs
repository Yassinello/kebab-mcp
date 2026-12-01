// Deaf detection, alerts and the honest /healthz (C-08).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { healthOf } from "../src/server.mjs";
import { createScreenWatcher, detectScreenState } from "../src/screen-status.mjs";
import { createWatchdog, isPollerAlive } from "../src/watchdog.mjs";

const TOKEN = "123456789:AAHfiqksKZ8abcdefghijklmnopqrstuvwxyz";
const MIN = 60_000;
let dir, t, backlog, sent, restarts, logs, alive, channel, auth;

function makeWatchdog() {
  return createWatchdog({
    cfg: { telegramStateDir: dir, deafAfterMs: 5 * MIN },
    log: { info: (_s, text) => logs.push(text) },
    channel,
    now: () => t,
    pollerAlive: () => alive,
    getAuth: async () => auth,
    fetchImpl: async (url, init) => {
      const method = String(url).split("/").pop();
      expect(String(url)).toContain(TOKEN); // server-side only
      if (method === "getWebhookInfo")
        return new Response(
          JSON.stringify({ ok: true, result: { url: "", pending_update_count: backlog } })
        );
      if (method === "sendMessage") sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: {} }));
    },
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "runner-wd-"));
  fs.writeFileSync(path.join(dir, ".env"), `TELEGRAM_BOT_TOKEN=${TOKEN}\n`);
  fs.writeFileSync(
    path.join(dir, "access.json"),
    JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["412587349"], pending: {} })
  );
  t = 10 * MIN;
  backlog = 0;
  sent = [];
  restarts = [];
  logs = [];
  alive = true;
  auth = { loggedIn: true, parsed: true };
  let phase = "running";
  channel = {
    since: 0,
    screen: null,
    state: () => ({ phase, since: channel.since, screen: channel.screen, wanted: true }),
    restart: (reason) => {
      restarts.push(reason);
      return { ok: true };
    },
    setPhase: (p) => (phase = p),
  };
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("watchdog", () => {
  it("is quiet while the poller runs and Telegram holds nothing", async () => {
    const w = makeWatchdog();
    expect(await w.check()).toMatchObject({ deaf: null, listening: true });
    expect(sent).toEqual([]);
    expect(restarts).toEqual([]);
  });

  it("calls the bot deaf when updates stay unread, alerts once, restarts", async () => {
    const w = makeWatchdog();
    backlog = 2;
    await w.check();
    t += 3 * MIN;
    backlog = 3;
    expect((await w.check()).deaf).toBeNull(); // not long enough yet
    t += 2 * MIN;
    const s = await w.check();
    expect(s.deaf.reason).toMatch(/3 Telegram update\(s\) waiting unread for 5 min/);
    expect(s.listening).toBe(false);
    expect(restarts).toHaveLength(1);
    expect(sent).toEqual([
      expect.objectContaining({
        chat_id: "412587349",
        text: expect.stringMatching(/stopped hearing/),
      }),
    ]);
    // Still deaf after the restart: no second alert within 30 minutes.
    t += 6 * MIN;
    await w.check();
    t += 6 * MIN;
    await w.check();
    expect(sent).toHaveLength(1);
    expect(healthOf(channel.state(), w.status())).toMatchObject({
      status: "deaf",
      httpStatus: 503,
    });
    // Picked up again: listening.
    backlog = 0;
    await w.check();
    expect(w.status().deaf).toBeNull();
    expect(logs).toContain("the bot is listening again");
  });

  it("does not call a busy bot deaf while its backlog shrinks", async () => {
    const w = makeWatchdog();
    for (const n of [5, 4, 6, 3, 2, 4, 1]) {
      backlog = n;
      await w.check();
      t += 2 * MIN;
    }
    // 6 after 4 does not reset the clock, but the drops to 3, 2 and 1 do.
    expect(w.status().deaf).toBeNull();
  });

  it("calls the bot deaf when the plugin's poller is gone, after a start-up grace", async () => {
    alive = false;
    channel.since = t - MIN;
    const w = makeWatchdog();
    expect((await w.check()).deaf).toBeNull();
    t += 3 * MIN;
    expect((await w.check()).deaf.reason).toMatch(/plugin is not running/);
    expect(restarts).toHaveLength(1);
  });

  it("reports a blocking start-up screen without restarting in a loop", async () => {
    channel.screen = {
      key: "policy",
      blocking: true,
      message: "Claude Code is waiting for your organization's policy for channels",
    };
    const w = makeWatchdog();
    expect((await w.check()).deaf.reason).toMatch(/organization's policy/);
    expect(restarts).toEqual([]);
    expect(sent[0].text).toMatch(/Open the Runner page/);
  });

  it("reports a signed-out Claude Code without restarting", async () => {
    auth = { loggedIn: false, parsed: true };
    const w = makeWatchdog();
    expect((await w.check()).deaf.reason).toBe("Claude Code is signed out");
    expect(restarts).toEqual([]);
  });

  it("does nothing while the channel is stopped", async () => {
    channel.setPhase("stopped");
    backlog = 50;
    const w = makeWatchdog();
    expect(await w.check()).toMatchObject({ deaf: null, listening: null });
    expect(sent).toEqual([]);
  });
});

describe("/healthz status", () => {
  const ok = { deaf: null, listening: true };
  it("maps the supervisor's state to an honest answer", () => {
    expect(healthOf({ phase: "stopped", wanted: false }, ok)).toMatchObject({
      status: "idle",
      httpStatus: 200,
    });
    expect(healthOf({ phase: "running", wanted: true }, ok)).toMatchObject({
      status: "ok",
      httpStatus: 200,
    });
    expect(
      healthOf({ phase: "running", wanted: true }, { deaf: null, listening: null })
    ).toMatchObject({ status: "starting", httpStatus: 200 });
    expect(healthOf({ phase: "backoff", wanted: true }, ok)).toMatchObject({ status: "starting" });
    expect(healthOf({ phase: "failed", wanted: true }, ok)).toMatchObject({
      status: "failed",
      httpStatus: 503,
    });
    expect(
      healthOf({ phase: "running", wanted: true }, { deaf: { reason: "x" }, listening: false })
    ).toMatchObject({ status: "deaf", httpStatus: 503 });
  });
});

describe("poller liveness", () => {
  it("checks bot.pid against a live server.ts process", () => {
    const proc = path.join(dir, "proc");
    fs.mkdirSync(path.join(proc, "4242"), { recursive: true });
    fs.writeFileSync(path.join(proc, "4242", "cmdline"), "bun\0server.ts\0");
    expect(isPollerAlive(dir, { procDir: proc })).toBe(false); // no bot.pid
    fs.writeFileSync(path.join(dir, "bot.pid"), "4242");
    expect(isPollerAlive(dir, { procDir: proc })).toBe(true);
    fs.writeFileSync(path.join(proc, "4242", "cmdline"), "sleep\0" + "1000\0");
    expect(isPollerAlive(dir, { procDir: proc })).toBe(false); // recycled pid
    fs.writeFileSync(path.join(dir, "bot.pid"), "../../etc");
    expect(isPollerAlive(dir, { procDir: proc })).toBe(false);
  });
});

describe("session screen", () => {
  it("recognises the known start-up screens", () => {
    expect(
      detectScreenState("\x1b[2m--channels waiting for your organization's policy\x1b[0m")?.key
    ).toBe("policy");
    expect(detectScreenState("Please run /login")?.key).toBe("signed_out");
    expect(detectScreenState("Do you trust the files in this folder?")?.key).toBe("question");
    expect(detectScreenState("Claude Code v2.1.332")?.key).toBe("banner");
    expect(detectScreenState("hello")).toBeNull();
  });
  it("reports each state once, keeps a blocking one, and stops reading after start-up", () => {
    let now = 0;
    const seen = [];
    const w = createScreenWatcher((s) => seen.push(s.key), { windowMs: 1000, now: () => now });
    w.write("Claude Code v2.1.332\n");
    w.write("Claude Code v2.1.332\n");
    w.write("waiting for your organization's ");
    w.write("policy\n"); // split across chunks
    w.write("Claude Code\n");
    now = 2000;
    w.write("a message saying: please run /login\n"); // conversation, ignored
    expect(seen).toEqual(["banner", "policy"]);
    expect(w.state().key).toBe("policy");
  });
});
