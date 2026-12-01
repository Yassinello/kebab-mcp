// The Telegram channel plugin, pinned to one commit (finding C-07).
//
// The image installs the plugin at build time, from the official
// marketplace checked out at PINNED_PLUGIN_COMMIT, into a read-only seed
// folder (RUNNER_PLUGIN_SEED_DIR, see the Dockerfile). Before each channel
// start the supervisor checks the copy on the volume and, when it is
// missing or at another commit, copies the seed over it. No clone at first
// start, no silent upgrade: a new plugin version means a new image.
//
// The official marketplace refuses a commit as `ref` ("reserved for
// official Anthropic marketplaces"), hence the checkout in the Dockerfile.

import fs from "node:fs";
import path from "node:path";

export const PLUGIN_NAME = "telegram";
export const MARKETPLACE = "claude-plugins-official";
export const TELEGRAM_PLUGIN = `${PLUGIN_NAME}@${MARKETPLACE}`;
// anthropics/claude-plugins-official, telegram v0.0.7, read for the R0
// findings. Keep in sync with TELEGRAM_PLUGIN_COMMIT in the Dockerfile.
export const PINNED_PLUGIN_COMMIT = "0fbfda5a91f4adc311daca25acc99132f40f0b6e";

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err?.code === "ENOENT" && fallback !== undefined) return fallback;
    throw new Error(`${path.basename(file)} is unreadable.`);
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.runner-${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * The installed Telegram plugin, as Claude Code recorded it.
 * @returns {{ commit: string | null, version: string | null, installPath: string } | null}
 */
export function installedPlugin(claudeConfigDir) {
  let data;
  try {
    data = readJson(path.join(claudeConfigDir, "plugins", "installed_plugins.json"));
  } catch {
    return null;
  }
  const entry = data?.plugins?.[TELEGRAM_PLUGIN]?.[0];
  if (!isObject(entry) || typeof entry.installPath !== "string") return null;
  if (!fs.existsSync(path.join(entry.installPath, "server.ts"))) return null;
  return {
    commit: typeof entry.gitCommitSha === "string" ? entry.gitCommitSha : null,
    version: typeof entry.version === "string" ? entry.version : null,
    installPath: entry.installPath,
  };
}

export function isPinnedInstalled(claudeConfigDir) {
  return installedPlugin(claudeConfigDir)?.commit === PINNED_PLUGIN_COMMIT;
}

/** Re-root a path recorded under `from` so it sits under `to`. */
function reroot(p, from, to) {
  const rel = path.relative(from, p);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("The plugin seed records a path outside its folder.");
  }
  return path.join(to, rel);
}

function copyDir(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
}

/**
 * Copy the image's pinned plugin into Claude Code's config on the volume,
 * the way `claude plugin install` lays it out, keeping every other plugin,
 * marketplace and setting.
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function seedPlugin({ seedDir, claudeConfigDir }) {
  try {
    const seedInstalled = readJson(path.join(seedDir, "plugins", "installed_plugins.json"));
    const entry = seedInstalled?.plugins?.[TELEGRAM_PLUGIN]?.[0];
    if (!isObject(entry) || typeof entry.installPath !== "string")
      return { ok: false, error: "The image's plugin seed has no Telegram plugin." };
    if (entry.gitCommitSha !== PINNED_PLUGIN_COMMIT)
      return { ok: false, error: "The image's plugin seed is not at the pinned commit." };
    const seedKnown = readJson(path.join(seedDir, "plugins", "known_marketplaces.json"));
    const market = seedKnown?.[MARKETPLACE];
    if (!isObject(market) || typeof market.installLocation !== "string")
      return { ok: false, error: "The image's plugin seed has no marketplace." };
    const seedSettings = readJson(path.join(seedDir, "settings.json"), {});

    const installPath = reroot(entry.installPath, seedDir, claudeConfigDir);
    const installLocation = reroot(market.installLocation, seedDir, claudeConfigDir);
    copyDir(entry.installPath, installPath);
    copyDir(market.installLocation, installLocation);

    const pluginsDir = path.join(claudeConfigDir, "plugins");
    const installedFile = path.join(pluginsDir, "installed_plugins.json");
    const installed = readJson(installedFile, { version: seedInstalled.version ?? 2, plugins: {} });
    if (!isObject(installed.plugins)) installed.plugins = {};
    installed.plugins[TELEGRAM_PLUGIN] = [{ ...entry, installPath }];
    writeJson(installedFile, installed);

    const knownFile = path.join(pluginsDir, "known_marketplaces.json");
    const known = readJson(knownFile, {});
    // No auto-update: the pinned commit stays until the image changes.
    known[MARKETPLACE] = { ...market, installLocation, autoUpdate: false };
    writeJson(knownFile, known);

    const settingsFile = path.join(claudeConfigDir, "settings.json");
    const settings = readJson(settingsFile, {});
    if (!isObject(settings)) return { ok: false, error: "settings.json has an unexpected shape." };
    settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), [TELEGRAM_PLUGIN]: true };
    const declared = seedSettings?.extraKnownMarketplaces?.[MARKETPLACE];
    if (isObject(declared)) {
      settings.extraKnownMarketplaces = {
        ...(settings.extraKnownMarketplaces ?? {}),
        [MARKETPLACE]: { ...declared, autoUpdate: false },
      };
    }
    writeJson(settingsFile, settings);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}
