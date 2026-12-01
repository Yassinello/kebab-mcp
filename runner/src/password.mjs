// The admin password, kept as a scrypt hash only.
//
// The owner sets either RUNNER_ADMIN_PASSWORD_HASH (preferred: the plain
// password never reaches the server) or RUNNER_ADMIN_PASSWORD, which is
// hashed once at start; the plain value is then only used to mask it in the
// log. Format: scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>.
//
//   node src/password.mjs    reads a password on stdin, prints its hash

import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

const DEFAULT_PARAMS = Object.freeze({ N: 32768, r: 8, p: 1 });
const KEYLEN = 32;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

/** Memory scrypt needs for these parameters, with headroom. */
const maxmemFor = ({ N, r, p }) => 256 * N * r * p + 1024 * 1024;

/**
 * Hash a password. Synchronous: used once at start, and by the CLI.
 * @param {string} password
 */
export function hashPassword(password, params = DEFAULT_PARAMS) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, KEYLEN, { ...params, maxmem: maxmemFor(params) });
  return [
    "scrypt",
    params.N,
    params.r,
    params.p,
    salt.toString("base64url"),
    hash.toString("base64url"),
  ].join("$");
}

/**
 * Parse a stored hash. Returns null for anything malformed or with
 * parameters out of a sane range (a hostile value must not make the server
 * allocate gigabytes).
 * @returns {{ N: number, r: number, p: number, salt: Buffer, hash: Buffer } | null}
 */
export function parsePasswordHash(text) {
  if (typeof text !== "string") return null;
  const parts = text.trim().split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [N, r, p] = parts.slice(1, 4).map((x) => (/^\d{1,8}$/.test(x) ? Number(x) : NaN));
  if (!Number.isInteger(N) || N < 1024 || N > 1 << 20 || (N & (N - 1)) !== 0) return null;
  if (!Number.isInteger(r) || r < 1 || r > 32) return null;
  if (!Number.isInteger(p) || p < 1 || p > 16) return null;
  if (!B64URL_RE.test(parts[4]) || !B64URL_RE.test(parts[5])) return null;
  const salt = Buffer.from(parts[4], "base64url");
  const hash = Buffer.from(parts[5], "base64url");
  if (salt.length < 16 || hash.length < 16 || hash.length > 64) return null;
  if (128 * N * r * p > 256 * 1024 * 1024) return null;
  return { N, r, p, salt, hash };
}

/**
 * Check a password against a parsed hash, in constant time, without
 * blocking the event loop.
 * @param {unknown} password
 * @param {{ N: number, r: number, p: number, salt: Buffer, hash: Buffer }} stored
 */
export function verifyPassword(password, stored) {
  return new Promise((resolve) => {
    if (typeof password !== "string" || password.length === 0 || password.length > 1024) {
      resolve(false);
      return;
    }
    const { N, r, p } = stored;
    scrypt(
      password,
      stored.salt,
      stored.hash.length,
      { N, r, p, maxmem: maxmemFor(stored) },
      (err, key) =>
        resolve(!err && key.length === stored.hash.length && timingSafeEqual(key, stored.hash))
    );
  });
}

async function cli() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const pw = Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
  if (pw.length < 12) {
    process.stderr.write("The password must be 12 characters or more.\n");
    process.exit(1);
  }
  process.stdout.write(hashPassword(pw) + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) cli();
