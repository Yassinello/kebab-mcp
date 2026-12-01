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
 *
 * Hardening (2026-12 review):
 *  - the proof is read from the `x-kebab-setup-token` header only, never
 *    from the URL (URLs end up in access logs and browser history);
 *  - a `KEBAB_SETUP_TOKEN` shorter than MIN_SETUP_TOKEN_LENGTH is ignored
 *    (the generated code is used instead, and the log and the welcome page
 *    say so);
 *  - wrong proofs are counted instance-wide in KV: past
 *    SETUP_FAILURE_LIMIT within the window, every proof is refused until
 *    the window ends, whatever the caller's address.
 */

import { randomInt, timingSafeEqual } from "node:crypto";
import { getKVStore } from "../kv-store";
import { SETUP_CODE_KV_KEY, SETUP_FAILURES_KV_KEY } from "./bootstrap";
import { getConfig } from "../config-facade";
import { toMsg } from "../error-utils";

const SETUP_CODE_TTL_SECONDS = 7 * 24 * 3600;
const RELOG_INTERVAL_MS = 60_000;
/** Shortest KEBAB_SETUP_TOKEN honoured; a shorter one counts as unset. */
export const MIN_SETUP_TOKEN_LENGTH = 12;
/** Wrong proofs allowed per window before every proof is refused. */
export const SETUP_FAILURE_LIMIT = 20;
/** Window (and lockout) length. */
export const SETUP_FAILURE_WINDOW_SECONDS = 15 * 60;
/** Crockford-style alphabet: no 0/O, 1/I/L confusion. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

let lastLoggedAt = 0;
let lastShortTokenWarningAt = 0;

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

/**
 * The proof a request carries: the `x-kebab-setup-token` header. A
 * `?setup=` query parameter is ignored on purpose (it would land in access
 * logs, proxies and browser history).
 */
export function providedSetupProof(request: Request): string {
  return request.headers.get("x-kebab-setup-token")?.trim() ?? "";
}

/**
 * KEBAB_SETUP_TOKEN when it is long enough to be a password, else null —
 * a shorter value is ignored (with a log line, at most once a minute) and
 * the instance falls back to its generated setup code.
 */
function configuredSetupToken(): { token: string | null; tooShort: boolean } {
  const raw = getConfig("KEBAB_SETUP_TOKEN") ?? "";
  if (!raw) return { token: null, tooShort: false };
  if (raw.length >= MIN_SETUP_TOKEN_LENGTH) return { token: raw, tooShort: false };
  if (Date.now() - lastShortTokenWarningAt > RELOG_INTERVAL_MS) {
    lastShortTokenWarningAt = Date.now();
    console.warn(
      `[Doggybrain setup] KEBAB_SETUP_TOKEN is shorter than ${MIN_SETUP_TOKEN_LENGTH} characters and is ignored: ` +
        "use the setup code printed below, or set a longer setup password and redeploy."
    );
  }
  return { token: null, tooShort: true };
}

/** True while too many wrong proofs were sent (fails closed on a store error). */
async function isSetupLocked(): Promise<boolean> {
  try {
    const count = Number.parseInt((await getKVStore().get(SETUP_FAILURES_KV_KEY)) ?? "0", 10);
    return Number.isFinite(count) && count >= SETUP_FAILURE_LIMIT;
  } catch (err) {
    console.error(`[Doggybrain setup] setup failure budget unavailable: ${toMsg(err)}`);
    return true;
  }
}

/** Count one wrong proof against the instance-wide budget (best effort). */
async function recordSetupFailure(): Promise<void> {
  try {
    const kv = getKVStore();
    if (typeof kv.incr === "function") {
      await kv.incr(SETUP_FAILURES_KV_KEY, { ttlSeconds: SETUP_FAILURE_WINDOW_SECONDS });
      return;
    }
    const count = Number.parseInt((await kv.get(SETUP_FAILURES_KV_KEY)) ?? "0", 10) || 0;
    await kv.set(SETUP_FAILURES_KV_KEY, String(count + 1), SETUP_FAILURE_WINDOW_SECONDS);
  } catch (err) {
    console.error(`[Doggybrain setup] setup failure not recorded: ${toMsg(err)}`);
  }
}

export type SetupProofResult =
  | { ok: true }
  | {
      ok: false;
      source: SetupProofSource;
      /** Too many wrong proofs: every proof is refused for a while. */
      locked?: boolean;
      /** KEBAB_SETUP_TOKEN is set but too short, hence ignored. */
      setupTokenTooShort?: boolean;
    };

/**
 * Whether `request` may mint a NEW claim. `ok: false` carries where the
 * expected proof comes from. A store error refuses (fail closed).
 */
export async function checkSetupProof(request: Request): Promise<SetupProofResult> {
  if (isSetupOpen()) return { ok: true };
  const provided = providedSetupProof(request);
  const { token: expectedEnv, tooShort } = configuredSetupToken();
  const source: SetupProofSource = expectedEnv ? "env" : "log";
  const refusal = (extra: { locked?: boolean } = {}): SetupProofResult => ({
    ok: false,
    source,
    ...extra,
    ...(tooShort ? { setupTokenTooShort: true } : {}),
  });

  if (await isSetupLocked()) return refusal({ locked: true });

  let expected: string | null = expectedEnv;
  if (!expectedEnv) {
    try {
      expected = await ensureSetupCode();
    } catch (err) {
      console.error(`[Doggybrain setup] setup code unavailable: ${toMsg(err)}`);
      return refusal();
    }
  }
  if (!provided) return refusal();
  const matches = expectedEnv
    ? safeCompare(provided, expectedEnv)
    : safeCompare(normalizeCode(provided), normalizeCode(expected ?? ""));
  if (matches) return { ok: true };
  await recordSetupFailure();
  return refusal();
}

/** Test-only: reset the re-log throttle. */
export function __resetSetupProofForTests(): void {
  lastLoggedAt = 0;
  lastShortTokenWarningAt = 0;
}
