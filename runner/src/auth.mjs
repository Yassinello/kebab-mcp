// Admin authentication for the supervisor page: one password (checked
// against its scrypt hash, see password.mjs), an HttpOnly session cookie, a
// CSRF token per session, and a per-client lockout on the password form.
// Everything is in memory: a restart logs the owner out.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export const SESSION_COOKIE = "runner_sid";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** Constant-time comparison of two strings of any length. */
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  // Hash both sides so the comparison length never depends on the input.
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export function createSessionStore({ now = () => Date.now(), ttlMs = SESSION_TTL_MS } = {}) {
  /** @type {Map<string, { csrf: string, expiresAt: number }>} */
  const sessions = new Map();

  function sweep() {
    const t = now();
    for (const [id, s] of sessions) if (s.expiresAt <= t) sessions.delete(id);
  }

  return {
    create() {
      sweep();
      const id = randomBytes(32).toString("base64url");
      const csrf = randomBytes(32).toString("base64url");
      sessions.set(id, { csrf, expiresAt: now() + ttlMs });
      return { id, csrf };
    },
    /** @returns {{ id: string, csrf: string } | null} */
    get(id) {
      if (typeof id !== "string" || id.length === 0) return null;
      const s = sessions.get(id);
      if (!s) return null;
      if (s.expiresAt <= now()) {
        sessions.delete(id);
        return null;
      }
      return { id, csrf: s.csrf };
    },
    destroy(id) {
      sessions.delete(id);
    },
    checkCsrf(session, token) {
      return Boolean(session) && safeEqual(session.csrf, typeof token === "string" ? token : "");
    },
    size() {
      sweep();
      return sessions.size;
    },
  };
}

/**
 * Failed-attempt limiter for the password form, per client address
 * (finding C-05). After `freeFailures` failures a client is locked out for
 * `baseLockMs`, doubled at each further failure up to `maxLockMs`. There is
 * no global budget: a stranger cannot lock the owner out by failing from
 * many addresses. A client's history is forgotten after `forgetMs` without
 * a failure, or at its next success.
 */
export function createRateLimiter({
  freeFailures = 5,
  baseLockMs = 60_000,
  maxLockMs = 60 * 60_000,
  forgetMs = 24 * 60 * 60_000,
  maxKeys = 10_000,
  now = () => Date.now(),
} = {}) {
  /** @type {Map<string, { failures: number, lockedUntil: number, lastAt: number }>} */
  const clients = new Map();

  function entry(key) {
    const e = clients.get(key);
    if (e && now() - e.lastAt >= forgetMs && e.lockedUntil <= now()) {
      clients.delete(key);
      return null;
    }
    return e ?? null;
  }

  return {
    /** @returns {{ allowed: boolean, retryAfterSec: number }} */
    check(key) {
      const e = entry(key);
      if (!e || e.lockedUntil <= now()) return { allowed: true, retryAfterSec: 0 };
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((e.lockedUntil - now()) / 1000)),
      };
    },
    fail(key) {
      const e = entry(key) ?? { failures: 0, lockedUntil: 0, lastAt: 0 };
      e.failures += 1;
      e.lastAt = now();
      if (e.failures >= freeFailures) {
        const lock = Math.min(maxLockMs, baseLockMs * 2 ** Math.min(20, e.failures - freeFailures));
        e.lockedUntil = now() + lock;
      }
      clients.delete(key);
      clients.set(key, e);
      // Bounded memory: drop the oldest entries first.
      while (clients.size > maxKeys) clients.delete(clients.keys().next().value);
    },
    succeed(key) {
      clients.delete(key);
    },
    size: () => clients.size,
  };
}

/** Expand an IPv6 address to its 8 groups, or null. */
function ipv6Groups(ip) {
  const [head, tail, extra] = ip.split("::");
  if (extra !== undefined) return null;
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail ? tail.split(":") : [];
  const missing = 8 - h.length - t.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return null;
  const groups = [...h, ...Array(tail === undefined ? 0 : missing).fill("0"), ...t];
  return groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? groups : null;
}

/**
 * The key a client is counted under: an IPv4 address as is (also when
 * written as ::ffff:a.b.c.d), an IPv6 address by its /64, since one
 * subscriber usually holds a whole /64.
 */
export function normalizeIp(raw) {
  const ip = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
    if (mapped && isIP(mapped[1]) === 4) return mapped[1];
    const groups = ipv6Groups(ip);
    if (groups)
      return (
        groups
          .slice(0, 4)
          .map((g) => g.replace(/^0+(?=.)/, ""))
          .join(":") + "::/64"
      );
    return ip;
  }
  return "unknown";
}

/**
 * The client address. Without a trusted proxy: the socket's peer. Behind
 * `hops` trusted proxies that each append to X-Forwarded-For: the entry
 * `hops` places from the right, the one the nearest proxy wrote. The
 * left-most entries are whatever the client sent, never trusted.
 * @param {{ headers: Record<string, string | string[] | undefined>, socket: { remoteAddress?: string } }} req
 */
export function clientAddress(req, { trustProxy = false, hops = 1 } = {}) {
  const peer = normalizeIp(req.socket?.remoteAddress);
  if (!trustProxy) return peer;
  const raw = req.headers["x-forwarded-for"];
  const list = (Array.isArray(raw) ? raw.join(",") : (raw ?? ""))
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const candidate = list[list.length - hops];
  if (candidate === undefined) return peer;
  const ip = normalizeIp(candidate);
  return ip === "unknown" ? peer : ip;
}

/** Parse a Cookie header into a plain object (first value wins). */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = {};
  if (typeof header !== "string") return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (k in out) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // malformed value: ignore
    }
  }
  return out;
}

export function sessionCookie(id, { secure }) {
  return [
    `${SESSION_COOKIE}=${id}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    secure ? "Secure" : null,
  ]
    .filter(Boolean)
    .join("; ");
}

export function clearedSessionCookie({ secure }) {
  return [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
    secure ? "Secure" : null,
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * Cross-site request check on top of the CSRF token: when the browser says
 * where the request comes from (Origin or Sec-Fetch-Site), it must be us.
 * @param {Record<string, string | string[] | undefined>} headers
 */
export function isSameOrigin(headers, { trustProxy = false } = {}) {
  const site = headers["sec-fetch-site"];
  if (typeof site === "string" && site !== "same-origin" && site !== "none") return false;
  const origin = headers["origin"];
  if (typeof origin !== "string" || origin === "") return true;
  if (origin === "null") return false;
  const fwd = trustProxy ? headers["x-forwarded-host"] : undefined;
  const host = typeof fwd === "string" && fwd !== "" ? fwd : headers["host"];
  if (typeof host !== "string") return false;
  try {
    return new URL(origin).host === host.split(",")[0].trim();
  } catch {
    return false;
  }
}
