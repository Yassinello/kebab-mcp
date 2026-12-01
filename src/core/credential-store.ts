/**
 * credential-store.ts — KV-backed credential persistence.
 *
 * On Vercel, the filesystem is read-only. When Upstash is configured,
 * connector credentials (GITHUB_PAT, SLACK_BOT_TOKEN, etc.) are saved
 * to KV under `cred:<KEY>` keys. On cold start, `hydrateCredentialsFromKV()`
 * loads them into an in-process snapshot (NOT process.env — SEC-02) so
 * that tool handlers reading via `getCredential()` (or through the
 * back-compat boot-env snapshot in request-context.ts) see the values.
 *
 * Key prefix: `cred:` — distinct from `settings:` (user config).
 *
 * S1 (secrets encrypted at rest): with `DOGGYBRAIN_MASTER_KEY` set, every
 * `cred:*` value (except the multi-account index) is sealed with the
 * instance's data key (secret-box.ts). The snapshot holds the values as
 * stored; `getCredential()` decrypts one at the moment it is read (the
 * opener registered below). Plaintext values left from before the key are
 * encrypted in place by `encryptPlaintextCredentials()`.
 *
 * SEC-02: pre-v0.10, saveCredentialsToKV() and hydrateCredentialsFromKV()
 * wrote to the process-global `process.env`. That was racy on warm
 * lambdas (tenant A's save mutated state visible to tenant B's
 * concurrent tool call). Now credentials flow through
 * `runWithCredentials(creds, ...)` at the request entry instead.
 */

import { bumpConfigRevision } from "./config-revision";
import { runAfterResponse } from "./after-response";
import { kvScanAll } from "./kv-store";
import { getContextKVStore, getCurrentTenantId } from "./request-context";
import { registerCredentialOpener } from "./credential-opener";
import type { KVStore } from "./kv-store";
import {
  MASTER_KEY_ENV,
  SecretBox,
  isSealedValue,
  loadSecretBox,
  resetDataKey,
  type SecretBoxState,
} from "./secret-box";
import { hasUpstashCreds } from "./upstash-env";
import { getConfig } from "./config-facade";
import { toMsg } from "./error-utils";
import { isProtectedConfigName } from "./credential-names";

export const CRED_PREFIX = "cred:";

/** Whether Upstash is configured (real KV persistence). */
export function isUpstashConfigured(): boolean {
  return hasUpstashCreds();
}

/** Whether Vercel API is configured (env var write via API). */
export function isVercelApiConfigured(): boolean {
  return Boolean(getConfig("VERCEL_TOKEN")?.trim() && getConfig("VERCEL_PROJECT_ID")?.trim());
}

/**
 * Whether a KV of this kind keeps `cred:*` across restarts: Upstash, or the
 * filesystem KV off Vercel (on Vercel it lives in /tmp).
 */
export function isDurableCredentialKv(kind: string): boolean {
  if (kind === "upstash") return true;
  return kind === "filesystem" && getConfig("VERCEL") !== "1";
}

/**
 * Detect the best storage backend for credentials.
 *
 * - "upstash"     — Upstash KV is available (instant, no redeploy)
 * - "vercel-api"  — Vercel token configured (writes via API, needs redeploy)
 * - "filesystem"  — local/Docker (filesystem KV, `data/kv.json`)
 * - "none"        — Vercel without Upstash or VERCEL_TOKEN
 */
export type StorageBackend = "upstash" | "vercel-api" | "filesystem" | "none";

export function detectStorageBackend(): StorageBackend {
  if (isUpstashConfigured()) return "upstash";
  if (getConfig("VERCEL") === "1") {
    if (isVercelApiConfigured()) return "vercel-api";
    return "none";
  }
  return "filesystem";
}

// ── Per-tenant credential snapshot (SEC-02 + HIGH-4) ──────────────────
//
// This replaces the pre-v0.10 practice of mutating process.env at
// request time. `hydrateCredentialsFromKV()` writes into the snapshot
// for the CURRENT tenant, and the transport wraps each request in
// `runWithCredentials(...)` so tool handlers see the current hydrated
// state via `getCredential()`.
//
// HIGH-4: the snapshot + hydration promise are keyed by tenant id. They
// used to be process-global, which leaked credentials across tenants on
// warm lambdas: the first tenant to trigger hydration on a cold lambda
// locked in its `cred:*` values (read via the tenant-scoped
// `getContextKVStore()`), and every subsequent tenant reused that same
// snapshot. Now each tenant gets its own memoized hydrate + snapshot, so
// tenant B never sees tenant A's connector tokens.
//
// The null-tenant (default / single-tenant deploy) path uses the
// `NULL_TENANT_KEY` sentinel and is unchanged behaviorally.
//
// Never mutated by cross-tenant writes — `saveCredentialsToKV` updates
// only the calling tenant's snapshot, mirroring its tenant-scoped KV
// write.

const NULL_TENANT_KEY = "__null__";

function tenantSnapshotKey(): string {
  return getCurrentTenantId() ?? NULL_TENANT_KEY;
}

const hydratedSnapshots = new Map<string, Record<string, string>>();

function getSnapshotForCurrentTenant(): Record<string, string> {
  const key = tenantSnapshotKey();
  let snap = hydratedSnapshots.get(key);
  if (!snap) {
    snap = {};
    hydratedSnapshots.set(key, snap);
  }
  return snap;
}

/**
 * Snapshot exposed for the transport layer to inject via
 * runWithCredentials. Returns the CURRENT tenant's snapshot (HIGH-4).
 */
export function getHydratedCredentialSnapshot(): Record<string, string> {
  return getSnapshotForCurrentTenant();
}

/**
 * Save credentials to KV under `cred:<KEY>` keys.
 *
 * S1: each value is sealed with the instance's data key when a master key
 * is set (secret-box.ts) — and refused, never written in clear, when the
 * store is locked (missing / wrong master key). Without a master key the
 * value is stored as before (plaintext, flagged in Settings → Health).
 *
 * SEC-02 change: no longer mutates `process.env`. The credentials
 * become visible to subsequent requests once a cold lambda picks them
 * up via hydrate, or once the operator issues a redeploy. Warm-lambda
 * callers in the same process will also see them on the next
 * hydrate cycle (the `hydrated` flag is reset by callers that know
 * they just saved).
 */
export async function saveCredentialsToKV(vars: Record<string, string>): Promise<void> {
  if (MASTER_KEY_ENV in vars) {
    throw new Error(`${MASTER_KEY_ENV} is read from the host's environment only.`);
  }
  const kv = getContextKVStore();
  // A fresh read of the data key for a write: another replica may have
  // created it since this one cached "off".
  const box = await refreshContextSecretBox(kv);
  const snapshot = getSnapshotForCurrentTenant();
  const sealed: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (value) sealed[key] = box.seal(`${CRED_PREFIX}${key}`, value); // throws when locked
  }
  const writes: Promise<void>[] = [];
  for (const [key, stored] of Object.entries(sealed)) {
    writes.push(kv.set(`${CRED_PREFIX}${key}`, stored));
    // Also update the in-process snapshot so the current warm lambda's
    // next request sees the new value via getCredential(). HIGH-4: the
    // write lands in the CURRENT tenant's snapshot, matching the
    // tenant-scoped KV write above — never a process-global snapshot.
    snapshot[key] = stored;
  }
  await Promise.all(writes);
  // REL-02: tell every other lambda to re-hydrate.
  await bumpConfigRevision();
}

// ── S1: the secret store of the current tenant ─────────────────────
//
// Loaded once per process and tenant (the master key only changes with a
// redeploy / restart), refreshed before every write. `resolvedBoxes` lets
// the synchronous `getCredential()` decrypt a value on demand.

const boxPromises = new Map<string, Promise<SecretBox>>();
const resolvedBoxes = new Map<string, SecretBox>();

/** The secret store of the current tenant (cached). */
export function getContextSecretBox(kv: KVStore = getContextKVStore()): Promise<SecretBox> {
  const tenantKey = tenantSnapshotKey();
  const existing = boxPromises.get(tenantKey);
  if (existing) return existing;
  const p = loadSecretBox(kv, getCurrentTenantId()).then(
    (box) => {
      resolvedBoxes.set(tenantKey, box);
      return box;
    },
    (err: unknown) => {
      boxPromises.delete(tenantKey);
      throw err;
    }
  );
  boxPromises.set(tenantKey, p);
  return p;
}

async function refreshContextSecretBox(kv: KVStore): Promise<SecretBox> {
  boxPromises.delete(tenantSnapshotKey());
  return getContextSecretBox(kv);
}

/** Seal a value stored under the tenant-relative KV key `key` (refused when locked). */
export async function sealStoredValue(
  key: string,
  value: string,
  kv: KVStore = getContextKVStore()
): Promise<string> {
  const box = await refreshContextSecretBox(kv);
  return box.seal(key, value);
}

/** The plaintext of a value stored under `key`, or undefined when it cannot be opened. */
export async function openStoredValue(
  key: string,
  stored: string,
  kv: KVStore = getContextKVStore()
): Promise<string | undefined> {
  if (!isSealedValue(stored)) return stored;
  return (await getContextSecretBox(kv)).open(key, stored);
}

registerCredentialOpener((tenantId, envKey, value) => {
  if (!isSealedValue(value)) return value;
  const box = resolvedBoxes.get(tenantId ?? NULL_TENANT_KEY);
  return box?.open(`${CRED_PREFIX}${envKey}`, value);
});

/**
 * The plaintext of one saved credential of the current tenant, from the
 * hydrated snapshot (decrypted now, for this caller only).
 */
export function readSavedCredential(envKey: string): string | undefined {
  const stored = getSnapshotForCurrentTenant()[envKey];
  if (stored === undefined) return undefined;
  if (!isSealedValue(stored)) return stored;
  return resolvedBoxes.get(tenantSnapshotKey())?.open(`${CRED_PREFIX}${envKey}`, stored);
}

/** A credential is saved but cannot be decrypted here: its connector needs reconnecting. */
export function isSavedCredentialLocked(envKey: string): boolean {
  const stored = getSnapshotForCurrentTenant()[envKey];
  return stored !== undefined && isSealedValue(stored) && readSavedCredential(envKey) === undefined;
}

/** The multi-account index stays readable (no secret in it; the gate reads it synchronously). */
function isPlainCredKey(key: string): boolean {
  return /^cred:acct:[^:]+:__index__$/.test(key);
}

/**
 * S1 migration: encrypt in place the plaintext `cred:*` values of `kv`.
 * Idempotent (sealed values are skipped), compare-and-set per key (a value
 * changed meanwhile is left for the next pass), resumable (run again until
 * `remaining` is 0). Does nothing unless the store is "on".
 */
export async function encryptPlaintextCredentials(
  kv: KVStore = getContextKVStore(),
  box?: SecretBox
): Promise<{ encrypted: number; remaining: number }> {
  const b = box ?? (await getContextSecretBox(kv));
  if (b.state !== "on") return { encrypted: 0, remaining: 0 };
  const keys = (await kvScanAll(kv, `${CRED_PREFIX}*`)).filter((k) => !isPlainCredKey(k));
  let encrypted = 0;
  let remaining = 0;
  for (const key of keys) {
    const value = await kv.get(key);
    if (!value || isSealedValue(value)) continue;
    const sealed = b.seal(key, value);
    let ok = false;
    try {
      ok = await compareAndSet(kv, key, value, sealed);
    } catch (err) {
      console.warn(`[Doggybrain] Secret migration: ${key.split(":")[0]}:… failed: ${toMsg(err)}`);
    }
    if (ok) encrypted++;
    // Lost the race: done when another pass sealed it meanwhile.
    else if (!isSealedValue(await kv.get(key).catch(() => null))) remaining++;
  }
  if (encrypted > 0) {
    console.log(`[Doggybrain] Encrypted ${encrypted} saved credential(s) at rest (S1).`);
  }
  return { encrypted, remaining };
}

async function compareAndSet(
  kv: KVStore,
  key: string,
  expected: string,
  value: string
): Promise<boolean> {
  if (typeof kv.compareAndSet === "function") {
    try {
      return await kv.compareAndSet(key, expected, value);
    } catch (err) {
      if (!/not supported/.test(String(err))) throw err;
    }
  }
  // No atomic CAS on this backend: re-read right before the write.
  if ((await kv.get(key)) !== expected) return false;
  await kv.set(key, value);
  return true;
}

/** Tenants whose migration completed in this process. */
const migratedTenants = new Set<string>();

export interface SecretStoreStatus {
  state: SecretBoxState;
  /** `cred:*` values still in clear. */
  plaintext: number;
  /** Sealed values this instance can open. */
  sealed: number;
  /** Sealed values it cannot open (the connectors using them need reconnecting). */
  unreadable: string[];
}

/** Settings → Health: where the secret store of the current tenant stands. */
export async function getSecretStoreStatus(): Promise<SecretStoreStatus> {
  const kv = getContextKVStore();
  const box = await refreshContextSecretBox(kv);
  const status: SecretStoreStatus = { state: box.state, plaintext: 0, sealed: 0, unreadable: [] };
  const keys = (await kvScanAll(kv, `${CRED_PREFIX}*`)).filter((k) => !isPlainCredKey(k));
  const values = keys.length ? await readMany(kv, keys) : [];
  keys.forEach((k, i) => {
    const v = values[i];
    if (!v) return;
    if (!isSealedValue(v)) status.plaintext++;
    else if (box.open(k, v) === undefined) status.unreadable.push(k.slice(CRED_PREFIX.length));
    else status.sealed++;
  });
  return status;
}

/**
 * The master key is lost: start over with the one set now. Removes the
 * sealed values nobody can open any more and the old data key, creates a
 * new one and encrypts the plaintext values. Only from "wrong-key" — the
 * owner confirms in Settings → Health; the connectors then need
 * reconnecting.
 */
export async function resetSecretStore(): Promise<{ removed: string[] }> {
  const kv = getContextKVStore();
  const box = await refreshContextSecretBox(kv);
  if (box.state !== "wrong-key") {
    throw new Error("Only a store locked by a different master key can be reset.");
  }
  const keys = (await kvScanAll(kv, `${CRED_PREFIX}*`)).filter((k) => !isPlainCredKey(k));
  const values = keys.length ? await readMany(kv, keys) : [];
  const removed: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    if (isSealedValue(values[i])) {
      await kv.delete(k);
      removed.push(k.slice(CRED_PREFIX.length));
    }
  }
  await resetDataKey(kv);
  const fresh = await refreshContextSecretBox(kv);
  await encryptPlaintextCredentials(kv, fresh);
  resetCredentialHydration();
  return { removed };
}

function readMany(kv: KVStore, keys: string[]): Promise<(string | null)[]> {
  return kv.mget ? kv.mget(keys) : Promise.all(keys.map((k) => kv.get(k)));
}

// ── Hydration ──────────────────────────────────────────────────────

// Memoized promise instead of a boolean flag. The pre-fix `let hydrated`
// pattern set the flag *before* awaiting the KV fetch — so a transient
// failure (timeout, network blip) left the lambda permanently in a
// "claims hydrated, snapshot empty" state. Every subsequent request on
// that lambda then read missing-env for connectors whose credentials
// were actually in KV. Memoizing the promise (and clearing it on
// failure) lets concurrent callers share one in-flight fetch while
// allowing the next caller to retry after a failure.
//
// HIGH-4: keyed per-tenant so tenant A's in-flight hydrate doesn't get
// reused by tenant B (which would serve A's credentials).
const hydrationPromises = new Map<string, Promise<void>>();

/**
 * Load all `cred:*` keys from KV into the in-process snapshot.
 * Runs once per process on success (idempotent). Skips keys already in
 * `process.env` from boot — boot env vars (Vercel dashboard, .env)
 * take precedence.
 *
 * SEC-02: does NOT mutate process.env. Tool handlers read through
 * `getCredential(envKey)` which consults (a) the request-scoped
 * credentials map, (b) the boot env snapshot, (c) the hydrated
 * snapshot — in that priority order.
 *
 * Called lazily from the transport entry path and from
 * `resolveRegistryAsync()` (dashboard render). On a failed KV fetch the
 * cached promise is dropped so the next caller retries instead of
 * inheriting a poisoned cache.
 */
export async function hydrateCredentialsFromKV(): Promise<void> {
  const tenantKey = tenantSnapshotKey();
  const existing = hydrationPromises.get(tenantKey);
  if (existing) return existing;

  const snapshot = getSnapshotForCurrentTenant();
  const promise = (async () => {
    const kv = getContextKVStore();
    // Hydrate from a durable KV only: Upstash, or the filesystem KV of a
    // local / Docker instance (`data/kv.json`, the compose volume — D-02:
    // dashboard saves land there instead of `.env`). The /tmp filesystem KV
    // of Vercel without Upstash does not survive cold starts.
    if (!isDurableCredentialKv(kv.kind)) return;

    // S1: the data key first, so getCredential() can open sealed values.
    const box = await getContextSecretBox(kv);

    const keys = await kvScanAll(kv, `${CRED_PREFIX}*`);
    if (keys.length === 0) return;

    const values = await readMany(kv, keys);

    let plaintext = 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!k) continue;
      const envKey = k.slice(CRED_PREFIX.length);
      // The master key is read from the host's environment only.
      if (envKey === MASTER_KEY_ENV) continue;
      const value = values[i];
      if (!isHydratableCredentialName(envKey)) continue;
      // Don't overwrite existing env vars — boot env takes precedence.
      // S1: kept as stored (sealed); decrypted by getCredential() on use.
      if (value && !getConfig(envKey)) {
        snapshot[envKey] = value;
      }
      if (value && !isSealedValue(value) && !isPlainCredKey(k)) plaintext++;
    }
    // S1 migration: a master key is set and values are still in clear —
    // encrypt them in place after the response (idempotent, resumable).
    if (box.state === "on" && plaintext > 0 && !migratedTenants.has(tenantKey)) {
      migratedTenants.add(tenantKey);
      runAfterResponse(async () => {
        try {
          // Re-read the data key first: a warm process must not seal with a
          // key another replica has since reset.
          const r = await encryptPlaintextCredentials(kv, await refreshContextSecretBox(kv));
          if (r.remaining > 0) migratedTenants.delete(tenantKey);
          if (r.encrypted > 0) invalidateTenantSnapshot(tenantKey);
        } catch (err) {
          migratedTenants.delete(tenantKey); // retried at a later request
          throw err;
        }
      }, "Secret migration");
    }
    if (keys.length > 0) {
      console.log(
        `[Doggybrain] Hydrated ${keys.length} credential(s) from KV (SEC-02 snapshot, tenant=${tenantKey})`
      );
    }
  })().catch((err: unknown) => {
    console.warn("[Doggybrain] Failed to hydrate credentials from KV:", toMsg(err));
    // Drop the cached promise so the next call retries. Without this,
    // a transient KV blip would lock the lambda into "snapshot empty"
    // forever, surfacing as "missing env" for every connector whose
    // credentials only live in KV.
    hydrationPromises.delete(tenantKey);
  });
  hydrationPromises.set(tenantKey, promise);
  return promise;
}

/**
 * 2026-12 review: whether a `cred:<name>` value may enter the snapshot.
 * Security and storage settings (credential-names.ts) come from the host's
 * environment only — a value of the store never turns a check off.
 */
function isHydratableCredentialName(name: string): boolean {
  if (!isProtectedConfigName(name)) return true;
  console.warn(`[Doggybrain] Ignored cred:${name} in the store: set it in the environment.`);
  return false;
}

/**
 * Reset all per-tenant hydration state. Test-only.
 */
export function resetHydrationFlag(): void {
  hydrationPromises.clear();
  hydratedSnapshots.clear();
  hydratedRevisions.clear();
  boxPromises.clear();
  resolvedBoxes.clear();
  migratedTenants.clear();
}

/** Rebuild a tenant's snapshot at its next request (values now sealed). */
function invalidateTenantSnapshot(tenantKey: string): void {
  hydrationPromises.delete(tenantKey);
  hydratedSnapshots.set(tenantKey, {});
}

/**
 * Clear the current tenant's hydration promise so hydration re-runs on
 * the next resolveRegistry. Called after credentials are saved to KV to
 * ensure they're visible. HIGH-4: scoped to the calling tenant — a
 * dashboard save under tenant A must not force tenant B to re-hydrate.
 */
export function resetCredentialHydration(): void {
  hydrationPromises.delete(tenantSnapshotKey());
  // REL-02: credentials changed (save / delete / account edit) — make the
  // other warm lambdas drop their snapshot on their next request. Scheduled
  // with after() so the KV write survives the response.
  runAfterResponse(() => bumpConfigRevision(), "Config revision bump");
}

// REL-02: last config revision each tenant's snapshot was built from.
const hydratedRevisions = new Map<string, string>();

/**
 * Drop the current tenant's hydrated snapshot when the shared config
 * revision moved since it was built — including credentials that were
 * DELETED elsewhere (the snapshot used to only ever grow). A fresh object
 * replaces the old one so in-flight requests keep their consistent view.
 */
export function invalidateCredentialsIfRevisionChanged(rev: string): void {
  const key = tenantSnapshotKey();
  const prev = hydratedRevisions.get(key);
  hydratedRevisions.set(key, rev);
  if (prev === undefined || prev === rev) return;
  hydrationPromises.delete(key);
  hydratedSnapshots.set(key, {});
  // The config changed elsewhere (another replica may have reset the secret
  // store or created its data key): reload the box on next use.
  boxPromises.delete(key);
}

/**
 * Read all credential keys from KV, decrypted (server-side use only: diffs
 * of the storage import / migration). Values this instance cannot open are
 * left out. Never sent to a browser (S1: secrets are write-only).
 */
export async function readAllCredentialsFromKV(
  opts: { includeAccounts?: boolean } = {}
): Promise<Record<string, string>> {
  const kv = getContextKVStore();
  // On Vercel without Upstash the KV is an ephemeral /tmp filesystem —
  // reading from it is useless (data doesn't survive cold starts).
  if (getConfig("VERCEL") === "1" && kv.kind !== "upstash") return {};

  const keys = await kvScanAll(kv, `${CRED_PREFIX}*`);
  if (keys.length === 0) return {};

  const values = await readMany(kv, keys);
  const box = await getContextSecretBox(kv);

  const result: Record<string, string> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!k) continue;
    const envKey = k.slice(CRED_PREFIX.length);
    // Multi-account token sets (`cred:acct:<connector>:<slug>`) are JSON
    // bundles of tokens whose names don't look secret: callers that show
    // or export values leave them out (they have their own, token-free view).
    if (opts.includeAccounts === false && envKey.startsWith("acct:")) continue;
    const value = values[i];
    const plain = value ? box.open(k, value) : undefined;
    if (plain) result[envKey] = plain;
  }
  return result;
}
