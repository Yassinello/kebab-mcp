/**
 * EnvStore — abstraction over .env persistence.
 *
 * Two implementations:
 * - FilesystemEnvStore: READS `./.env` (local dev and Docker). Writes go to
 *   the KV credential store, not to the file (D-02, see `write()`).
 * - VercelEnvStore: uses Vercel REST API (VERCEL_TOKEN + VERCEL_PROJECT_ID).
 *   Only for the owner's explicit save on Vercel without a KV; the change
 *   applies at the next deploy.
 *
 * D-02 rule (audit v0.1.32): configuration has one runtime source, the KV.
 * The environment is read at boot; nothing writes `process.env` at runtime
 * (one transitional exception, LEGACY_ENV_FILE_KEYS).
 *
 * Selection: `process.env.VERCEL === "1"` → Vercel. Otherwise → Filesystem.
 */

import { promises as fs } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { toMsg } from "./error-utils";
import { CRED_PREFIX, resetCredentialHydration, saveCredentialsToKV } from "./credential-store";
import { getContextKVStore } from "./request-context";

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export interface EnvStore {
  kind: "filesystem" | "vercel";
  /** Read current env as a plain object. Filesystem reads `.env`, Vercel calls the API. */
  read(): Promise<Record<string, string>>;
  /** Merge and persist the given vars. Returns the count of vars written. */
  write(vars: Record<string, string>): Promise<{ written: number; note?: string }>;
  /**
   * Delete a single key from the store. NIT-09: previously routes that
   * wanted to "unset" a var wrote `""` instead. That left a dangling row
   * on Vercel and a bogus `KEY=` line in `.env`. The delete path removes
   * the entry entirely. No-ops if the key is not present.
   */
  delete(key: string): Promise<{ deleted: boolean; note?: string }>;
}

// ── Filesystem impl ──────────────────────────────────────────────────

const ENV_LINE = /^([A-Z_][A-Z0-9_]*)=(.*)$/;

export function parseEnvFile(content: string): {
  vars: Record<string, string>;
  rawLines: string[];
} {
  const vars: Record<string, string> = {};
  const rawLines = content.split(/\r?\n/);
  for (const line of rawLines) {
    const m = line.match(ENV_LINE);
    if (m) {
      const key = m[1];
      let value = m[2];
      if (key === undefined || value === undefined) continue;
      // Strip surrounding quotes if present
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      vars[key] = value;
    }
  }
  return { vars, rawLines };
}

export function serializeEnv(existingLines: string[], updates: Record<string, string>): string {
  // SEC-15 (2026-11 audit): a value containing a newline would inject extra
  // KEY=value lines into the .env file, bypassing key-name validation.
  for (const [k, v] of Object.entries(updates)) {
    if (/[\r\n\0]/.test(v ?? "")) {
      throw new Error(`Invalid value for ${k}: control characters are not allowed`);
    }
  }
  const pending = new Set(Object.keys(updates));
  const out: string[] = [];

  for (const line of existingLines) {
    const m = line.match(ENV_LINE);
    const key = m?.[1];
    if (m && key !== undefined && pending.has(key)) {
      const v = updates[key] ?? "";
      out.push(`${key}=${v}`);
      pending.delete(key);
    } else {
      out.push(line);
    }
  }

  // Append new vars at end
  if (pending.size > 0) {
    const lastLine = out[out.length - 1];
    if (out.length > 0 && lastLine !== undefined && lastLine.trim() !== "") out.push("");
    for (const k of pending) {
      out.push(`${k}=${updates[k] ?? ""}`);
    }
  }

  // Ensure trailing newline
  let text = out.join("\n");
  if (!text.endsWith("\n")) text += "\n";
  return text;
}

/**
 * D-02 (audit v0.1.32): a unique temp name per write. The fixed `.env.tmp`
 * let two concurrent writes rename each other's half-written file.
 */
function uniqueTmpPath(target: string): string {
  return `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
}

/**
 * The legacy device-token list. Until the security lot (A-01) moves the old
 * `kbm_` keys out of the environment, devices.ts splices this one variable
 * in `.env` on a local / Docker instance and the live auth check reads it
 * from `process.env`. It is the ONLY key written to `.env` / `process.env`
 * at runtime; everything else goes to the KV.
 */
const LEGACY_ENV_FILE_KEYS = new Set(["MCP_AUTH_TOKEN"]);

class FilesystemEnvStore implements EnvStore {
  kind = "filesystem" as const;
  private envPath: string;

  constructor() {
    this.envPath = join(process.cwd(), ".env");
  }

  async read(): Promise<Record<string, string>> {
    if (!(await pathExists(this.envPath))) return {};
    const content = await fs.readFile(this.envPath, "utf-8");
    return parseEnvFile(content).vars;
  }

  /**
   * D-02 rule — the environment is read at boot only. A runtime save on a
   * local / Docker instance goes to the KV credential store (`cred:<KEY>`
   * in the filesystem KV, `data/kv.json`), loaded by
   * hydrateCredentialsFromKV(); it never edits `.env` nor `process.env`.
   * Prefer `saveOwnerCredentials()` (credential-save.ts) in new code.
   *
   * Transitional exception: LEGACY_ENV_FILE_KEYS (see above).
   */
  async write(vars: Record<string, string>): Promise<{ written: number; note?: string }> {
    const legacy: Record<string, string> = {};
    const runtime: Record<string, string> = {};
    for (const [k, v] of Object.entries(vars)) {
      if (LEGACY_ENV_FILE_KEYS.has(k)) legacy[k] = v;
      else runtime[k] = v;
    }

    if (Object.keys(runtime).length > 0) {
      await saveCredentialsToKV(runtime);
      resetCredentialHydration();
    }
    if (Object.keys(legacy).length > 0) {
      await this.writeLegacyEnvFile(legacy);
    }

    return {
      written: Object.keys(vars).length,
      note:
        Object.keys(runtime).length > 0
          ? "Saved to the instance's storage (data/)."
          : "Written to .env.",
    };
  }

  private async writeLegacyEnvFile(vars: Record<string, string>): Promise<void> {
    let existingLines: string[];
    if (await pathExists(this.envPath)) {
      const content = await fs.readFile(this.envPath, "utf-8");
      existingLines = parseEnvFile(content).rawLines;
    } else {
      existingLines = [
        "# Doggybrain — environment variables",
        `# Created: ${new Date().toISOString().split("T")[0]}`,
        "",
      ];
    }

    const serialized = serializeEnv(existingLines, vars);

    // Atomic write: unique temp file → rename.
    const tmpPath = uniqueTmpPath(this.envPath);
    try {
      await fs.writeFile(tmpPath, serialized, { encoding: "utf-8", mode: 0o600 });
      await fs.rename(tmpPath, this.envPath);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => undefined);
      throw err;
    }

    // Transitional (A-01): the legacy token list is checked live from
    // process.env; mirror ONLY these keys so a rotated device key works
    // before the next restart.
    for (const [k, v] of Object.entries(vars)) {
      if (LEGACY_ENV_FILE_KEYS.has(k)) process.env[k] = v;
    }
  }

  /**
   * Removes a saved setting from the KV credential store. The `.env` file
   * is never edited (D-02): a key set there stays until the owner removes
   * it and restarts.
   */
  async delete(key: string): Promise<{ deleted: boolean; note?: string }> {
    const kv = getContextKVStore();
    const existed = (await kv.get(`${CRED_PREFIX}${key}`)) !== null;
    if (!existed) return { deleted: false };
    await kv.delete(`${CRED_PREFIX}${key}`);
    resetCredentialHydration();
    return { deleted: true, note: `Removed ${key} from the instance's storage.` };
  }
}

// ── Vercel impl ──────────────────────────────────────────────────────

interface VercelEnvVar {
  id?: string;
  key: string;
  value: string;
  target?: string[];
  type?: string;
}

/** Strip Vercel token and truncate an upstream response body for safe error messages. */
function sanitizeVercelBody(text: string, token: string): string {
  let out = text;
  if (token) out = out.split(token).join("<redacted>");
  if (out.length > 500) out = out.slice(0, 500) + "…";
  return out;
}

// ── Vercel auto-magic redeploy ───────────────────────────────────────

/** True when VERCEL_TOKEN + VERCEL_PROJECT_ID are both present. */
export function isVercelAutoMagicAvailable(): boolean {
  return Boolean(process.env.VERCEL_TOKEN && process.env.VERCEL_PROJECT_ID);
}

interface VercelGitSource {
  type?: string;
  repoId?: number | string;
  ref?: string;
  org?: string;
  repo?: string;
}

interface VercelDeploymentListItem {
  uid?: string;
  name?: string;
  meta?: { githubCommitRef?: string; [k: string]: unknown };
  gitSource?: VercelGitSource;
}

interface VercelDeploymentsListResponse {
  deployments?: VercelDeploymentListItem[];
}

interface VercelCreateDeploymentResponse {
  id?: string;
  uid?: string;
}

/**
 * Trigger a fresh production deployment of the latest git commit on Vercel.
 *
 * Best-effort: never throws. Returns `{ ok: false, error }` on any failure
 * with the Vercel token stripped from any error message. Has a 10s timeout
 * on each upstream fetch via AbortController.
 */
export async function triggerVercelRedeploy(): Promise<{
  ok: boolean;
  deploymentId?: string | undefined;
  error?: string | undefined;
}> {
  const token = process.env.VERCEL_TOKEN || "";
  const projectId = process.env.VERCEL_PROJECT_ID || "";
  const teamId = process.env.VERCEL_TEAM_ID || "";

  if (!token || !projectId) {
    return { ok: false, error: "VERCEL_TOKEN/VERCEL_PROJECT_ID not set" };
  }

  const teamQs = teamId ? `&teamId=${encodeURIComponent(teamId)}` : "";
  const teamQsAlone = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";

  // Step 1: fetch latest production deployment to extract gitSource + name.
  let latest: VercelDeploymentListItem | undefined;
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(
        `https://api.vercel.com/v6/deployments?projectId=${encodeURIComponent(projectId)}&limit=1&target=production${teamQs}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: ctrl.signal,
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        return {
          ok: false,
          error: `Vercel deployments list failed: ${res.status} ${sanitizeVercelBody(text, token)}`,
        };
      }
      const data = (await res.json()) as VercelDeploymentsListResponse;
      latest = data.deployments?.[0];
    } catch (e) {
      const msg = toMsg(e);
      return {
        ok: false,
        error: `Vercel deployments list error: ${sanitizeVercelBody(msg, token)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  if (!latest) {
    return { ok: false, error: "No prior production deployment found to redeploy" };
  }

  const projectName = latest.name;
  const gitSource = latest.gitSource;
  const ref = gitSource?.ref || latest.meta?.githubCommitRef;
  const repoId = gitSource?.repoId;

  if (!projectName || !gitSource?.type || !repoId || !ref) {
    return {
      ok: false,
      error: "Latest deployment is missing gitSource info — cannot redeploy automatically",
    };
  }

  // Step 2: create a fresh production deployment from the same git source.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const body = {
      name: projectName,
      target: "production",
      gitSource: {
        type: gitSource.type,
        repoId,
        ref,
      },
    };
    const res = await fetch(`https://api.vercel.com/v13/deployments${teamQsAlone}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        error: `Vercel create deployment failed: ${res.status} ${sanitizeVercelBody(text, token)}`,
      };
    }
    const data = (await res.json()) as VercelCreateDeploymentResponse;
    const deploymentId = data.id || data.uid;
    return { ok: true, deploymentId };
  } catch (e) {
    const msg = toMsg(e);
    return {
      ok: false,
      error: `Vercel create deployment error: ${sanitizeVercelBody(msg, token)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

class VercelEnvStore implements EnvStore {
  kind = "vercel" as const;
  private token: string;
  private projectId: string;
  private teamId: string | undefined;

  constructor() {
    this.token = process.env.VERCEL_TOKEN || "";
    this.projectId = process.env.VERCEL_PROJECT_ID || "";
    this.teamId = process.env.VERCEL_TEAM_ID || undefined;
    if (!this.token || !this.projectId) {
      throw new Error(
        "Vercel env store requires VERCEL_TOKEN and VERCEL_PROJECT_ID environment variables"
      );
    }
  }

  private qs(): string {
    return this.teamId ? `?teamId=${this.teamId}` : "";
  }

  private async apiList(): Promise<VercelEnvVar[]> {
    const res = await fetch(
      `https://api.vercel.com/v10/projects/${this.projectId}/env${this.qs()}`,
      {
        headers: { Authorization: `Bearer ${this.token}` },
      }
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `Vercel API list failed: ${res.status} ${sanitizeVercelBody(text, this.token)}`
      );
    }
    const data = (await res.json()) as { envs: VercelEnvVar[] };
    return data.envs || [];
  }

  async read(): Promise<Record<string, string>> {
    const envs = await this.apiList();
    const out: Record<string, string> = {};
    for (const e of envs) {
      // Vercel masks encrypted values — only decrypted/plain ones will have value
      if (e.value !== undefined) out[e.key] = e.value;
    }
    return out;
  }

  async write(vars: Record<string, string>): Promise<{ written: number; note?: string }> {
    const existing = await this.apiList();
    const byKey = new Map(existing.map((e) => [e.key, e]));

    let written = 0;
    for (const [key, value] of Object.entries(vars)) {
      const found = byKey.get(key);
      const body = JSON.stringify({
        key,
        value,
        type: "encrypted",
        target: ["production", "preview", "development"],
      });

      if (found?.id) {
        // PATCH existing
        const res = await fetch(
          `https://api.vercel.com/v9/projects/${this.projectId}/env/${found.id}${this.qs()}`,
          {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${this.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              value,
              target: ["production", "preview", "development"],
            }),
          }
        );
        if (!res.ok) {
          const text = await res.text();
          throw new Error(
            `Vercel PATCH ${key} failed: ${res.status} ${sanitizeVercelBody(text, this.token)}`
          );
        }
      } else {
        // POST new
        const res = await fetch(
          `https://api.vercel.com/v10/projects/${this.projectId}/env${this.qs()}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${this.token}`,
              "Content-Type": "application/json",
            },
            body,
          }
        );
        if (!res.ok) {
          const text = await res.text();
          throw new Error(
            `Vercel POST ${key} failed: ${res.status} ${sanitizeVercelBody(text, this.token)}`
          );
        }
      }
      written++;
    }

    return {
      written,
      note: "Vercel env updated. A redeploy is typically required (~30s) for changes to apply.",
    };
  }

  async delete(key: string): Promise<{ deleted: boolean; note?: string }> {
    const existing = await this.apiList();
    const found = existing.find((e) => e.key === key);
    if (!found?.id) return { deleted: false };
    const res = await fetch(
      `https://api.vercel.com/v9/projects/${this.projectId}/env/${found.id}${this.qs()}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${this.token}` },
      }
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `Vercel DELETE ${key} failed: ${res.status} ${sanitizeVercelBody(text, this.token)}`
      );
    }
    return {
      deleted: true,
      note: "Vercel env entry removed. A redeploy is typically required (~30s) for changes to apply.",
    };
  }
}

// ── Factory ──────────────────────────────────────────────────────────

let cached: EnvStore | null = null;

export function getEnvStore(): EnvStore {
  if (cached) return cached;
  if (process.env.VERCEL === "1" && process.env.VERCEL_TOKEN && process.env.VERCEL_PROJECT_ID) {
    cached = new VercelEnvStore();
  } else {
    cached = new FilesystemEnvStore();
  }
  return cached;
}

/** Names whose value is a secret (or a session): never sent to a browser. */
export function isSensitiveEnvKey(key: string): boolean {
  return /TOKEN|SECRET|KEY|PAT|PASSWORD|PASSPHRASE|CREDENTIAL|_SID$|COOKIE|SESSION|AUTH/i.test(key);
}

/** The placeholder the dashboard shows for a saved secret ("connected"). */
export const MASKED_VALUE = "••••••••";

/**
 * Mask a sensitive value for display. S1 (secrets write-only): a secret is
 * replaced as a whole — no first / last characters — the dashboard only
 * learns that it is set.
 */
export function maskValue(key: string, value: string): string {
  if (!value || !isSensitiveEnvKey(key)) return value;
  return MASKED_VALUE;
}
