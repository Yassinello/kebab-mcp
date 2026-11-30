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
let dir, server, base, app;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "runner-http-"));
  const cfg = loadConfig({
    RUNNER_ADMIN_PASSWORD: PASSWORD,
    RUNNER_DATA_DIR: dir,
    RUNNER_CLAUDE_BIN: path.join(import.meta.dirname, "fixtures", "fake-claude.mjs"),
  });
  app = createApp(cfg, {
    mirrorLog: false,
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true, result: { username: "my_test_bot" } })),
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

  it("saves the bot token, never shows it back, approves a pairing", async () => {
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
    expect(withPending).toContain("a4f91c");
    expect(withPending).not.toContain("0b1d2e"); // expired
    await post("/telegram/approve", { csrf, code: "a4f91c" }, cookie);
    const a = JSON.parse(fs.readFileSync(path.join(stateDir, "access.json"), "utf8"));
    expect(a.allowFrom).toEqual(["412587349"]);
    const after = await (await fetch(base + "/", { headers: { cookie } })).text();
    expect(after).toContain("Approved Telegram user 412587349");
  });

  it("starts and stops the channel session", async () => {
    const { cookie, csrf } = await signIn();
    await post("/telegram/start", { csrf }, cookie);
    await until(async () =>
      app.log.lines().some((l) => l.includes("fake channel session running")) ? true : null
    );
    expect(app.channel.state().phase).toBe("running");
    const cfgFile = JSON.parse(fs.readFileSync(path.join(dir, "claude", ".claude.json"), "utf8"));
    expect(cfgFile.hasCompletedOnboarding).toBe(true);
    expect(cfgFile.projects[path.join(dir, "work")].hasTrustDialogAccepted).toBe(true);
    await post("/telegram/stop", { csrf }, cookie);
    await until(async () => (app.channel.state().phase === "stopped" ? true : null), 8000);
  });

  it("rate-limits the password form", async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await post("/login", { password: "wrong" });
    expect(last.status).toBe(429);
    expect(app.log.lines().join("\n")).not.toContain(PASSWORD);
  });
});
