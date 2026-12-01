// The pinned plugin seed (C-07), against a seed laid out the way
// `claude plugin install` 2.1.33x lays it out.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  installedPlugin,
  isPinnedInstalled,
  PINNED_PLUGIN_COMMIT,
  seedPlugin,
  TELEGRAM_PLUGIN,
} from "../src/plugin-pin.mjs";

let root, seed, rt;

function makeSeed(dir, commit = PINNED_PLUGIN_COMMIT) {
  const cache = path.join(dir, "plugins", "cache", "claude-plugins-official", "telegram", "0.0.7");
  const market = path.join(dir, "plugins", "marketplaces", "claude-plugins-official");
  fs.mkdirSync(path.join(cache, "node_modules", "grammy"), { recursive: true });
  fs.writeFileSync(path.join(cache, "server.ts"), "// plugin\n");
  fs.writeFileSync(path.join(cache, "node_modules", "grammy", "index.js"), "");
  fs.mkdirSync(path.join(market, ".claude-plugin"), { recursive: true });
  fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), "{}");
  const write = (f, v) => fs.writeFileSync(path.join(dir, f), JSON.stringify(v, null, 2));
  write("plugins/installed_plugins.json", {
    version: 2,
    plugins: {
      [TELEGRAM_PLUGIN]: [
        { scope: "user", installPath: cache, version: "0.0.7", gitCommitSha: commit },
      ],
    },
  });
  write("plugins/known_marketplaces.json", {
    "claude-plugins-official": {
      source: { source: "github", repo: "anthropics/claude-plugins-official" },
      installLocation: market,
      lastUpdated: "2026-12-01T00:00:00.000Z",
    },
  });
  write("settings.json", {
    extraKnownMarketplaces: {
      "claude-plugins-official": {
        source: { source: "github", repo: "anthropics/claude-plugins-official" },
      },
    },
    enabledPlugins: { [TELEGRAM_PLUGIN]: true },
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "runner-pin-"));
  seed = path.join(root, "seed");
  rt = path.join(root, "data", "claude");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("pinned Telegram plugin (C-07)", () => {
  it("copies the seed onto the volume with paths re-rooted, auto-update off", () => {
    makeSeed(seed);
    expect(installedPlugin(rt)).toBeNull();
    expect(seedPlugin({ seedDir: seed, claudeConfigDir: rt })).toEqual({ ok: true });
    const p = installedPlugin(rt);
    expect(p).toEqual({
      commit: PINNED_PLUGIN_COMMIT,
      version: "0.0.7",
      installPath: path.join(
        rt,
        "plugins",
        "cache",
        "claude-plugins-official",
        "telegram",
        "0.0.7"
      ),
    });
    expect(isPinnedInstalled(rt)).toBe(true);
    expect(fs.existsSync(path.join(p.installPath, "node_modules", "grammy", "index.js"))).toBe(
      true
    );
    const known = JSON.parse(
      fs.readFileSync(path.join(rt, "plugins", "known_marketplaces.json"), "utf8")
    );
    expect(known["claude-plugins-official"].installLocation).toBe(
      path.join(rt, "plugins", "marketplaces", "claude-plugins-official")
    );
    expect(known["claude-plugins-official"].autoUpdate).toBe(false);
    const settings = JSON.parse(fs.readFileSync(path.join(rt, "settings.json"), "utf8"));
    expect(settings.enabledPlugins[TELEGRAM_PLUGIN]).toBe(true);
    expect(settings.extraKnownMarketplaces["claude-plugins-official"].autoUpdate).toBe(false);
  });

  it("replaces a plugin at another commit and keeps everything else", () => {
    makeSeed(seed);
    makeSeed(rt, "1111111111111111111111111111111111111111");
    const settingsFile = path.join(rt, "settings.json");
    const s = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    s.theme = "dark";
    s.enabledPlugins["other@market"] = true;
    fs.writeFileSync(settingsFile, JSON.stringify(s));
    const stray = path.join(
      rt,
      "plugins",
      "cache",
      "claude-plugins-official",
      "telegram",
      "0.0.7",
      "stray.ts"
    );
    fs.writeFileSync(stray, "");
    expect(isPinnedInstalled(rt)).toBe(false);
    expect(seedPlugin({ seedDir: seed, claudeConfigDir: rt }).ok).toBe(true);
    expect(isPinnedInstalled(rt)).toBe(true);
    expect(fs.existsSync(stray)).toBe(false);
    const after = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    expect(after.theme).toBe("dark");
    expect(after.enabledPlugins["other@market"]).toBe(true);
  });

  it("refuses a seed that is not at the pinned commit, writing nothing", () => {
    makeSeed(seed, "2222222222222222222222222222222222222222");
    const r = seedPlugin({ seedDir: seed, claudeConfigDir: rt });
    expect(r.ok).toBe(false);
    expect(fs.existsSync(rt)).toBe(false);
  });

  it("refuses a seed whose paths point outside it", () => {
    makeSeed(seed);
    const f = path.join(seed, "plugins", "installed_plugins.json");
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    j.plugins[TELEGRAM_PLUGIN][0].installPath = "/etc";
    fs.writeFileSync(f, JSON.stringify(j));
    expect(seedPlugin({ seedDir: seed, claudeConfigDir: rt }).ok).toBe(false);
  });
});
