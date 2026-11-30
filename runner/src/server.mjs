// Doggybrain Runner R0 — the supervisor web server.
//
// One page, behind one admin password, that connects Claude Code and pairs
// the Telegram channel without a terminal. node:http only, no framework,
// no client-side JavaScript.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  clearedSessionCookie,
  createRateLimiter,
  createSessionStore,
  isSameOrigin,
  parseCookies,
  safeEqual,
  SESSION_COOKIE,
  sessionCookie,
} from "./auth.mjs";
import { createChannel } from "./channel.mjs";
import { createClaudeLogin } from "./claude-login.mjs";
import { runToCompletion } from "./commands.mjs";
import { loadConfig } from "./config.mjs";
import { createLog } from "./logbuf.mjs";
import { parseAuthStatus } from "./login-parse.mjs";
import { renderLogin, renderMain } from "./page.mjs";
import { createRedactor } from "./redact.mjs";
import {
  approvePairing,
  checkBotToken,
  denyPairing,
  fileMode,
  hasBotToken,
  listPending,
  readAccess,
  readBotToken,
  saveBotToken,
  setPolicy,
} from "./telegram.mjs";

const MAX_BODY = 16 * 1024;
const STATUS_TTL_MS = 15_000;

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * @param {ReturnType<typeof loadConfig>} cfg
 * @param {{ spawnImpl?: any, fetchImpl?: typeof fetch, now?: () => number, mirrorLog?: boolean }} [deps]
 */
export function createApp(cfg, deps = {}) {
  // Children run in workDir with HOME and CLAUDE_CONFIG_DIR on the volume.
  for (const dir of [cfg.dataDir, cfg.homeDir, cfg.workDir, cfg.claudeConfigDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const redactor = createRedactor();
  redactor.addSecret(cfg.password);
  const existing = readBotToken(cfg.telegramStateDir);
  if (existing) redactor.addSecret(existing);

  const log = createLog({ redactor, mirror: deps.mirrorLog ?? true });
  const sessions = createSessionStore(deps.now ? { now: deps.now } : {});
  const limiter = createRateLimiter(deps.now ? { now: deps.now } : {});
  /** @type {Map<string, { text: string, error: boolean }>} */
  const flashes = new Map();
  const metaFile = path.join(cfg.dataDir, "runner-meta.json");
  const spawnOpts = deps.spawnImpl ? { spawnImpl: deps.spawnImpl } : {};

  let authCache = { at: 0, value: { loggedIn: false, parsed: false } };
  let claudeVersion = null;

  async function refreshAuth(force = false) {
    const t = Date.now();
    if (!force && t - authCache.at < STATUS_TTL_MS) return authCache.value;
    const r = await runToCompletion("status", cfg, { ...spawnOpts, timeoutMs: 20_000 });
    const value = parseAuthStatus(r.stdout);
    authCache = { at: t, value };
    if (!claudeVersion) {
      const v = await runToCompletion("version", cfg, { ...spawnOpts, timeoutMs: 20_000 });
      if (v.code === 0) claudeVersion = v.stdout.trim().slice(0, 80);
    }
    return value;
  }

  const login = createClaudeLogin({
    cfg,
    log,
    redactor,
    ...spawnOpts,
    onSuccess: () => {
      authCache.at = 0;
      log.info("login", "Claude Code is connected");
    },
  });
  const channel = createChannel({
    cfg,
    log,
    ...spawnOpts,
    hasToken: () => hasBotToken(cfg.telegramStateDir),
  });

  function readMeta() {
    try {
      return JSON.parse(fs.readFileSync(metaFile, "utf8"));
    } catch {
      return {};
    }
  }
  function writeMeta(meta) {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n", { mode: 0o600 });
  }

  function clientKey(req) {
    if (cfg.trustProxy) {
      const xff = req.headers["x-forwarded-for"];
      if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
    }
    return req.socket.remoteAddress ?? "unknown";
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      ...headers,
    });
    res.end(body);
  }
  function redirect(res, headers = {}) {
    res.writeHead(303, { ...SECURITY_HEADERS, Location: "/", ...headers });
    res.end();
  }
  function setFlash(session, result, okText) {
    flashes.set(
      session.id,
      result.ok ? { text: okText, error: false } : { text: result.error, error: true }
    );
  }

  async function view(session) {
    const auth = await refreshAuth();
    const access = readAccess(cfg.telegramStateDir);
    const meta = readMeta();
    const flash = flashes.get(session.id) ?? null;
    flashes.delete(session.id);
    const envFile = path.join(cfg.telegramStateDir, ".env");
    return {
      csrf: session.csrf,
      flash,
      auth,
      claudeVersion,
      claudeConfigDir: cfg.claudeConfigDir,
      login: login.state(),
      channel: channel.state(),
      telegram: {
        hasToken: hasBotToken(cfg.telegramStateDir),
        tokenModeOk: fileMode(envFile) === null || fileMode(envFile) === 0o600,
        botUsername: typeof meta.botUsername === "string" ? meta.botUsername : null,
        policy: access.ok ? access.access.dmPolicy : null,
        allowFrom: access.ok ? access.access.allowFrom : [],
        pending: listPending(cfg.telegramStateDir),
      },
      logs: log.lines(),
    };
  }

  /** POST actions, all behind session + CSRF. */
  const actions = {
    "/logout": async (session, _form, res) => {
      sessions.destroy(session.id);
      redirect(res, { "Set-Cookie": clearedSessionCookie({ secure: cfg.secureCookie }) });
      return true;
    },
    "/claude/start": async (session) => setFlash(session, login.start(), "Sign-in started."),
    "/claude/code": async (session, form) =>
      setFlash(session, login.submitCode(form.get("code")), "Code sent. Checking…"),
    "/claude/cancel": async (session) => {
      login.cancel();
      setFlash(session, { ok: true }, "Sign-in cancelled.");
    },
    "/claude/refresh": async (session) => {
      await refreshAuth(true);
      setFlash(session, { ok: true }, "Status refreshed.");
    },
    "/telegram/token": async (session, form) => {
      const raw = form.get("token");
      if (typeof raw === "string") redactor.addSecret(raw.trim());
      const r = saveBotToken(cfg.telegramStateDir, raw);
      if (!r.ok) return setFlash(session, r);
      log.info("telegram", "bot token saved (not logged)");
      const check = await checkBotToken(
        raw.trim(),
        deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}
      );
      if (check.ok) writeMeta({ ...readMeta(), botUsername: check.username });
      else writeMeta({ ...readMeta(), botUsername: null });
      const restart = channel.state().phase === "running" ? " Restart the channel to use it." : "";
      setFlash(
        session,
        { ok: true },
        check.ok
          ? `Token saved: bot @${check.username}.${restart}`
          : `Token saved, but not verified: ${check.error}${restart}`
      );
    },
    "/telegram/start": async (session) =>
      setFlash(session, await channel.start(), "Channel session started."),
    "/telegram/stop": async (session) =>
      setFlash(session, channel.stop(), "Stopping the channel session."),
    "/telegram/approve": async (session, form) => {
      const r = approvePairing(cfg.telegramStateDir, form.get("code"));
      if (r.ok) log.info("telegram", `pairing approved for Telegram user ${r.senderId}`);
      setFlash(
        session,
        r,
        r.ok ? `Approved Telegram user ${r.senderId}. The bot tells them "Paired!".` : ""
      );
    },
    "/telegram/deny": async (session, form) => {
      const r = denyPairing(cfg.telegramStateDir, form.get("code"));
      if (r.ok) log.info("telegram", "pairing request denied");
      setFlash(session, r, "Request discarded.");
    },
    "/telegram/policy": async (session, form) => {
      const mode = form.get("policy");
      const r = setPolicy(cfg.telegramStateDir, mode);
      if (r.ok) log.info("telegram", `policy set to ${mode}`);
      setFlash(session, r, `Policy set to ${mode}.`);
    },
  };

  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://runner.local");
    const cookies = parseCookies(req.headers.cookie);
    const session = sessions.get(cookies[SESSION_COOKIE]);

    if (req.method === "GET" && url.pathname === "/healthz") {
      return send(res, 200, "ok", { "Content-Type": "text/plain; charset=utf-8" });
    }

    if (req.method === "GET" && url.pathname === "/") {
      if (!session) return send(res, 200, renderLogin());
      return send(res, 200, renderMain(await view(session)));
    }

    if (req.method !== "POST") return send(res, url.pathname === "/" ? 405 : 404, "Not found");
    if (!isSameOrigin(req.headers, { trustProxy: cfg.trustProxy })) {
      return send(res, 403, "Cross-site request refused.");
    }
    const ctype = String(req.headers["content-type"] ?? "")
      .split(";")[0]
      .trim();
    if (ctype !== "application/x-www-form-urlencoded")
      return send(res, 415, "Unsupported content type.");
    let form;
    try {
      form = new URLSearchParams(await readBody(req));
    } catch (err) {
      return send(res, err?.status ?? 400, "Bad request.");
    }

    if (url.pathname === "/login") {
      const key = clientKey(req);
      const gate = limiter.check(key);
      if (!gate.allowed) {
        log.info("auth", "sign-in refused: too many failed attempts");
        return send(res, 429, renderLogin({ error: "Too many attempts. Try again later." }), {
          "Retry-After": String(gate.retryAfterSec),
        });
      }
      if (!safeEqual(form.get("password") ?? "", cfg.password)) {
        limiter.fail(key);
        log.info("auth", "failed sign-in");
        return send(res, 401, renderLogin({ error: "Wrong password." }));
      }
      limiter.succeed(key);
      const s = sessions.create();
      log.info("auth", "owner signed in");
      return redirect(res, { "Set-Cookie": sessionCookie(s.id, { secure: cfg.secureCookie }) });
    }

    const action = Object.hasOwn(actions, url.pathname) ? actions[url.pathname] : null;
    if (!action) return send(res, 404, "Not found");
    if (!session) return send(res, 401, renderLogin({ error: "Sign in first." }));
    if (!sessions.checkCsrf(session, form.get("csrf")))
      return send(res, 403, "Invalid CSRF token. Reload the page.");
    const handled = await action(session, form, res);
    if (!handled) redirect(res);
  }

  return {
    handler(req, res) {
      handle(req, res).catch((err) => {
        log.info("http", `error: ${err?.message ?? err}`);
        if (!res.headersSent) send(res, 500, "Internal error.");
        else res.end();
      });
    },
    log,
    login,
    channel,
    sessions,
  };
}

export function main() {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (err) {
    process.stderr.write(`[runner] ${err.message}\n`);
    process.exit(1);
  }
  const app = createApp(cfg);
  const server = http.createServer(app.handler);
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.listen(cfg.port, cfg.bind, () => {
    app.log.info("runner", `listening on http://${cfg.bind}:${cfg.port} (data in ${cfg.dataDir})`);
  });
  const shutdown = () => {
    app.log.info("runner", "shutting down");
    app.login.cancel();
    app.channel.stop();
    server.close();
    setTimeout(() => process.exit(0), 6000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
