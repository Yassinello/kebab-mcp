import { NextResponse } from "next/server";
import { getEnvStore, isSensitiveEnvKey } from "@/core/env-store";
import { readAllCredentialsFromKV } from "@/core/credential-store";
import { getInstanceConfigAsync, SETTINGS_ENV_KEYS } from "@/core/config";
import { withAdminAuth } from "@/core/with-admin-auth";
import { toMsg } from "@/core/error-utils";

/**
 * GET /api/config/env-export
 * Returns the instance's settings as a `.env` file. Auth-gated. KV values
 * take precedence over env vars.
 *
 * S1 (secrets write-only): secret values are NOT exported — each saved
 * secret appears as a commented, empty line so the file documents what to
 * set again. A full backup with the secrets is the `.dbrain` export with
 * "Include secrets" (encrypted with a passphrase).
 */
async function getHandler() {
  try {
    // Read from EnvStore (filesystem or Vercel API)
    let envVars: Record<string, string> = {};
    try {
      const store = getEnvStore();
      envVars = await store.read();
    } catch {
      // EnvStore may fail on Vercel without VERCEL_TOKEN — that's ok
    }

    // Read KV-backed credentials (takes precedence)
    const kvCreds = await readAllCredentialsFromKV({ includeAccounts: false });

    // Read KV-backed settings
    const config = await getInstanceConfigAsync();
    const settingsVars: Record<string, string> = {
      MYMCP_DISPLAY_NAME: config.displayName,
      MYMCP_TIMEZONE: config.timezone,
      MYMCP_LOCALE: config.locale,
      MYMCP_CONTEXT_PATH: config.contextPath,
    };

    // Merge: env < KV creds < settings (KV takes precedence)
    const merged = { ...envVars, ...kvCreds, ...settingsVars };

    // Filter out meta env vars that aren't useful in a .env export
    const skipKeys = new Set([
      "VERCEL",
      "VERCEL_ENV",
      "VERCEL_URL",
      "VERCEL_REGION",
      "VERCEL_GIT_COMMIT_SHA",
      "VERCEL_GIT_COMMIT_REF",
      "VERCEL_GIT_PROVIDER",
      "VERCEL_GIT_REPO_SLUG",
      "VERCEL_GIT_REPO_OWNER",
      "VERCEL_GIT_COMMIT_MESSAGE",
      "VERCEL_GIT_COMMIT_AUTHOR_LOGIN",
      "VERCEL_GIT_COMMIT_AUTHOR_NAME",
      "VERCEL_GIT_PULL_REQUEST_ID",
      "NODE_ENV",
      "NEXT_RUNTIME",
      "__NEXT_PRIVATE_STANDALONE_CONFIG",
    ]);

    const lines: string[] = [
      "# Doggybrain — exported settings (secret values are not exported)",
      `# Exported: ${new Date().toISOString()}`,
      "",
    ];

    // Group: settings first, then credentials
    const settingsKeys = new Set<string>(SETTINGS_ENV_KEYS);
    const sortedKeys = Object.keys(merged).sort((a, b) => {
      const aSettings = settingsKeys.has(a) ? 0 : 1;
      const bSettings = settingsKeys.has(b) ? 0 : 1;
      if (aSettings !== bSettings) return aSettings - bSettings;
      return a.localeCompare(b);
    });

    let section = "";
    const secretKeys: string[] = [];
    for (const key of sortedKeys) {
      if (skipKeys.has(key)) continue;
      const value = merged[key];
      if (!value) continue;
      if (isSensitiveEnvKey(key) || key === "DOGGYBRAIN_MASTER_KEY") {
        secretKeys.push(key);
        continue;
      }

      const newSection = settingsKeys.has(key) ? "settings" : "credentials";
      if (newSection !== section) {
        if (section) lines.push("");
        lines.push(`# ${newSection === "settings" ? "Settings" : "Credentials"}`);
        section = newSection;
      }
      lines.push(`${key}=${value}`);
    }

    if (secretKeys.length > 0) {
      if (section) lines.push("");
      lines.push(
        "# Secrets (set, not exported: saved secrets are write-only.",
        '# Enter them again, or use Settings → Export brain with "Include secrets".)'
      );
      for (const key of secretKeys) lines.push(`# ${key}=`);
    }

    lines.push("");
    const text = lines.join("\n");

    return new NextResponse(text, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": 'attachment; filename="doggybrain-settings.env"',
      },
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: toMsg(err) }, { status: 500 });
  }
}

export const GET = withAdminAuth(getHandler);
