/**
 * credential-save.ts — the one write path for settings an owner saves from
 * the dashboard (connector credentials, tokens of the Memory screens, the
 * update PAT, Browserbase context ids, `.env` imports).
 *
 * D-02 (audit v0.1.32) — one source of configuration:
 *
 *   - The environment (host env vars, `.env`) is read at BOOT only. Nothing
 *     writes `process.env` or the `.env` file at runtime: the v0.1.32 bug
 *     (a fixed-name `.env.tmp` raced by two saves, values mutated in
 *     `process.env` and shadowing the KV) belongs to that class.
 *   - Runtime settings live in the KV, under `cred:<KEY>`: Upstash when
 *     configured, else the filesystem KV (`data/kv.json`, the Docker
 *     volume). `hydrateCredentialsFromKV()` loads them at the next request.
 *   - The one exception is the owner's explicit save on Vercel WITHOUT a KV:
 *     the value goes to the project's env vars through the Vercel API (it
 *     applies at the next deploy). That is a remote write the owner asked
 *     for, never a local file.
 *   - Boot-only keys (the instance's own keys, the KV location) are refused
 *     on the KV path: they decide how the instance starts and cannot live in
 *     the store they configure. The main key in particular stays in the
 *     bootstrap / KV and is never appended to `MCP_AUTH_TOKEN`.
 *
 * When a saved key is ALSO set in the environment, the environment wins at
 * the next start (boot env precedence, see hydrateCredentialsFromKV): the
 * result lists those keys so the dashboard can say so.
 */
import {
  isVercelApiConfigured,
  resetCredentialHydration,
  saveCredentialsToKV,
} from "./credential-store";
import { getEnvStore } from "./env-store";
import { clearStorageModeCache, detectStorageMode, type StorageModeReport } from "./storage-mode";
import { getConfig } from "./config-facade";
import { getCredential, requestContext } from "./request-context";
import { isProtectedConfigName } from "./credential-names";
import { MASTER_KEY_ENV, SecretBoxLockedError } from "./secret-box";

/** Keys that never go through a runtime save. */
const NEVER_SAVED_AT_RUNTIME = new Set([
  "MCP_AUTH_TOKEN",
  "ADMIN_AUTH_TOKEN",
  // S1: the key that encrypts the saved secrets cannot live next to them.
  MASTER_KEY_ENV,
]);

/** Keys read at boot to pick the KV: allowed only as remote (Vercel) env vars. */
const BOOT_ONLY_KEYS = new Set([
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "KEBAB_KV_PATH",
]);

/**
 * Whether a key may be saved from the dashboard into the KV. False for the
 * instance's own keys, the keys that locate the KV, and the security
 * settings that hydration ignores (credential-names.ts).
 */
export function isRuntimeSavableKey(key: string): boolean {
  return (
    !NEVER_SAVED_AT_RUNTIME.has(key) && !BOOT_ONLY_KEYS.has(key) && !isProtectedConfigName(key)
  );
}

export type OwnerCredentialBackend = "upstash" | "filesystem" | "vercel-api";

export type SaveOwnerCredentialsResult =
  | {
      ok: true;
      backend: OwnerCredentialBackend;
      mode: StorageModeReport["mode"];
      ephemeral: boolean;
      written: number;
      note: string;
      /** Saved keys that the environment also sets — the environment wins at boot. */
      shadowedByEnv: string[];
    }
  | {
      ok: false;
      status: 400 | 409 | 422 | 503;
      error: "storage_unavailable" | "static" | "boot_only" | "secrets_locked";
      mode: StorageModeReport["mode"];
      message: string;
    };

function envShadowed(keys: string[]): string[] {
  // getCredential() with an empty request context reads the frozen boot
  // environment (host env vars and `.env`, as loaded at start).
  return requestContext.run({ tenantId: null, credentials: {} }, () =>
    keys.filter((k) => Boolean(getCredential(k)))
  );
}

/**
 * Persist owner-chosen settings. Never writes `.env` nor `process.env`.
 * Pass the storage report when the caller already detected it (so both
 * agree on the mode).
 */
export async function saveOwnerCredentials(
  vars: Record<string, string>,
  report?: StorageModeReport
): Promise<SaveOwnerCredentialsResult> {
  const storage = report ?? (await detectStorageMode());
  const keys = Object.keys(vars);
  const mode = storage.mode;

  const refused = keys.filter((k) => NEVER_SAVED_AT_RUNTIME.has(k));
  if (refused.length > 0) {
    return {
      ok: false,
      status: 400,
      error: "boot_only",
      mode,
      message: `${refused.join(", ")} cannot be saved from the dashboard. The main key is managed in Settings → Devices; to pin a key, set it in your host's environment and restart.`,
    };
  }

  if (mode === "kv-degraded") {
    return {
      ok: false,
      status: 503,
      error: "storage_unavailable",
      mode,
      message: `Storage is temporarily unavailable${storage.error ? ` (${storage.error})` : ""}. Saves are blocked to prevent data loss. Try again in a minute.`,
    };
  }

  const onVercel = getConfig("VERCEL") === "1";
  const kvPath = mode === "kv" || (mode === "file" && !onVercel);

  if (kvPath) {
    const bootOnly = keys.filter((k) => BOOT_ONLY_KEYS.has(k));
    if (bootOnly.length > 0) {
      return {
        ok: false,
        status: 422,
        error: "boot_only",
        mode,
        message: `${bootOnly.join(", ")} decide${bootOnly.length === 1 ? "s" : ""} where the instance stores its data, so ${bootOnly.length === 1 ? "it is" : "they are"} read at startup only. Set ${bootOnly.length === 1 ? "it" : "them"} in your environment (.env or your host's settings) and restart.`,
      };
    }
    // 2026-12 review: security settings are read from the environment only
    // (hydrateCredentialsFromKV ignores them), so a KV save would be a no-op
    // that looks like it worked.
    const protectedKeys = keys.filter((k) => isProtectedConfigName(k));
    if (protectedKeys.length > 0) {
      return {
        ok: false,
        status: 422,
        error: "boot_only",
        mode,
        message: `${protectedKeys.join(", ")} ${protectedKeys.length === 1 ? "is a security setting" : "are security settings"}: set ${protectedKeys.length === 1 ? "it" : "them"} in your environment (.env or your host's settings) and restart.`,
      };
    }
    try {
      await saveCredentialsToKV(vars);
    } catch (err) {
      // S1: the secret store is locked (master key missing or changed):
      // refuse rather than write a secret in clear.
      if (err instanceof SecretBoxLockedError) {
        return { ok: false, status: 409, error: "secrets_locked", mode, message: err.message };
      }
      throw err;
    }
    resetCredentialHydration();
    clearStorageModeCache();
    const shadowedByEnv = envShadowed(keys);
    const where =
      mode === "kv" ? "Saved to Upstash KV." : "Saved to the instance's storage (data/).";
    return {
      ok: true,
      backend: mode === "kv" ? "upstash" : "filesystem",
      mode,
      ephemeral: storage.ephemeral,
      written: keys.length,
      shadowedByEnv,
      note:
        shadowedByEnv.length > 0
          ? `${where} ${shadowedByEnv.join(", ")} ${shadowedByEnv.length === 1 ? "is" : "are"} also set in the environment, which wins at the next start: remove ${shadowedByEnv.length === 1 ? "it" : "them"} there to keep the saved value.`
          : where,
    };
  }

  // Vercel without a KV (ephemeral /tmp or read-only): the owner's explicit
  // save goes to the project's env vars through the Vercel API, if allowed.
  const store = isVercelApiConfigured() ? getEnvStore() : null;
  if (!store || store.kind !== "vercel") {
    return {
      ok: false,
      status: 422,
      error: "static",
      mode: "static",
      message:
        "This instance cannot save settings. Add them as environment variables in your host and redeploy, or set up Upstash Redis for live saves.",
    };
  }
  const result = await store.write(vars);
  clearStorageModeCache();
  return {
    ok: true,
    backend: "vercel-api",
    mode,
    ephemeral: false,
    written: result.written,
    shadowedByEnv: [],
    note: result.note ?? "Saved to Vercel.",
  };
}
