// Admin authentication for the supervisor page: one password, an HttpOnly
// session cookie, a CSRF token per session, and a rate limit on the
// password form. Everything is in memory: a restart logs the owner out.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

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
 * Failed-attempt limiter for the password form: `perKey` failures per
 * window per client, and `global` failures per window overall (so that
 * rotating addresses does not buy unlimited guesses).
 */
export function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  perKey = 5,
  global = 30,
  now = () => Date.now(),
} = {}) {
  /** @type {Map<string, number[]>} */
  const failures = new Map();
  /** @type {number[]} */
  let all = [];

  const prune = (list) => list.filter((t) => t > now() - windowMs);

  return {
    /** @returns {{ allowed: boolean, retryAfterSec: number }} */
    check(key) {
      all = prune(all);
      const mine = prune(failures.get(key) ?? []);
      if (mine.length) failures.set(key, mine);
      else failures.delete(key);
      const blockedBy = mine.length >= perKey ? mine : all.length >= global ? all : null;
      if (!blockedBy) return { allowed: true, retryAfterSec: 0 };
      const oldest = Math.min(...blockedBy);
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now()) / 1000)),
      };
    },
    fail(key) {
      const mine = prune(failures.get(key) ?? []);
      mine.push(now());
      failures.set(key, mine);
      all = prune(all);
      all.push(now());
    },
    succeed(key) {
      failures.delete(key);
    },
  };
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
