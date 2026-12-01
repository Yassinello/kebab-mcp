/**
 * MSR-03 / MSR-07 / MST-02: saving credentials from the Memory screens
 * (search by meaning, the GitHub token of Memory → Storage) and from a
 * `.dbrain` import.
 *
 * 2026-12 review: a thin adapter over `saveOwnerCredentials()`
 * (src/core/credential-save.ts), the one write path for owner settings —
 * the KV credential store (`cred:*`, Upstash or the filesystem KV of a
 * local / Docker instance), or the Vercel API on Vercel without a KV. It
 * inherits its refusals (the instance's own keys, the KV location, the
 * security settings) and never writes `.env` nor `process.env`.
 */
import { saveOwnerCredentials } from "@/core/credential-save";

export type SaveCredentialsResult =
  | { ok: true; storage: "kv" | "file" | "vercel-api" }
  | { ok: false; error: string; message: string; status: number };

export async function saveDashboardCredentials(
  vars: Record<string, string>
): Promise<SaveCredentialsResult> {
  const saved = await saveOwnerCredentials(vars);
  if (!saved.ok) {
    return { ok: false, error: saved.error, message: saved.message, status: saved.status };
  }
  return {
    ok: true,
    storage:
      saved.backend === "vercel-api"
        ? "vercel-api"
        : saved.backend === "filesystem"
          ? "file"
          : "kv",
  };
}
