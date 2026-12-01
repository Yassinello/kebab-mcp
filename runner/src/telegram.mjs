// Telegram channel state, written exactly the way the official plugin
// (`telegram@claude-plugins-official`, v0.0.7, server.ts and the
// /telegram:configure and /telegram:access skills) reads and writes it:
//
//   <state>/.env          TELEGRAM_BOT_TOKEN=<token>      mode 600
//   <state>/access.json   { dmPolicy, allowFrom[], groups{}, pending{code: {senderId, chatId,
//                           createdAt, expiresAt, replies}}, …delivery keys }  mode 600,
//                           2-space JSON + newline, written tmp + rename
//   <state>/approved/<senderId>   contents = chatId; the plugin polls this
//                                 folder, sends "Paired!", deletes the file
//
// <state> = TELEGRAM_STATE_DIR ?? $CLAUDE_CONFIG_DIR/channels/telegram.
// Verified against the plugin source, not yet against a live bot: the page
// says so. Every function here fails safe: on anything unexpected it
// refuses to write and reports why.

import fs from "node:fs";
import path from "node:path";

export const TOKEN_RE = /^\d{5,16}:[A-Za-z0-9_-]{30,64}$/;
const PAIR_CODE_RE = /^[0-9a-f]{6}$/;
// Telegram user / chat ids are integers (groups negative). Used as a file
// name under approved/, so it must never contain a path separator.
const ID_RE = /^-?\d{1,20}$/;
const POLICIES = new Set(["pairing", "allowlist", "disabled"]);

function paths(stateDir) {
  return {
    dir: stateDir,
    env: path.join(stateDir, ".env"),
    access: path.join(stateDir, "access.json"),
    approved: path.join(stateDir, "approved"),
  };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function writeAtomic(file, content) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.runner-${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

// ── Bot token ───────────────────────────────────────────────────────────

/**
 * Save the BotFather token into <state>/.env, keeping any other line.
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function saveBotToken(stateDir, raw) {
  const token = typeof raw === "string" ? raw.trim() : "";
  if (!TOKEN_RE.test(token)) {
    return { ok: false, error: "That does not look like a BotFather token (123456789:AA…)." };
  }
  const p = paths(stateDir);
  let lines = [];
  try {
    lines = fs.readFileSync(p.env, "utf8").split("\n");
  } catch (err) {
    if (err?.code !== "ENOENT")
      return { ok: false, error: "Could not read the existing token file." };
  }
  const kept = lines.filter((l) => l !== "" && !/^TELEGRAM_BOT_TOKEN=/.test(l));
  // Same shape as /telegram:configure: KEY=value, no quotes.
  writeAtomic(p.env, [...kept, `TELEGRAM_BOT_TOKEN=${token}`].join("\n") + "\n");
  return { ok: true };
}

/** Whether a token is stored. The token itself is never returned. */
export function hasBotToken(stateDir) {
  try {
    const text = fs.readFileSync(paths(stateDir).env, "utf8");
    return text.split("\n").some((l) => {
      const m = /^TELEGRAM_BOT_TOKEN=(.*)$/.exec(l);
      return Boolean(m && m[1].trim());
    });
  } catch {
    return false;
  }
}

/** Read the token for a server-side check (getMe). Never rendered. */
export function readBotToken(stateDir) {
  try {
    const text = fs.readFileSync(paths(stateDir).env, "utf8");
    for (const l of text.split("\n")) {
      const m = /^TELEGRAM_BOT_TOKEN=(.*)$/.exec(l);
      if (m && m[1].trim()) return m[1].trim();
    }
  } catch {
    // no token
  }
  return null;
}

export function fileMode(file) {
  try {
    return fs.statSync(file).mode & 0o777;
  } catch {
    return null;
  }
}

// ── access.json ─────────────────────────────────────────────────────────

/**
 * Read access.json with the plugin's defaults.
 * @returns {{ ok: true, exists: boolean, raw: Record<string, unknown>, access: {
 *   dmPolicy: string, allowFrom: string[], groups: Record<string, unknown>,
 *   pending: Record<string, { senderId: string, chatId: string, createdAt: number, expiresAt: number, replies?: number }>
 * } } | { ok: false, error: string }}
 */
export function readAccess(stateDir) {
  let text;
  try {
    text = fs.readFileSync(paths(stateDir).access, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") {
      return {
        ok: true,
        exists: false,
        raw: {},
        access: { dmPolicy: "pairing", allowFrom: [], groups: {}, pending: {} },
      };
    }
    return { ok: false, error: "Could not read access.json." };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    // The plugin moves a corrupt file aside itself; we do not touch it.
    return { ok: false, error: "access.json is not valid JSON. Not touching it." };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "access.json does not hold an object. Not touching it." };
  }
  const allowFrom = raw.allowFrom ?? [];
  const pending = raw.pending ?? {};
  const groups = raw.groups ?? {};
  if (!Array.isArray(allowFrom) || typeof pending !== "object" || Array.isArray(pending)) {
    return { ok: false, error: "access.json has an unexpected shape. Not touching it." };
  }
  return {
    ok: true,
    exists: true,
    raw,
    access: {
      dmPolicy: typeof raw.dmPolicy === "string" ? raw.dmPolicy : "pairing",
      allowFrom: allowFrom.map(String),
      groups,
      pending,
    },
  };
}

/** Pending pairing requests, newest first, expired ones left out. */
export function listPending(stateDir, now = Date.now()) {
  const r = readAccess(stateDir);
  if (!r.ok) return r;
  const items = [];
  for (const [code, p] of Object.entries(r.access.pending)) {
    if (!p || typeof p !== "object") continue;
    if (typeof p.expiresAt === "number" && p.expiresAt < now) continue;
    items.push({
      code,
      senderId: String(p.senderId ?? ""),
      chatId: String(p.chatId ?? ""),
      createdAt: typeof p.createdAt === "number" ? p.createdAt : null,
      expiresAt: typeof p.expiresAt === "number" ? p.expiresAt : null,
    });
  }
  items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return { ok: true, items };
}

/** Write access.json the way the plugin does, keeping every key we do not manage. */
function writeAccess(stateDir, raw, access) {
  const out = { ...raw, ...access };
  writeAtomic(paths(stateDir).access, JSON.stringify(out, null, 2) + "\n");
}

/**
 * Approve a pairing code: what `/telegram:access pair <code>` does.
 * Re-reads the file right before writing, so entries the plugin added in
 * the meantime are kept. The page never shows the codes: the owner types the
 * one the bot sent them, which proves the request is theirs (finding C-02).
 * With `lock`, the bot is switched to the allowlist in the same write.
 */
export function approvePairing(stateDir, rawCode, now = Date.now(), { lock = false } = {}) {
  const code = typeof rawCode === "string" ? rawCode.trim().toLowerCase() : "";
  if (!PAIR_CODE_RE.test(code))
    return { ok: false, error: "A pairing code is 6 characters (0-9, a-f)." };
  const r = readAccess(stateDir);
  if (!r.ok) return r;
  const entry = r.access.pending[code];
  if (!entry || typeof entry !== "object")
    return { ok: false, error: `No pending request with code ${code}.` };
  if (typeof entry.expiresAt !== "number" || entry.expiresAt < now) {
    return {
      ok: false,
      error: `The code ${code} has expired. Message the bot again for a new one.`,
    };
  }
  const senderId = String(entry.senderId ?? "");
  const chatId = String(entry.chatId ?? "");
  if (!ID_RE.test(senderId) || !ID_RE.test(chatId)) {
    return {
      ok: false,
      error: "The pending request has an unexpected sender id. Not approving it.",
    };
  }
  const allowFrom = r.access.allowFrom.includes(senderId)
    ? r.access.allowFrom
    : [...r.access.allowFrom, senderId];
  const pending = { ...r.access.pending };
  delete pending[code];
  const dmPolicy = lock ? "allowlist" : r.access.dmPolicy;
  writeAccess(stateDir, r.raw, { ...r.access, dmPolicy, allowFrom, pending });
  // The plugin polls approved/ and sends "Paired! Say hi to Claude."
  const p = paths(stateDir);
  ensureDir(p.approved);
  fs.writeFileSync(path.join(p.approved, senderId), chatId, { mode: 0o600 });
  return { ok: true, senderId, locked: dmPolicy === "allowlist" };
}

/** Discard every pending request of one Telegram user (the page has no codes). */
export function denyPairingBySender(stateDir, rawSender) {
  const senderId = typeof rawSender === "string" ? rawSender.trim() : "";
  if (!ID_RE.test(senderId)) return { ok: false, error: "Unknown Telegram user." };
  const r = readAccess(stateDir);
  if (!r.ok) return r;
  const pending = { ...r.access.pending };
  let found = false;
  for (const [code, p] of Object.entries(pending)) {
    if (p && typeof p === "object" && String(p.senderId) === senderId) {
      delete pending[code];
      found = true;
    }
  }
  if (!found) return { ok: false, error: "No pending request from this user." };
  writeAccess(stateDir, r.raw, { ...r.access, pending });
  return { ok: true };
}

/** Remove a paired user: they can no longer talk to the bot. */
export function removeAllowed(stateDir, rawSender) {
  const senderId = typeof rawSender === "string" ? rawSender.trim() : "";
  if (!ID_RE.test(senderId)) return { ok: false, error: "Unknown Telegram user." };
  const r = readAccess(stateDir);
  if (!r.ok) return r;
  if (!r.access.allowFrom.includes(senderId))
    return { ok: false, error: "This user is not paired." };
  const allowFrom = r.access.allowFrom.filter((id) => id !== senderId);
  writeAccess(stateDir, r.raw, { ...r.access, allowFrom });
  fs.rmSync(path.join(paths(stateDir).approved, senderId), { force: true });
  return { ok: true, senderId };
}

/** Discard a pending code: what `/telegram:access deny <code>` does. */
export function denyPairing(stateDir, rawCode) {
  const code = typeof rawCode === "string" ? rawCode.trim().toLowerCase() : "";
  if (!PAIR_CODE_RE.test(code))
    return { ok: false, error: "A pairing code is 6 characters (0-9, a-f)." };
  const r = readAccess(stateDir);
  if (!r.ok) return r;
  if (!(code in r.access.pending))
    return { ok: false, error: `No pending request with code ${code}.` };
  const pending = { ...r.access.pending };
  delete pending[code];
  writeAccess(stateDir, r.raw, { ...r.access, pending });
  return { ok: true };
}

/** `/telegram:access policy <mode>`. */
export function setPolicy(stateDir, mode) {
  if (!POLICIES.has(mode)) return { ok: false, error: "Unknown policy." };
  const r = readAccess(stateDir);
  if (!r.ok) return r;
  writeAccess(stateDir, r.raw, { ...r.access, dmPolicy: mode });
  return { ok: true };
}

/**
 * Check the token with Telegram's getMe. The token is only in the URL of a
 * server-side fetch, never on a command line or in a log.
 * @returns {Promise<{ ok: true, username: string } | { ok: false, error: string }>}
 */
export async function checkBotToken(token, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.ok && typeof body.result?.username === "string") {
      return { ok: true, username: body.result.username };
    }
    return {
      ok: false,
      error:
        res.status === 401 ? "Telegram rejected this token." : `Telegram answered ${res.status}.`,
    };
  } catch {
    return { ok: false, error: "Could not reach Telegram to check the token." };
  }
}

// ── Bot API calls made by the supervisor itself ────────────────────────
// Never getUpdates: Telegram allows one poller per token, and that is the
// plugin. The token is only in the URL of a server-side fetch.

async function botCall(token, method, params, { fetchImpl = fetch, timeoutMs = 8_000 } = {}) {
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.ok) return { ok: true, result: body.result };
    return { ok: false, error: `Telegram answered ${res.status}.` };
  } catch {
    return { ok: false, error: "Could not reach Telegram." };
  }
}

/**
 * Who a Telegram user is (`getChat` on their private chat with the bot,
 * which exists once they have written to it).
 * @returns {Promise<{ ok: true, username: string | null, name: string | null } | { ok: false, error: string }>}
 */
export async function lookupTelegramUser(token, id, opts = {}) {
  if (!ID_RE.test(String(id))) return { ok: false, error: "Unknown Telegram user." };
  const r = await botCall(token, "getChat", { chat_id: String(id) }, opts);
  if (!r.ok) return r;
  const u = r.result ?? {};
  const name = [u.first_name, u.last_name].filter((x) => typeof x === "string").join(" ");
  return {
    ok: true,
    username: typeof u.username === "string" ? u.username : null,
    name: name ? name.slice(0, 64) : null,
  };
}

/**
 * Updates Telegram holds for the bot that nobody has picked up yet. With
 * long polling, a live plugin keeps this at 0; a growing backlog means the
 * bot is deaf.
 * @returns {Promise<{ ok: true, pending: number } | { ok: false, error: string }>}
 */
export async function getBacklog(token, opts = {}) {
  const r = await botCall(token, "getWebhookInfo", {}, opts);
  if (!r.ok) return r;
  const n = r.result?.pending_update_count;
  return typeof n === "number" ? { ok: true, pending: n } : { ok: false, error: "No count." };
}

/** Send a plain text message (supervisor alerts). */
export async function sendTelegramMessage(token, chatId, text, opts = {}) {
  if (!ID_RE.test(String(chatId))) return { ok: false, error: "Unknown chat." };
  return botCall(
    token,
    "sendMessage",
    { chat_id: String(chatId), text: String(text).slice(0, 4000) },
    opts
  );
}

/**
 * Tell the paired users something (supervisor alerts). Works without the
 * plugin's poller. Never throws; returns the errors, if any.
 */
export async function alertPairedUsers(stateDir, text, opts = {}) {
  const token = readBotToken(stateDir);
  const access = readAccess(stateDir);
  if (!token || !access.ok) return ["no bot token or no readable access.json"];
  const errors = [];
  for (const id of access.access.allowFrom.slice(0, 5)) {
    const r = await sendTelegramMessage(token, id, text, opts);
    if (!r.ok) errors.push(r.error);
  }
  return errors;
}
