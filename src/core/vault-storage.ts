/**
 * Memory spec v2, lot 2 (MST-01): where the notes are stored, as an
 * instance setting chosen in Memory → Storage.
 *
 *   - Setting `settings:vaultStorage` (tenant KV, exported with the other
 *     settings): the storage in use (`kv`, `github` or `drive`) and the
 *     non-secret details of each configured storage (GitHub repository,
 *     branch and root folder; Google account and Drive folder).
 *   - The GitHub token of the setting is a credential (`cred:` store, never
 *     exported, never shown again): `KEBAB_VAULT_GITHUB_TOKEN`. It is NOT
 *     `GITHUB_PAT`, so the environment variables keep their meaning: when
 *     `GITHUB_PAT` + `GITHUB_REPO` or `KEBAB_VAULT_BACKEND` are set they win
 *     over this setting (`src/connectors/vault/lib/select.ts`).
 *
 * The vault backend is chosen synchronously on every call
 * (`getVaultBackend()` has dozens of synchronous callers), so the setting
 * is kept in a per-tenant, in-process snapshot. The request pipeline
 * refreshes it (`hydrateCredentialsStep`) when the shared config revision
 * moved (another lambda saved a change) or after a minute; a save through
 * this module updates the snapshot of the saving lambda at once and bumps
 * the revision for the others. Without a refresh (tests, CLI) the snapshot
 * is empty and the vault follows the environment, as before lot 2.
 */
import { getContextKVStore, getCurrentTenantId } from "./request-context";
import { bumpConfigRevision } from "./config-revision";
import type { KVStore } from "./kv-store";

export const VAULT_STORAGE_KEY = "settings:vaultStorage";
/** Credential-store key of the GitHub token chosen in Memory → Storage. */
export const VAULT_GITHUB_TOKEN_ENV = "KEBAB_VAULT_GITHUB_TOKEN";

export type VaultStorageKind = "kv" | "github" | "drive";

export interface GithubStorageSettings {
  /** `owner/name`. */
  repo: string;
  /** Branch read and written (the repository's default branch when saved). */
  branch: string;
  /** Folder of the repository that holds the notes ("" = the whole repository). */
  root: string;
}

export interface DriveStorageSettings {
  /** Google connector account (slug) whose authorization is used. */
  account: string;
  folderId: string;
  folderName: string;
}

export interface VaultStorageSettings {
  kind: VaultStorageKind;
  github: GithubStorageSettings | null;
  drive: DriveStorageSettings | null;
  updatedAt: string | null;
  /**
   * When the storage in use was picked on the Storage screen ("Use"). Only
   * a pick wins over a GitHub repository saved in Connectors → Memory
   * Vault (`select.ts`); a setting saved while setting a storage up does not.
   */
  chosenAt?: string | null;
}

export const DEFAULT_VAULT_STORAGE: VaultStorageSettings = {
  kind: "kv",
  github: null,
  drive: null,
  updatedAt: null,
  chosenAt: null,
};

function str(v: unknown, max = 300): string | null {
  return typeof v === "string" && v.length <= max ? v : null;
}

export function parseVaultStorageSettings(
  raw: string | null | undefined
): VaultStorageSettings | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const kind: VaultStorageKind =
      v.kind === "github" || v.kind === "drive" || v.kind === "kv" ? v.kind : "kv";
    const g = (v.github ?? null) as Record<string, unknown> | null;
    const d = (v.drive ?? null) as Record<string, unknown> | null;
    const github =
      g && str(g.repo) && /^[\w.-]+\/[\w.-]+$/.test(String(g.repo))
        ? {
            repo: String(g.repo),
            branch: str(g.branch, 200) || "main",
            root: str(g.root, 300) ?? "",
          }
        : null;
    const drive =
      d && str(d.folderId, 200) && str(d.account, 100) !== null
        ? {
            account: String(d.account),
            folderId: String(d.folderId),
            folderName: str(d.folderName) ?? "",
          }
        : null;
    return { kind, github, drive, updatedAt: str(v.updatedAt, 40), chosenAt: str(v.chosenAt, 40) };
  } catch {
    return null;
  }
}

// ── Per-tenant snapshot ───────────────────────────────────────────────

const ROOT = "__root__";
const MAX_AGE_MS = 60_000;

interface Snapshot {
  rev: string | null;
  at: number;
  value: VaultStorageSettings | null;
}

const snapshots = new Map<string, Snapshot>();

function tenantKey(): string {
  return getCurrentTenantId() ?? ROOT;
}

/** The setting as last loaded in this process (null: none, or not loaded). */
export function currentVaultStorageSettings(): VaultStorageSettings | null {
  return snapshots.get(tenantKey())?.value ?? null;
}

export async function readVaultStorageSettings(
  kv: KVStore = getContextKVStore()
): Promise<VaultStorageSettings | null> {
  return parseVaultStorageSettings(await kv.get(VAULT_STORAGE_KEY));
}

/**
 * Reload the snapshot when the config revision moved or it is older than a
 * minute. Never throws: on a KV failure the last snapshot stays.
 */
export async function refreshVaultStorageSettings(rev: string | null = null): Promise<void> {
  const key = tenantKey();
  const cur = snapshots.get(key);
  const now = Date.now();
  if (cur && cur.rev === rev && now - cur.at < MAX_AGE_MS) return;
  try {
    const value = await readVaultStorageSettings();
    snapshots.set(key, { rev, at: now, value });
  } catch {
    // silent-swallow-ok: the previous snapshot (or the environment) keeps serving
  }
}

/** Save the setting, update this lambda's snapshot and tell the others. */
export async function writeVaultStorageSettings(
  next: Omit<VaultStorageSettings, "updatedAt">,
  opts: { chosen?: boolean } = {}
): Promise<VaultStorageSettings> {
  const at = new Date().toISOString();
  const value: VaultStorageSettings = {
    ...next,
    updatedAt: at,
    chosenAt: opts.chosen ? at : (next.chosenAt ?? null),
  };
  await getContextKVStore().set(VAULT_STORAGE_KEY, JSON.stringify(value));
  snapshots.set(tenantKey(), { rev: null, at: 0, value });
  await bumpConfigRevision();
  return value;
}

/** Test-only. */
export function __resetVaultStorageSnapshotForTests(): void {
  snapshots.clear();
}
