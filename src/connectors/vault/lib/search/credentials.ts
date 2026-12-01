/**
 * MSR-03 / MSR-07 / MST-02: saving credentials from the Memory screens
 * (search by meaning, the GitHub token of Memory → Storage), the same way the Connectors page saves a
 * connector's (`/api/config/env`): into the KV credential store when the
 * instance has Upstash Redis (`cred:*`, never shown again; exported only in a `.dbrain` file with "Include secrets", encrypted),
 * into the `.env` file on a local or Docker instance, through the Vercel
 * API as a last resort.
 */
import {
  isVercelApiConfigured,
  resetCredentialHydration,
  saveCredentialsToKV,
} from "@/core/credential-store";
import { getEnvStore } from "@/core/env-store";
import { clearStorageModeCache, detectStorageMode } from "@/core/storage-mode";

export type SaveCredentialsResult =
  | { ok: true; storage: "kv" | "file" | "vercel-api" }
  | { ok: false; error: string; message: string; status: number };

export async function saveDashboardCredentials(
  vars: Record<string, string>
): Promise<SaveCredentialsResult> {
  const report = await detectStorageMode();
  if (report.mode === "kv-degraded") {
    return {
      ok: false,
      error: "storage_unavailable",
      message: "Storage is temporarily unavailable. Try again in a minute.",
      status: 503,
    };
  }
  if (report.mode === "kv") {
    await saveCredentialsToKV(vars);
    resetCredentialHydration();
    return { ok: true, storage: "kv" };
  }
  if (report.mode === "static") {
    if (!isVercelApiConfigured()) {
      return {
        ok: false,
        error: "static",
        message:
          "This instance cannot save settings. Add them as environment variables in your host and redeploy.",
        status: 422,
      };
    }
    await getEnvStore().write(vars);
    return { ok: true, storage: "vercel-api" };
  }
  const store = getEnvStore();
  await store.write(vars);
  clearStorageModeCache();
  return { ok: true, storage: store.kind === "vercel" ? "vercel-api" : "file" };
}
