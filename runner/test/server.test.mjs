// End to end over HTTP, with a fake Claude Code CLI (fixtures/fake-claude.mjs)
// that reproduces the output observed with 2.1.332.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.mjs";
import { createApp } from "../src/server.mjs";

const PASSWORD = "correct horse battery staple";
const TOKEN = "123456789:AAHfiqksKZ8abcdefghijklmnopqrstuvwxyz";
let dir, server, base, app, cfg;
let pollerAlive = false;
/** Bot API calls the supervisor made: [method, params]. */
const botCalls = [];

// A stand-in for api.telegram.org.
async function fakeTelegram(url, init) {
  const method = String(url).split("/").pop();
  const params = init?.body ? JSON.parse(init.body) : {};
  botCalls.push([method, params]);
  const result =
    method === "getMe"
      ? { username: "my_test_bot" }
      : method === "getChat"
        ? { id: Number(params.chat_id), username: "owner_tg", first_name: "Owner" }
        : method === "getWebhookInfo"
          ? { url: "", pending_update_count: 0 }
          : {};
  return new Response(JSON.stringify({ ok: true, result }));
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "runner-http-"));
  cfg = loadConfig({
    RUNNER_ADMIN_PASSWORD: PASSWORD,
    RUNNER_DATA_DIR: dir,
    RUNNER_CLAUDE_BIN: path.join(import.meta.dirname, "fixtures", "fake-claude.mjs"),
  });
  app = createApp(cfg, {
    mirrorLog: false,
    fetchImpl: fakeTelegram,
    pollerAlive: () => pollerAlive,
    channelPolicy: { delaysMs: [100], maxRestarts: 2, windowMs: 60_000 },
  });
  server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  app.channel.stop();
  app.login.cancel();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

const form = (o) => new URLSearchParams(o).toString();
async function post(p, body, cookie, headers = {}) {
  return fetch(base + p, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: form(body),
  });
}
async function signIn() {
  const res = await post("/login", { password: PASSWORD });
  expect(res.status).toBe(303);
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const page = await (await fetch(base + "/", { headers: { cookie } })).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)[1];
  return { cookie, csrf, page };
}
const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out");
};

describe("supervisor over HTTP", () => {
  it("shows only the sign-in form without a session, with strict headers", async () => {
    const res = await fetch(base + "/");
    const html = await res.text();
    expect(html).toContain('name="password"');
    expect(html).not.toContain("Connect Claude");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("refuses actions without a session or without the CSRF token", async () => {
    expect((await post("/claude/start", {})).status).toBe(401);
    const { cookie, csrf } = await signIn();
    expect((await post("/claude/start", {}, cookie)).status).toBe(403);
    expect((await post("/claude/start", { csrf: "nope" }, cookie)).status).toBe(403);
    expect(
      (await post("/claude/start", { csrf }, cookie, { origin: "https://evil.example" })).status
    ).toBe(403);
    expect((await post("/nope", { csrf }, cookie)).status).toBe(404);
  });

  it("connects Claude: link shown, code pasted, account displayed, code never logged", async () => {
    const { cookie, csrf } = await signIn();
    expect((await post("/claude/start", { csrf }, cookie)).status).toBe(303);
    const page = await until(async () => {
      const html = await (await fetch(base + "/", { headers: { cookie } })).text();
      return html.includes('name="code"') ? html : null;
    });
    expect(page).toContain(
      'href="https://claude.ai/oauth/authorize?z-05t3gbByjEgsT_yBvGmRqqCE8BitGPDFqlBI-A-Pij0"'
    );
    const code = "goodAbcdefghijklmnop#State1234567890";
    expect((await post("/claude/code", { csrf, code }, cookie)).status).toBe(303);
    const done = await until(async () => {
      await post("/claude/refresh", { csrf }, cookie);
      const html = await (await fetch(base + "/", { headers: { cookie } })).text();
      return html.includes("owner@example.com") ? html : null;
    });
    expect(done).toContain("plan max");
    expect(done).not.toContain("goodAbcdefghijklmnop");
    expect(app.log.lines().join("\n")).not.toContain("goodAbcdefghijklmnop");
    expect(app.log.lines().join("\n")).not.toContain("z-05t3gbByjEgsT");
  });

  it("reports a refused code", async () => {
    fs.rmSync(path.join(dir, "claude", ".credentials.json"), { force: true });
    const { cookie, csrf } = await signIn();
    await post("/claude/start", { csrf }, cookie);
    await until(async () => (app.login.state().phase === "awaiting_code" ? true : null));
    await post("/claude/code", { csrf, code: "badcode123456789#state" }, cookie);
    await until(async () => (app.login.state().phase === "failed" ? true : null));
    expect(app.login.state().error).toMatch(/wasn't accepted/);
  });

  it("reports an idle bot on /healthz before the channel is started", async () => {
    const res = await fetch(base + "/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "idle", channel: "stopped" });
  });

  it("saves the bot token, never shows it back, pairs by a typed code only", async () => {
    const { cookie, csrf } = await signIn();
    expect((await post("/telegram/token", { csrf, token: TOKEN }, cookie)).status).toBe(303);
    const html = await (await fetch(base + "/", { headers: { cookie } })).text();
    expect(html).toContain("@my_test_bot");
    expect(html).not.toContain(TOKEN);
    expect(html).not.toContain("AAHfiqksKZ8");
    const stateDir = path.join(dir, "claude", "channels", "telegram");
    expect(fs.statSync(path.join(stateDir, ".env")).mode & 0o777).toBe(0o600);

    fs.copyFileSync(
      path.join(import.meta.dirname, "fixtures", "access.pending.json"),
      path.join(stateDir, "access.json")
    );
    const withPending = await (await fetch(base + "/", { headers: { cookie } })).text();
    // The request shows who asked, never the code: a click cannot approve it.
    expect(withPending).toContain("@owner_tg (412587349)");
    expect(withPending).not.toContain("a4f91c");
    expect(withPending).not.toContain("628194073"); // expired
    expect(withPending).not.toContain('name="code" value=');
    const readAccessFile = () =>
      JSON.parse(fs.readFileSync(path.join(stateDir, "access.json"), "utf8"));

    // A wrong code is refused and changes nothing.
    await post("/telegram/approve", { csrf, code: "ffffff", lock: "1" }, cookie);
    expect(readAccessFile().allowFrom).toEqual([]);
    expect(await (await fetch(base + "/", { headers: { cookie } })).text()).toContain(
      "No pending request with code ffffff"
    );

    await post("/telegram/approve", { csrf, code: " A4F91C ", lock: "1" }, cookie);
    const a = readAccessFile();
    expect(a.allowFrom).toEqual(["412587349"]);
    expect(a.dmPolicy).toBe("allowlist");
    expect(fs.readFileSync(path.join(stateDir, "approved", "412587349"), "utf8")).toBe("412587349");
    const after = await (await fetch(base + "/", { headers: { cookie } })).text();
    expect(after).toContain("Paired @owner_tg (412587349)");
    expect(after).toContain("paired users only");
    expect(after).toMatch(/action="\/telegram\/remove"[^]*name="sender" value="412587349"/);
  });

  it("denies a pending request by user, and removes a paired user", async () => {
    const { cookie, csrf } = await signIn();
    const stateDir = path.join(dir, "claude", "channels", "telegram");
    const file = path.join(stateDir, "access.json");
    const a = JSON.parse(fs.readFileSync(file, "utf8"));
    a.pending = {
      c0ffee: {
        senderId: "777000111",
        chatId: "777000111",
        createdAt: Date.now(),
        expiresAt: Date.now() + 3_600_000,
      },
    };
    fs.writeFileSync(file, JSON.stringify(a));
    await post("/telegram/deny", { csrf, sender: "777000111" }, cookie);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).pending).toEqual({});

    fs.mkdirSync(path.join(stateDir, "approved"), { recursive: true });
    fs.writeFileSync(path.join(stateDir, "approved", "412587349"), "412587349");
    await post("/telegram/remove", { csrf, sender: "412587349" }, cookie);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).allowFrom).toEqual([]);
    expect(fs.existsSync(path.join(stateDir, "approved", "412587349"))).toBe(false);
    expect((await post("/telegram/remove", { csrf, sender: "../x" }, cookie)).status).toBe(303);
    // Pair the owner again for the next tests.
    const b = JSON.parse(fs.readFileSync(file, "utf8"));
    b.allowFrom = ["412587349"];
    fs.writeFileSync(file, JSON.stringify(b));
  });

  it("starts the channel with the permission rules, never logs the conversation, stops it", async () => {
    const { cookie, csrf } = await signIn();
    await post("/telegram/start", { csrf }, cookie);
    await until(async () =>
      app.log.lines().some((l) => l.includes("screen: The session is up")) ? true : null
    );
    expect(app.channel.state().phase).toBe("running");
    const cfgFile = JSON.parse(fs.readFileSync(path.join(dir, "claude", ".claude.json"), "utf8"));
    expect(cfgFile.hasCompletedOnboarding).toBe(true);
    expect(cfgFile.projects[path.join(dir, "session")].hasTrustDialogAccepted).toBe(true);

    // C-01: the session gets the settings file that allows the plugin's tools.
    const stateDir = path.join(dir, "claude", "channels", "telegram");
    const seen = await until(async () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(stateDir, "fake-session.json"), "utf8"));
      } catch {
        return null;
      }
    });
    expect(seen.args).toContain(`--settings ${cfg.claudeSettingsFile}`);
    // The session runs in its own empty folder, not in the data folder.
    expect(fs.realpathSync(seen.cwd)).toBe(fs.realpathSync(path.join(dir, "session")));
    const rules = JSON.parse(fs.readFileSync(cfg.claudeSettingsFile, "utf8"));
    expect(rules.permissions.allow).toContain("mcp__plugin_telegram_telegram__reply");
    expect(fs.statSync(cfg.claudeSettingsFile).mode & 0o777).toBe(0o600);
    // C-06: the plugin is told where its state is; no secret reaches it.
    expect(seen.envKeys).toContain("TELEGRAM_STATE_DIR");
    expect(seen.envKeys).not.toContain("TELEGRAM_BOT_TOKEN");
    expect(seen.envKeys).not.toContain("RUNNER_ADMIN_PASSWORD");

    // C-03: what the session prints (the conversation) stays out of the log.
    await new Promise((r) => setTimeout(r, 300));
    const logText = app.log.lines().join("\n");
    expect(logText).not.toContain("pineapple");
    expect(logText).not.toContain("fake channel session running");

    // C-08: honest /healthz once the watchdog has seen the poller.
    pollerAlive = true;
    await app.watchdog.check();
    const health = await fetch(base + "/healthz");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok", channel: "running" });
    expect(botCalls.some(([m]) => m === "getWebhookInfo")).toBe(true);
    expect(botCalls.some(([m]) => m === "getUpdates")).toBe(false);

    await post("/telegram/stop", { csrf }, cookie);
    await until(async () => (app.channel.state().phase === "stopped" ? true : null), 8000);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, "runner-meta.json"), "utf8")).channelWanted
    ).toBe(false);
  });

  it(
    "restarts a crashed session, then stops retrying and alerts the owner",
    { timeout: 20000 },
    async () => {
      const { cookie, csrf } = await signIn();
      await post("/telegram/start", { csrf }, cookie);
      let last = null;
      // Kill the session's process group once a new session (new pid) runs.
      const crash = async () => {
        const pid = await until(async () => {
          const st = app.channel.state();
          return st.phase === "running" && st.pid && st.pid !== last ? st.pid : null;
        });
        last = pid;
        process.kill(-pid, "SIGKILL");
      };
      await crash();
      await crash();
      expect(app.log.lines().join("\n")).toMatch(/restarting in 0 s/);
      await crash();
      await until(async () => (app.channel.state().phase === "failed" ? true : null));
      expect(app.channel.state().detail).toMatch(/Stopped retrying/);
      const health = await fetch(base + "/healthz");
      expect(health.status).toBe(503);
      expect((await health.json()).status).toBe("failed");
      await until(async () =>
        botCalls.some(([m, p]) => m === "sendMessage" && p.chat_id === "412587349") ? true : null
      );
      await post("/telegram/stop", { csrf }, cookie);
    }
  );

  it("starts the channel again after a runner restart if the owner had it running", async () => {
    const { cookie, csrf } = await signIn();
    await post("/telegram/start", { csrf }, cookie);
    await until(async () => (app.channel.state().phase === "running" ? true : null));
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, "runner-meta.json"), "utf8")).channelWanted
    ).toBe(true);
    // A second supervisor on the same volume, as after a redeploy.
    app.channel.shutdown();
    await until(async () => (app.channel.state().phase === "stopped" ? true : null), 8000);
    const again = createApp(cfg, { mirrorLog: false, fetchImpl: fakeTelegram });
    again.resume();
    try {
      await until(async () => (again.channel.state().phase === "running" ? true : null));
    } finally {
      again.watchdog.stop();
      again.channel.stop();
      await until(async () => (again.channel.state().phase === "stopped" ? true : null), 8000);
    }
  });

  it("rate-limits the password form", async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await post("/login", { password: "wrong" });
    expect(last.status).toBe(429);
    expect(app.log.lines().join("\n")).not.toContain(PASSWORD);
  });
});
