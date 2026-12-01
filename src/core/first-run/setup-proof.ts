/**
 * A-03 / A-02 (2026-11 audit) — proof required to claim an instance.
 *
 * Claiming an instance in first-run mode (POST /api/welcome/claim) is what
 * leads to minting its key, so the first visitor of a public URL must not
 * win by default. A NEW claim needs one of:
 *
 *  1. `KEBAB_SETUP_TOKEN` — a setup password set in the host's environment
 *     (the Vercel Deploy Button asks for it at deploy time);
 *  2. otherwise, a setup code the instance generates itself and prints to
 *     its runtime log (Vercel → project → Logs, `docker compose logs`…).
 *     Only someone with access to the host's logs can read it. It lives in
 *     KV (SETUP_CODE_KV_KEY, 7 days) and is printed again, at
 *     most once a minute, while a claim is waiting for it.
 *
 * This also covers recovery (A-02): an instance put back in first-run mode
 * by KEBAB_RECOVERY_RESET cannot be claimed without the same proof.
 *
 * Local development: `next dev` (NODE_ENV=development) needs no proof, and
 * `KEBAB_SETUP_OPEN=1` turns the check off on a machine nobody else can
 * reach. Both are ignored on Vercel.
 */

import { randomInt, timingSafeEqual } from "node:crypto";
import { getKVStore } from "../kv-store";
import { SETUP_CODE_KV_KEY } from "./bootstrap";
import { getConfig } from "../config-facade";
import { toMsg } from "../error-utils";

const SETUP_CODE_TTL_SECONDS = 7 * 24 * 3600;
const RELOG_INTERVAL_MS = 60_000;
/** Crockford-style alphabet: no 0/O, 1/I/L confusion. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

let lastLoggedAt = 0;

/** Where the expected proof comes from — the welcome page explains each. */
export type SetupProofSource = "env" | "log";

/** True when claiming needs no proof (local development only). */
export function isSetupOpen(): boolean {
  if (getConfig("VERCEL") === "1") return false;
  if (getConfig("KEBAB_SETUP_OPEN") === "1") return true;
  return getConfig("NODE_ENV") === "development";
}

/** 15 characters in three groups: about 74 bits. */
function generateSetupCode(): string {
  const groups: string[] = [];
  for (let g = 0; g < 3; g++) {
    let s = "";
    for (let i = 0; i < 5; i++) s += ALPHABET[randomInt(ALPHABET.length)];
    groups.push(s);
  }
  return groups.join("-");
}

/** Constant-time compare (local: auth.ts imports the first-run barrel). */
function safeCompare(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Codes are compared without case, spaces or dashes. */
function normalizeCode(v: string): string {
  return v.toUpperCase().replace(/[\s-]/g, "");
}

function logSetupCode(code: string): void {
  lastLoggedAt = Date.now();
  console.warn(
    `[Doggybrain setup] Setup code: ${code} — open /welcome on this instance and enter it to claim it. ` +
      "(Shown because nobody has claimed this instance yet. Set KEBAB_SETUP_TOKEN to choose your own.)"
  );
}

/**
 * The current setup code, created (and printed) when there is none. The
 * creation is first-writer-wins in KV so two instances agree on one code.
 */
export async function ensureSetupCode(): Promise<string> {
  const kv = getKVStore();
  const existing = await kv.get(SETUP_CODE_KV_KEY);
  if (existing) {
    if (Date.now() - lastLoggedAt > RELOG_INTERVAL_MS) logSetupCode(existing);
    return existing;
  }
  const code = generateSetupCode();
  if (typeof kv.setIfNotExists === "function") {
    const res = await kv.setIfNotExists(SETUP_CODE_KV_KEY, code, {
      ttlSeconds: SETUP_CODE_TTL_SECONDS,
    });
    if (!res.ok) {
      if (Date.now() - lastLoggedAt > RELOG_INTERVAL_MS) logSetupCode(res.existing);
      return res.existing;
    }
  } else {
    await kv.set(SETUP_CODE_KV_KEY, code, SETUP_CODE_TTL_SECONDS);
  }
  logSetupCode(code);
  return code;
}

/** Forget the setup code once the instance has its key (best effort). */
export async function clearSetupCode(): Promise<void> {
  try {
    await getKVStore().delete(SETUP_CODE_KV_KEY);
  } catch (err) {
    console.info(`[Doggybrain setup] setup code not cleared: ${toMsg(err)}`);
  }
}

/** The proof a request carries: `x-kebab-setup-token` header, else `?setup=`. */
export function providedSetupProof(request: Request): string {
  const header = request.headers.get("x-kebab-setup-token")?.trim();
  if (header) return header;
  try {
    return new URL(request.url).searchParams.get("setup")?.trim() ?? "";
  } catch {
    return "";
  }
}

/**
 * Whether `request` may mint a NEW claim. `ok: false` carries where the
 * expected proof comes from. A store error refuses (fail closed).
 */
export async function checkSetupProof(
  request: Request
): Promise<{ ok: true } | { ok: false; source: SetupProofSource }> {
  if (isSetupOpen()) return { ok: true };
  const provided = providedSetupProof(request);
  const expectedEnv = getConfig("KEBAB_SETUP_TOKEN");
  if (expectedEnv) {
    return provided && safeCompare(provided, expectedEnv)
      ? { ok: true }
      : { ok: false, source: "env" };
  }
  try {
    const code = await ensureSetupCode();
    if (provided && safeCompare(normalizeCode(provided), normalizeCode(code))) return { ok: true };
  } catch (err) {
    console.error(`[Doggybrain setup] setup code unavailable: ${toMsg(err)}`);
  }
  return { ok: false, source: "log" };
}

/** Test-only: reset the re-log throttle. */
export function __resetSetupProofForTests(): void {
  lastLoggedAt = 0;
}
