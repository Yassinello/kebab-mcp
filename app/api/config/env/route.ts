import { NextResponse } from "next/server";
import { getEnvStore, maskValue } from "@/core/env-store";
import { saveInstanceConfig, SETTINGS_ENV_KEYS } from "@/core/config";
import { getSecretStoreStatus, readAllCredentialsFromKV } from "@/core/credential-store";
import { saveOwnerCredentials, type OwnerCredentialBackend } from "@/core/credential-save";
import { detectStorageMode, clearStorageModeCache } from "@/core/storage-mode";
import { withAdminAuth } from "@/core/with-admin-auth";
import { errorResponse } from "@/core/error-response";
import type { PipelineContext } from "@/core/pipeline";
import { getCurrentTenantId } from "@/core/request-context";
import { toMsg } from "@/core/error-utils";

/**
 * v0.6 (A1): these four env-var-style keys are now backed by KVStore,
 * not EnvStore. When the dashboard sends them, we route them to KV and
 * skip the hot env-write API (which triggers a Vercel redeploy). Other
 * keys continue to go through EnvStore as before.
 */
const KV_BACKED_KEYS = new Set<string>(SETTINGS_ENV_KEYS);

function splitVars(vars: Record<string, string>): {
  kvVars: Record<string, string>;
  envVars: Record<string, string>;
} {
  const kvVars: Record<string, string> = {};
  const envVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) {
    if (KV_BACKED_KEYS.has(k)) kvVars[k] = v;
    else envVars[k] = v;
  }
  return { kvVars, envVars };
}

async function persistKvSettings(
  kvVars: Record<string, string>,
  tenantId?: string | null
): Promise<void> {
  if (Object.keys(kvVars).length === 0) return;
  // Phase 48 / FACADE-04: per-tenant settings write-path.
  // When the admin is tenant-scoped (x-mymcp-tenant header present),
  // writes land in the tenant-scoped KV namespace. Root-scope writes
  // go to global (backwards compat).
  // Phase 49 / exactOptionalPropertyTypes: spread conditionally so we
  // don't pass `undefined` values as explicit fields — `Partial<T>` under
  // the strict flag treats "explicit undefined" as type-level presence,
  // which mismatches the fully-optional shape the saver expects.
  const partial: {
    displayName?: string;
    timezone?: string;
    locale?: string;
    contextPath?: string;
  } = {};
  if (kvVars.MYMCP_DISPLAY_NAME !== undefined) partial.displayName = kvVars.MYMCP_DISPLAY_NAME;
  if (kvVars.MYMCP_TIMEZONE !== undefined) partial.timezone = kvVars.MYMCP_TIMEZONE;
  if (kvVars.MYMCP_LOCALE !== undefined) partial.locale = kvVars.MYMCP_LOCALE;
  if (kvVars.MYMCP_CONTEXT_PATH !== undefined) partial.contextPath = kvVars.MYMCP_CONTEXT_PATH;
  await saveInstanceConfig(partial, tenantId);
}

/**
 * GET /api/config/env
 * Returns current env vars. S1 (secrets write-only): sensitive values are
 * always replaced by a placeholder ("connected") — there is no way to read
 * a saved secret back (the old `?reveal=1` is gone). `locked` lists the
 * saved values this instance can no longer decrypt ("reconnect needed").
 */
async function getHandler(_ctx: PipelineContext) {
  try {
    const store = getEnvStore();
    const vars = await store.read();
    // Overlay KV-backed credentials. On Vercel/Upstash deployments the
    // dashboard saves credentials through saveCredentialsToKV() (writes
    // land under `cred:*` keys), NOT to the .env filesystem. Reading
    // store.read() alone returned empty values for those keys, so the
    // Connectors tab rendered placeholders instead of masked dots even
    // though the connector was Active server-side. Mirror the precedence
    // used by env-export: KV creds win over env when both are set.
    const kvCreds = await readAllCredentialsFromKV({ includeAccounts: false }).catch(() => ({}));
    const merged: Record<string, string> = { ...vars, ...kvCreds };
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(merged)) {
      out[k] = maskValue(k, v);
    }
    const locked = await getSecretStoreStatus()
      .then((s) => s.unreadable.filter((k) => !k.startsWith("acct:")))
      .catch(() => [] as string[]);
    // Overlay KV-backed settings so the dashboard always sees the
    // authoritative value regardless of whether env was the last writer.
    const { getInstanceConfigAsync } = await import("@/core/config");
    const cfg = await getInstanceConfigAsync(getCurrentTenantId());
    out.MYMCP_DISPLAY_NAME = cfg.displayName;
    out.MYMCP_TIMEZONE = cfg.timezone;
    out.MYMCP_LOCALE = cfg.locale;
    out.MYMCP_CONTEXT_PATH = cfg.contextPath;
    return NextResponse.json({ ok: true, kind: store.kind, vars: out, locked });
  } catch (err) {
    // P1 fold-in: never leak err.message to the client — server log
    // has the full sanitized detail + errorId for correlation.
    return errorResponse(err, { status: 500, route: "config/env" });
  }
}

/**
 * PUT /api/config/env
 * Body: { vars: Record<string, string> } — batch write.
 * Or: { key, value } — single write.
 */
async function putHandler(ctx: PipelineContext) {
  const request = ctx.request;

  let body: { vars?: Record<string, string>; key?: string; value?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  let vars: Record<string, string>;
  if (body.vars && typeof body.vars === "object") {
    vars = body.vars;
  } else if (body.key && typeof body.value === "string") {
    vars = { [body.key]: body.value };
  } else {
    return NextResponse.json(
      { ok: false, error: "Provide either { vars: {...} } or { key, value }" },
      { status: 400 }
    );
  }

  // Validate keys
  for (const k of Object.keys(vars)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) {
      return NextResponse.json({ ok: false, error: `Invalid env var key: ${k}` }, { status: 400 });
    }
  }

  try {
    const { kvVars, envVars } = splitVars(vars);
    // IMPORTANT: detect storage mode BEFORE any write. Settings persistence
    // also goes through KV, so we have to check kv-degraded first and refuse
    // ALL writes — otherwise settings would land in a half-broken backend
    // while creds get rejected, leaving the user confused.
    const storageReport = await detectStorageMode();
    if (storageReport.mode === "kv-degraded") {
      return NextResponse.json(
        {
          ok: false,
          mode: storageReport.mode,
          error: `Storage temporarily unavailable: ${storageReport.error ?? "KV unreachable"}. Saves are blocked to prevent data loss. Retry once KV recovers.`,
        },
        { status: 503 }
      );
    }
    await persistKvSettings(kvVars, getCurrentTenantId());

    const kvWritten = Object.keys(kvVars).length;
    let result: { written: number; note?: string } = { written: 0 };
    // Surface a single backend identifier in the response so the connectors
    // tab can show the right "Saved to X" toast. Mirrors the old
    // detectStorageBackend() return values for backward compat.
    let backend: OwnerCredentialBackend | "none" = "none";

    let shadowedByEnv: string[] = [];

    if (Object.keys(envVars).length > 0) {
      // D-02: one write path (src/core/credential-save.ts) — the KV
      // (Upstash, or the filesystem KV of a local / Docker instance), or the
      // Vercel API on Vercel without a KV. Never `.env` nor `process.env`.
      const saved = await saveOwnerCredentials(envVars, storageReport);
      if (!saved.ok) {
        return NextResponse.json(
          { ok: false, mode: saved.mode, error: saved.message },
          { status: saved.status }
        );
      }
      backend = saved.backend;
      shadowedByEnv = saved.shadowedByEnv;
      result = { written: saved.written, note: saved.note };
    }

    // Invalidate the registry cache so the next resolveRegistry() call
    // re-scans process.env and sees any newly-satisfied connectors or
    // force-disable toggles.
    const { emit } = await import("@/core/events");
    emit("env.changed");
    // Bust the storage-mode cache as well — if the user just saved
    // UPSTASH_REDIS_REST_URL/TOKEN via the dashboard, the next status fetch
    // (badge, storage tab) should reflect the new mode immediately rather
    // than waiting for the 60s TTL.
    clearStorageModeCache();
    // Invalidate the update-check KV cache when the user saves a PAT —
    // otherwise the stale "no-token" payload from up to 48h ago is served
    // until the next cron run. Single-line escape hatch into Phase 63
    // territory; safe to fire even when neither key is in vars (no-op).
    if ("KEBAB_UPDATE_PAT" in vars || "GITHUB_TOKEN" in vars) {
      try {
        const { getKVStore } = await import("@/core/kv-store");
        const { UPDATE_CHECK_KV_KEY } = await import("@/core/update-check");
        await getKVStore().delete(UPDATE_CHECK_KV_KEY);
      } catch {
        /* non-fatal */
      }
    }
    return NextResponse.json({
      ok: true,
      storageBackend: backend,
      mode: storageReport.mode,
      // Surface `ephemeral` so the client can flip the success toast from
      // "Saved" (green) to "Saved temporarily" (amber) when the save just
      // landed on /tmp that Vercel will recycle. Without this, the toast
      // visually contradicts the ephemeral warning banner shown above.
      ephemeral: storageReport.ephemeral,
      ...result,
      written: result.written + kvWritten,
      kvWritten,
      shadowedByEnv,
    });
  } catch (err) {
    const msg = toMsg(err);
    // Vercel filesystem races with our detection cache (e.g. cached as 'file'
    // but the FS just lost write permission). Surface a clean static-mode
    // error so the frontend renders the right helper.
    const isReadOnly = msg.includes("EROFS") || msg.includes("read-only");
    if (isReadOnly) {
      return NextResponse.json(
        {
          ok: false,
          mode: "static",
          error:
            "Filesystem became read-only mid-save. Set up Upstash Redis for live saves, or set credentials via env vars.",
        },
        { status: 422 }
      );
    }
    return errorResponse(err, { status: 500, route: "config/env" });
  }
}

export const GET = withAdminAuth(getHandler);
export const PUT = withAdminAuth(putHandler);
