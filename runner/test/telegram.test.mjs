import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  approvePairing,
  checkBotToken,
  denyPairing,
  denyPairingBySender,
  getBacklog,
  lookupTelegramUser,
  removeAllowed,
  sendTelegramMessage,
  fileMode,
  hasBotToken,
  listPending,
  readAccess,
  readBotToken,
  saveBotToken,
  setPolicy,
} from "../src/telegram.mjs";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "access.pending.json");
const TOKEN = "123456789:AAHfiqksKZ8abcdefghijklmnopqrstuvwxyz";
const NOW = 1796063000000;
let dir;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "runner-tg-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const seed = () => fs.copyFileSync(FIXTURE, path.join(dir, "access.json"));
const access = () => JSON.parse(fs.readFileSync(path.join(dir, "access.json"), "utf8"));

describe("bot token", () => {
  it("writes TELEGRAM_BOT_TOKEN=<token> in .env with mode 600, keeping other lines", () => {
    fs.writeFileSync(path.join(dir, ".env"), "OTHER=1\nTELEGRAM_BOT_TOKEN=old\n");
    expect(saveBotToken(dir, `  ${TOKEN}\n`)).toEqual({ ok: true });
    expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toBe(
      `OTHER=1\nTELEGRAM_BOT_TOKEN=${TOKEN}\n`
    );
    expect(fileMode(path.join(dir, ".env"))).toBe(0o600);
    expect(hasBotToken(dir)).toBe(true);
    expect(readBotToken(dir)).toBe(TOKEN);
  });
  it("creates the state folder with mode 700", () => {
    const nested = path.join(dir, "channels", "telegram");
    expect(saveBotToken(nested, TOKEN).ok).toBe(true);
    expect(fileMode(nested)).toBe(0o700);
  });
  it("refuses something that is not a BotFather token, and writes nothing", () => {
    for (const bad of ["", "hello", "123:short", `${TOKEN}\nEVIL=1`, 42]) {
      expect(saveBotToken(dir, bad).ok).toBe(false);
    }
    expect(fs.existsSync(path.join(dir, ".env"))).toBe(false);
    expect(hasBotToken(dir)).toBe(false);
  });
  it("checks the token with getMe without leaking it in errors", async () => {
    const ok = await checkBotToken(TOKEN, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, result: { username: "my_bot" } })),
    });
    expect(ok).toEqual({ ok: true, username: "my_bot" });
    const bad = await checkBotToken(TOKEN, {
      fetchImpl: async () => new Response("{}", { status: 401 }),
    });
    expect(bad.ok).toBe(false);
    const down = await checkBotToken(TOKEN, {
      fetchImpl: async () => {
        throw new Error(`connect failed https://api.telegram.org/bot${TOKEN}/getMe`);
      },
    });
    expect(JSON.stringify(down)).not.toContain(TOKEN);
  });
});

describe("access.json", () => {
  it("reads the plugin defaults when the file is missing", () => {
    const r = readAccess(dir);
    expect(r).toMatchObject({
      ok: true,
      exists: false,
      access: { dmPolicy: "pairing", allowFrom: [], pending: {} },
    });
  });

  it("lists pending requests, leaving expired ones out", () => {
    seed();
    const r = listPending(dir, NOW);
    expect(r.ok && r.items.map((i) => i.code)).toEqual(["a4f91c"]);
  });

  it("approves a code exactly like /telegram:access pair", () => {
    seed();
    expect(approvePairing(dir, "A4F91C", NOW)).toEqual({
      ok: true,
      senderId: "412587349",
      locked: false,
    });
    const a = access();
    expect(a.allowFrom).toEqual(["412587349"]);
    expect(a.pending).not.toHaveProperty("a4f91c");
    expect(a.pending).toHaveProperty("0b1d2e"); // not ours to prune
    // keys we do not manage survive
    expect(a.ackReaction).toBe("👀");
    expect(a.textChunkLimit).toBe(4096);
    expect(a.dmPolicy).toBe("pairing");
    // 2-space JSON + newline, mode 600, like saveAccess() in server.ts
    const text = fs.readFileSync(path.join(dir, "access.json"), "utf8");
    expect(text).toBe(JSON.stringify(a, null, 2) + "\n");
    expect(fileMode(path.join(dir, "access.json"))).toBe(0o600);
    // approved/<senderId> = chatId, polled by the plugin
    expect(fs.readFileSync(path.join(dir, "approved", "412587349"), "utf8")).toBe("412587349");
  });

  it("does not duplicate a sender already allowed", () => {
    seed();
    const a = access();
    a.allowFrom = ["412587349"];
    fs.writeFileSync(path.join(dir, "access.json"), JSON.stringify(a));
    approvePairing(dir, "a4f91c", NOW);
    expect(access().allowFrom).toEqual(["412587349"]);
  });

  it("refuses expired, unknown and malformed codes without writing", () => {
    seed();
    const before = fs.readFileSync(path.join(dir, "access.json"), "utf8");
    expect(approvePairing(dir, "0b1d2e", NOW).ok).toBe(false);
    expect(approvePairing(dir, "ffffff", NOW).ok).toBe(false);
    expect(approvePairing(dir, "../../x", NOW).ok).toBe(false);
    expect(approvePairing(dir, "", NOW).ok).toBe(false);
    expect(fs.readFileSync(path.join(dir, "access.json"), "utf8")).toBe(before);
    expect(fs.existsSync(path.join(dir, "approved"))).toBe(false);
  });

  it("refuses a pending entry whose sender id could escape approved/", () => {
    seed();
    const a = access();
    a.pending.a4f91c.senderId = "../../etc/passwd";
    fs.writeFileSync(path.join(dir, "access.json"), JSON.stringify(a));
    expect(approvePairing(dir, "a4f91c", NOW).ok).toBe(false);
    expect(access().allowFrom).toEqual([]);
  });

  it("leaves a corrupt file untouched", () => {
    fs.writeFileSync(path.join(dir, "access.json"), "{not json");
    expect(approvePairing(dir, "a4f91c", NOW).ok).toBe(false);
    expect(setPolicy(dir, "allowlist").ok).toBe(false);
    expect(fs.readFileSync(path.join(dir, "access.json"), "utf8")).toBe("{not json");
  });

  it("denies a code and sets the policy", () => {
    seed();
    expect(denyPairing(dir, "a4f91c").ok).toBe(true);
    expect(access().pending).not.toHaveProperty("a4f91c");
    expect(access().allowFrom).toEqual([]);
    expect(setPolicy(dir, "allowlist").ok).toBe(true);
    expect(access().dmPolicy).toBe("allowlist");
    expect(setPolicy(dir, "open").ok).toBe(false);
  });
});

describe("pairing management (C-02)", () => {
  it("approves and locks to the allowlist in one write", () => {
    seed();
    expect(approvePairing(dir, "a4f91c", NOW, { lock: true })).toMatchObject({
      ok: true,
      locked: true,
    });
    expect(access()).toMatchObject({ dmPolicy: "allowlist", allowFrom: ["412587349"] });
  });
  it("denies the requests of one user without knowing the code", () => {
    seed();
    expect(denyPairingBySender(dir, "412587349").ok).toBe(true);
    expect(access().pending).not.toHaveProperty("a4f91c");
    expect(access().pending).toHaveProperty("0b1d2e");
    expect(denyPairingBySender(dir, "412587349").ok).toBe(false);
    expect(denyPairingBySender(dir, "../x").ok).toBe(false);
  });
  it("removes a paired user and their approval marker", () => {
    seed();
    approvePairing(dir, "a4f91c", NOW);
    expect(removeAllowed(dir, "412587349")).toEqual({ ok: true, senderId: "412587349" });
    expect(access().allowFrom).toEqual([]);
    expect(fs.existsSync(path.join(dir, "approved", "412587349"))).toBe(false);
    expect(access().ackReaction).toBe("👀"); // other keys kept
    expect(removeAllowed(dir, "412587349").ok).toBe(false);
    expect(removeAllowed(dir, "1/../../x").ok).toBe(false);
  });
});

describe("bot API calls of the supervisor", () => {
  const api = (result, status = 200) => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify(status === 200 ? { ok: true, result } : { ok: false }), {
        status,
      });
    };
    return { calls, fetchImpl };
  };
  it("looks up a user's @username with getChat", async () => {
    const { calls, fetchImpl } = api({ id: 412587349, username: "owner_tg", first_name: "Ada" });
    expect(await lookupTelegramUser(TOKEN, "412587349", { fetchImpl })).toEqual({
      ok: true,
      username: "owner_tg",
      name: "Ada",
    });
    expect(calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/getChat`);
    expect(calls[0].body).toEqual({ chat_id: "412587349" });
    expect((await lookupTelegramUser(TOKEN, "x/../y", { fetchImpl })).ok).toBe(false);
    expect(calls).toHaveLength(1);
  });
  it("reads the backlog with getWebhookInfo and sends alerts, never leaking the token", async () => {
    const { fetchImpl } = api({ url: "", pending_update_count: 4 });
    expect(await getBacklog(TOKEN, { fetchImpl })).toEqual({ ok: true, pending: 4 });
    const down = async () => {
      throw new Error(`connect failed https://api.telegram.org/bot${TOKEN}/sendMessage`);
    };
    const r = await sendTelegramMessage(TOKEN, "412587349", "hi", { fetchImpl: down });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect((await getBacklog(TOKEN, api(null, 401))).ok).toBe(false);
  });
});
