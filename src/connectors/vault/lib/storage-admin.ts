/**
 * Memory spec v2, lot 2 (MST-01..03): what Memory → Storage needs on the
 * server — the state of each storage, the GitHub and Google Drive helpers
 * used while setting one up (list the repositories a token can reach, test
 * access, browse and create Drive folders, read the Drive access granted),
 * the switch, and the dependencies of the copy between storages.
 *
 * Used by `/api/admin/vault/storage` (admin, browser session for writes).
 * The GitHub token goes to the credential store and is only ever reported
 * as "set" (it leaves the server only in a `.dbrain` export with "Include
 * secrets", encrypted with the owner's passphrase).
 */
import { getContextKVStore } from "@/core/request-context";
import { fetchWithTimeout } from "@/core/fetch-utils";
import { listAccounts } from "@/core/connector-accounts";
import { getConfig } from "@/core/config-facade";
import {
  currentVaultStorageSettings,
  DEFAULT_VAULT_STORAGE,
  readVaultStorageSettings,
  VAULT_GITHUB_TOKEN_ENV,
  writeVaultStorageSettings,
  type VaultStorageSettings,
} from "@/core/vault-storage";
import type { VaultBackendKind } from "./backend";
import {
  DRIVE_API,
  createDriveClient,
  driveQuoted,
  FOLDER_MIME,
  type DriveFileMeta,
} from "./drive-api";
import { googleAccountToken } from "./drive-backend";
import {
  forcedVaultBackend,
  getVaultSearchEngine,
  githubCredentialSource,
  githubStorageTarget,
  resolveVaultBackendKind,
  storageBackend,
} from "./select";
import type { StorageMoveDeps } from "./storage-move";

const GITHUB_API = "https://api.github.com";

// ── Settings ─────────────────────────────────────────────────────────

/** The setting as stored (fresh read), or the defaults. */
export async function loadStorageSettings(): Promise<VaultStorageSettings> {
  return (
    (await readVaultStorageSettings()) ?? currentVaultStorageSettings() ?? DEFAULT_VAULT_STORAGE
  );
}

/**
 * The environment variable of the host that decides the storage instead of
 * the setting, if any (MST-01: the environment wins, and the screen says
 * so). `GITHUB_PAT` + `GITHUB_REPO` saved in Connectors → Memory Vault are
 * not a host lock (UX 2026-11): a storage picked on the screen wins.
 */
export function storageEnvOverride(): {
  variable: "KEBAB_VAULT_BACKEND" | "GITHUB_PAT";
  kind: VaultBackendKind;
} | null {
  const forced = forcedVaultBackend();
  if (forced) return { variable: "KEBAB_VAULT_BACKEND", kind: forced };
  if (githubCredentialSource() === "host") return { variable: "GITHUB_PAT", kind: "github" };
  return null;
}

/** The GitHub repository the GitHub storage uses, and where it was set — never the token. */
export function githubStorageInfo(s: VaultStorageSettings): {
  repo: string;
  branch: string;
  root: string;
  url: string;
  source: "env" | "connectors" | "setting";
} | null {
  const t = githubStorageTarget(s);
  if (!t) return null;
  const root = t.root ? `/tree/${encodeURIComponent(t.branch)}/${t.root}` : "";
  return {
    repo: t.repo,
    branch: t.branch,
    root: t.root,
    url: `https://github.com/${t.repo}${root}`,
    source: t.source,
  };
}

/** How many notes the storage holds (one listing); null when it cannot be listed. */
export async function storageNoteCount(
  kind: VaultBackendKind,
  s: VaultStorageSettings
): Promise<number | null> {
  try {
    const tree = await storageBackend(kind, s).tree();
    return tree.filter((f) => f.path.toLowerCase().endsWith(".md")).length;
  } catch {
    return null;
  }
}

/** Which storages are set up enough to be used. */
export function configuredStorages(s: VaultStorageSettings): Record<VaultBackendKind, boolean> {
  return {
    kv: true,
    github: githubStorageTarget(s) !== null,
    drive: s.drive !== null,
  };
}

/** Make `kind` the storage in use (the copy's switch, or "Use without copying"). */
export async function switchStorage(kind: VaultBackendKind): Promise<VaultStorageSettings> {
  const current = await loadStorageSettings();
  return writeVaultStorageSettings(
    { kind, github: current.github, drive: current.drive },
    { chosen: true }
  );
}

/** The dependencies of the copy between storages, bound to this request. */
export function storageMoveDeps(): StorageMoveDeps {
  return {
    kv: getContextKVStore,
    backend: (kind) => storageBackend(kind),
    activeKind: () => resolveVaultBackendKind().kind,
    switchTo: async (kind) => {
      await switchStorage(kind);
    },
    reindex: async ({ budgetMs, restart }) => {
      const p = await getVaultSearchEngine().reindex(undefined, { budgetMs, restart });
      return { finished: p.finished, done: p.done, total: p.total };
    },
  };
}

// ── GitHub ───────────────────────────────────────────────────────────

function githubHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "Doggybrain",
  };
}

export interface GithubRepoChoice {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  /** The account behind the token may push (a fine-grained token may still be read-only). */
  canWrite: boolean;
}

export class StorageSetupError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

function githubError(status: number): StorageSetupError {
  if (status === 401) {
    return new StorageSetupError(
      "github_token_invalid",
      "GitHub refused this token (expired, revoked, or mistyped). Create a new one and paste it again."
    );
  }
  if (status === 403) {
    return new StorageSetupError(
      "github_forbidden",
      "GitHub refused the request: the token may lack access to this repository, or the hourly limit is reached."
    );
  }
  if (status === 404) {
    return new StorageSetupError(
      "github_repo_not_found",
      "This repository was not found with this token. Check that the token has access to it."
    );
  }
  return new StorageSetupError(
    "github_error",
    `GitHub answered ${status}. Try again in a minute.`,
    502
  );
}

/** The repositories the token can reach (what GitHub returns), most recently updated first. */
export async function listGithubRepos(token: string): Promise<GithubRepoChoice[]> {
  const res = await fetchWithTimeout(
    `${GITHUB_API}/user/repos?per_page=100&sort=updated`,
    { headers: githubHeaders(token) },
    10_000
  );
  if (!res.ok) throw githubError(res.status);
  const data = (await res.json()) as Array<{
    full_name: string;
    private: boolean;
    default_branch?: string;
    permissions?: { push?: boolean };
  }>;
  return data.map((r) => ({
    fullName: r.full_name,
    private: r.private,
    defaultBranch: r.default_branch || "main",
    canWrite: r.permissions?.push !== false,
  }));
}

/** The repository with this token: its default branch, whether it may be written. */
export async function githubRepoInfo(
  token: string,
  repo: string
): Promise<{ defaultBranch: string; canWrite: boolean; private: boolean }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new StorageSetupError("invalid_repo", "Pick a repository from the list.");
  }
  const res = await fetchWithTimeout(
    `${GITHUB_API}/repos/${repo}`,
    { headers: githubHeaders(token) },
    10_000
  );
  if (!res.ok) throw githubError(res.status);
  const r = (await res.json()) as {
    default_branch?: string;
    private?: boolean;
    permissions?: { push?: boolean };
  };
  return {
    defaultBranch: r.default_branch || "main",
    canWrite: r.permissions?.push !== false,
    private: r.private === true,
  };
}

export interface AccessCheck {
  ok: boolean;
  message: string;
  details?: Record<string, unknown>;
}

/** "Test access" for the GitHub storage of the setting (or the environment's). */
export async function checkGithubStorage(s: VaultStorageSettings): Promise<AccessCheck> {
  const t = githubStorageTarget(s);
  if (!t) return { ok: false, message: "No GitHub repository is set up yet." };
  let info: Awaited<ReturnType<typeof githubRepoInfo>>;
  try {
    info = await githubRepoInfo(t.pat, t.repo);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "GitHub is unreachable." };
  }
  let notes: number;
  try {
    const tree = await storageBackend("github", s).tree();
    notes = tree.filter((f) => f.path.toLowerCase().endsWith(".md")).length;
  } catch (err) {
    return {
      ok: false,
      message: `Doggybrain can see ${t.repo} but not read its files (${err instanceof Error ? err.message : "error"}). Give the token "Contents: Read and write".`,
    };
  }
  if (!info.canWrite) {
    return {
      ok: false,
      message: `Doggybrain can read ${t.repo} but may not write to it. Give the token "Contents: Read and write".`,
      details: { notes },
    };
  }
  const where = t.root ? `the folder ${t.root} of ${t.repo}` : t.repo;
  return {
    ok: true,
    message: `Doggybrain can read and write ${where} (${notes} note${notes === 1 ? "" : "s"} found).`,
    details: { notes, repo: t.repo, branch: t.branch, root: t.root },
  };
}

/** The saved GitHub token of the setting, if any (never sent to the browser). */
export function savedGithubToken(): string | undefined {
  return getConfig(VAULT_GITHUB_TOKEN_ENV) || undefined;
}

// ── Google Drive ─────────────────────────────────────────────────────

export const DRIVE_SCOPES = {
  full: "https://www.googleapis.com/auth/drive",
  file: "https://www.googleapis.com/auth/drive.file",
  readonly: "https://www.googleapis.com/auth/drive.readonly",
} as const;

export async function googleAccountsForStorage(): Promise<Array<{ slug: string; name: string }>> {
  try {
    return (await listAccounts("google")).map((a) => ({ slug: a.slug, name: a.name }));
  } catch {
    return [];
  }
}

function driveClient(account: string) {
  return createDriveClient({ token: (force) => googleAccountToken(account, force) });
}

/**
 * What the account's token may do in Drive, from its scopes:
 * full (any file), app-files (only what Doggybrain created), read-only, none.
 */
export async function driveAccess(
  account: string
): Promise<"full" | "app-files" | "read-only" | "none" | "unknown"> {
  try {
    const token = await googleAccountToken(account);
    const res = await fetchWithTimeout(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`,
      {},
      10_000
    );
    if (!res.ok) return "unknown";
    const scopes = String(((await res.json()) as { scope?: string }).scope ?? "").split(/\s+/);
    if (scopes.includes(DRIVE_SCOPES.full)) return "full";
    if (scopes.includes(DRIVE_SCOPES.file)) return "app-files";
    if (scopes.includes(DRIVE_SCOPES.readonly)) return "read-only";
    return "none";
  } catch {
    return "unknown";
  }
}

export async function listDriveFolders(
  account: string,
  parent: string
): Promise<{ parent: { id: string; name: string }; folders: Array<{ id: string; name: string }> }> {
  const client = driveClient(account);
  const parentId = parent || "root";
  const meta = await client.json<DriveFileMeta>(
    `${DRIVE_API}/files/${encodeURIComponent(parentId)}?fields=id,name&supportsAllDrives=true`
  );
  const q = `${driveQuoted(parentId)} in parents and trashed = false and mimeType = ${driveQuoted(FOLDER_MIME)}`;
  const list = await client.json<{ files?: DriveFileMeta[] }>(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&pageSize=200&orderBy=name&fields=files(id,name)` +
      `&supportsAllDrives=true&includeItemsFromAllDrives=true`
  );
  return {
    parent: { id: meta.id, name: parentId === "root" ? "My Drive" : meta.name },
    folders: (list.files ?? []).map((f) => ({ id: f.id, name: f.name })),
  };
}

export async function createDriveFolder(
  account: string,
  parent: string,
  name: string
): Promise<{ id: string; name: string }> {
  const clean = name.trim();
  if (!clean || clean.length > 200 || /[\\/]/.test(clean)) {
    throw new StorageSetupError("invalid_name", "Give the folder a name without slashes.");
  }
  const made = await driveClient(account).json<DriveFileMeta>(
    `${DRIVE_API}/files?fields=id,name&supportsAllDrives=true`,
    {
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({ name: clean, mimeType: FOLDER_MIME, parents: [parent || "root"] }),
    }
  );
  return { id: made.id, name: made.name };
}

export async function driveFolderName(account: string, folderId: string): Promise<string> {
  const meta = await driveClient(account).json<DriveFileMeta & { trashed?: boolean }>(
    `${DRIVE_API}/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`
  );
  if (meta.mimeType !== FOLDER_MIME || meta.trashed) {
    throw new StorageSetupError("not_a_folder", "Pick a folder (not a file, not in the trash).");
  }
  return meta.name;
}

/** "Test access" for the Drive storage of the setting. */
export async function checkDriveStorage(s: VaultStorageSettings): Promise<AccessCheck> {
  if (!s.drive) return { ok: false, message: "No Google Drive folder is chosen yet." };
  const access = await driveAccess(s.drive.account);
  const backend = storageBackend("drive", s) as ReturnType<typeof storageBackend> & {
    check?: () => Promise<{ ok: boolean; message: string; canWrite: boolean }>;
  };
  const health = backend.check ? await backend.check() : await backend.health();
  if (!health.ok) return { ok: false, message: health.message, details: { access } };
  if (access === "read-only" || access === "none") {
    return {
      ok: false,
      message:
        "Your Google connection only lets Doggybrain read Drive. Reconnect Google with storage access (link above), then paste the new token in Connectors → Google Workspace.",
      details: { access },
    };
  }
  let notes: number;
  try {
    notes = (await backend.tree()).filter((f) => f.path.toLowerCase().endsWith(".md")).length;
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "The folder could not be listed.",
      details: { access },
    };
  }
  const note =
    access === "app-files"
      ? " Doggybrain can only change the notes it created itself (limited Drive access): notes added by Obsidian or another app are read-only for it."
      : "";
  return {
    ok: true,
    message: `Doggybrain can read and write "${s.drive.folderName}" (${notes} note${notes === 1 ? "" : "s"} found).${note}`,
    details: { notes, access },
  };
}
