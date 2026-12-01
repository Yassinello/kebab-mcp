import { describe, expect, it } from "vitest";
import { childEnv, COMMAND_NAMES, describeCommand, spawnWhitelisted } from "../src/commands.mjs";
import { loadConfig } from "../src/config.mjs";

const cfg = loadConfig({
  RUNNER_ADMIN_PASSWORD: "a-long-enough-password",
  RUNNER_DATA_DIR: "/data",
});

describe("whitelisted commands", () => {
  it("knows exactly these commands", () => {
    expect([...COMMAND_NAMES].sort()).toEqual(
      [
        "channel",
        "login",
        "marketplace-add",
        "plugin-install",
        "plugin-list",
        "status",
        "version",
      ].sort()
    );
  });
  it("refuses anything else, before spawning", () => {
    let spawned = false;
    const spawnImpl = () => {
      spawned = true;
    };
    expect(() => spawnWhitelisted("bash", cfg, { spawnImpl })).toThrow(/not allowed/);
    expect(() => spawnWhitelisted("__proto__", cfg, { spawnImpl })).toThrow(/not allowed/);
    expect(spawned).toBe(false);
  });
  it("uses fixed argv and no shell", () => {
    let call;
    spawnWhitelisted("login", cfg, { spawnImpl: (...a) => (call = a) });
    expect(call[0]).toBe("claude");
    expect(call[1]).toEqual(["auth", "login", "--claudeai"]);
    expect(call[2].shell).toBe(false);
    expect(describeCommand("channel", cfg).args[1]).toBe(
      "exec claude --channels plugin:telegram@claude-plugins-official --permission-mode dontAsk --settings '/data/claude/runner-settings.json' --model sonnet"
    );
  });
  it("passes no credential to children, and puts config on the volume", () => {
    const env = childEnv(cfg, {
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant-x",
      CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat",
      RUNNER_ADMIN_PASSWORD: "pw",
      TELEGRAM_BOT_TOKEN: "1:x",
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/data/home",
      CLAUDE_CONFIG_DIR: "/data/claude",
      TELEGRAM_STATE_DIR: "/data/claude/channels/telegram",
      BROWSER: "true",
      DISABLE_AUTOUPDATER: "1",
    });
  });
});

describe("config", () => {
  it("requires a 12+ character password and validates model and binary", () => {
    expect(() => loadConfig({})).toThrow(/RUNNER_ADMIN_PASSWORD/);
    expect(() => loadConfig({ RUNNER_ADMIN_PASSWORD: "short" })).toThrow();
    const base = { RUNNER_ADMIN_PASSWORD: "a-long-enough-password" };
    expect(() => loadConfig({ ...base, RUNNER_MODEL: "sonnet; rm -rf /" })).toThrow(/RUNNER_MODEL/);
    expect(() => loadConfig({ ...base, RUNNER_CLAUDE_BIN: "claude $(id)" })).toThrow(
      /RUNNER_CLAUDE_BIN/
    );
    // Brackets would be a glob in the `script -c` shell line: refused.
    expect(() => loadConfig({ ...base, RUNNER_MODEL: "claude-sonnet-4-5[1m]" })).toThrow(
      /RUNNER_MODEL/
    );
    expect(loadConfig({ ...base, RUNNER_MODEL: "claude-sonnet-4-5" }).model).toBe(
      "claude-sonnet-4-5"
    );
  });
  it("defaults to loopback with a non-Secure cookie, Secure otherwise", () => {
    const base = { RUNNER_ADMIN_PASSWORD: "a-long-enough-password" };
    expect(loadConfig(base)).toMatchObject({ bind: "127.0.0.1", secureCookie: false, port: 8787 });
    expect(loadConfig({ ...base, RUNNER_BIND: "0.0.0.0", PORT: "3000" })).toMatchObject({
      secureCookie: true,
      port: 3000,
    });
  });

  it("runs the channel session in its dedicated session folder, other commands in workDir", () => {
    expect(describeCommand("channel", cfg).cwd).toBe("/data/session");
    expect(describeCommand("login", cfg).cwd).toBe("/data/work");
    let call;
    spawnWhitelisted("channel", cfg, { spawnImpl: (...a) => (call = a) });
    expect(call[2].cwd).toBe("/data/session");
  });
});
