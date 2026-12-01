/**
 * VLT-04 (Kebab House phase 2) + MST-01 (Memory spec v2, lot 2): which
 * vault backend serves this request.
 *
 *   1. `KEBAB_VAULT_BACKEND=github|kv|drive` forces a backend (explicit
 *      choice of the host — e.g. `kv` after importing a GitHub vault).
 *   2. Otherwise `github` when both `GITHUB_PAT` and `GITHUB_REPO` are
 *      environment variables of the host (existing instances keep their
 *      vault, unchanged);
 *   3. otherwise the storage picked in Memory → Storage ("Use", which
 *      records `chosenAt` in the setting `settings:vaultStorage`);
 *   4. otherwise `github` when `GITHUB_PAT` and `GITHUB_REPO` were saved in
 *      Connectors → Memory Vault (the credential store) — UX 2026-11: these
 *      are not a host lock, the owner can pick another storage on the
 *      Storage screen (3);
 *   5. otherwise the setting as saved before `chosenAt` existed;
 *   6. otherwise `kv` — the vault lives in the instance's KV store.
 *
 * The host's environment (1, 2) wins over the setting, and the Storage
 * screen says so. Resolved on every call (not cached): credentials saved from the
 * dashboard arrive through the request context, the setting through its
 * per-request snapshot, and an operator switching the env var expects the
 * next call to follow.
 */
import { TenantKeyedCache } from "@/core/tenant-cache";
import { getConfig } from "@/core/config-facade";
import {
  currentVaultStorageSettings,
  VAULT_GITHUB_TOKEN_ENV,
  type VaultStorageSettings,
} from "@/core/vault-storage";
import { getHydratedCredentialSnapshot } from "@/core/credential-store";
import type { DatedVaultBackend, VaultBackend, VaultBackendKind } from "./backend";
import { createGithubVaultBackend, githubVaultBackend } from "./github-backend";
import type { GithubTarget } from "./github-target";
import { kvVaultBackend } from "./kv-backend";
import { createDriveVaultBackend } from "./drive-backend";
import {
  searchEngineFor,
  semanticFor,
  withSearchIndex,
  type SemanticState,
} from "./search/vault-engine";
import type { LexicalEngine } from "./search/lexical";

export interface VaultBackendChoice {
  kind: VaultBackendKind;
  /**
   * Why this backend: forced by the env var, detected from the GitHub
   * credentials, chosen in Memory → Storage, or the default.
   */
  reason: "forced" | "github-credentials" | "github-connectors" | "setting" | "default";
  githubConfigured: boolean;
}

/** `GITHUB_PAT` and `GITHUB_REPO` are set (environment, or Connectors → Memory Vault). */
export function githubVaultConfigured(): boolean {
  return Boolean(getConfig("GITHUB_PAT") && getConfig("GITHUB_REPO"));
}

/**
 * Where `GITHUB_PAT` + `GITHUB_REPO` come from: the host's environment
 * variables, or saved in Connectors → Memory Vault (the credential store —
 * hydration never shadows a variable of the host, so a key present in the
 * hydrated snapshot was saved from the dashboard). Null when not both set.
 */
export function githubCredentialSource(): "host" | "connectors" | null {
  if (!githubVaultConfigured()) return null;
  let saved: Record<string, string> = {};
  try {
    saved = getHydratedCredentialSnapshot();
  } catch {
    // silent-swallow-ok: no snapshot reads as the host's environment
  }
  return saved.GITHUB_PAT || saved.GITHUB_REPO ? "connectors" : "host";
}

const warnedInvalid = new Set<string>();

/** `KEBAB_VAULT_BACKEND`, when it names a backend. */
export function forcedVaultBackend(): VaultBackendKind | null {
  const forced = (getConfig("KEBAB_VAULT_BACKEND") ?? "").trim().toLowerCase();
  if (forced === "github" || forced === "kv" || forced === "drive") return forced;
  if (forced && !warnedInvalid.has(forced)) {
    warnedInvalid.add(forced);
    console.warn(
      `[Doggybrain] KEBAB_VAULT_BACKEND="${forced}" is not "github", "kv" or "drive" — ignored (auto-detect).`
    );
  }
  return null;
}

export function resolveVaultBackendKind(
  setting: VaultStorageSettings | null = currentVaultStorageSettings()
): VaultBackendChoice {
  const source = githubCredentialSource();
  const githubConfigured = source !== null;
  const forced = forcedVaultBackend();
  if (forced) return { kind: forced, reason: "forced", githubConfigured };
  if (source === "host") return { kind: "github", reason: "github-credentials", githubConfigured };
  if (setting?.chosenAt) return { kind: setting.kind, reason: "setting", githubConfigured };
  if (source === "connectors") {
    return { kind: "github", reason: "github-connectors", githubConfigured };
  }
  if (setting) return { kind: setting.kind, reason: "setting", githubConfigured };
  return { kind: "kv", reason: "default", githubConfigured };
}

// ── Backends built from the setting ──────────────────────────────────

/**
 * The repository of the GitHub vault: the host's environment when
 * `GITHUB_PAT` and `GITHUB_REPO` are set there; else the repository set up
 * in Memory → Storage when GitHub was picked there; else the one saved in
 * Connectors → Memory Vault; else the Memory → Storage setting with its
 * token. Null when none is complete. `source` says which (`env` = the
 * host's variables, `connectors` = saved in Connectors → Memory Vault).
 */
export function githubStorageTarget(
  setting: VaultStorageSettings | null = currentVaultStorageSettings()
): (GithubTarget & { source: "env" | "connectors" | "setting" }) | null {
  const credentials = githubCredentialSource();
  const g = setting?.github;
  const pat = getConfig(VAULT_GITHUB_TOKEN_ENV);
  const fromSetting =
    g && pat
      ? { pat, repo: g.repo, branch: g.branch, root: g.root, source: "setting" as const }
      : null;
  if (credentials !== null) {
    const pickedHere = setting?.chosenAt && setting.kind === "github" && fromSetting;
    if (credentials === "connectors" && pickedHere) return fromSetting;
    return {
      pat: getConfig("GITHUB_PAT")!,
      repo: getConfig("GITHUB_REPO")!,
      branch: getConfig("GITHUB_BRANCH") || "main",
      root: "",
      source: credentials === "host" ? "env" : "connectors",
    };
  }
  return fromSetting;
}

class StorageNotConfiguredError extends Error {}

// F-2 (2026-11 audit): one backend object per tenant AND configuration. A
// backend keeps state (Drive folder ids, the setting its token is read
// with), so two tenants with the same repository or folder never share it.
const MAX_CACHED = 16;
const githubBackends = new TenantKeyedCache<DatedVaultBackend>(MAX_CACHED);
const driveBackends = new TenantKeyedCache<DatedVaultBackend>(MAX_CACHED);

function remember(
  cache: TenantKeyedCache<DatedVaultBackend>,
  key: string,
  make: () => DatedVaultBackend
): DatedVaultBackend {
  return cache.getOrCreate([key], make);
}

/**
 * The storage backend of `kind`, without index maintenance (the copy
 * between storages, MST-03, writes through it). One object per
 * configuration, so the search wrapper and caches are reused.
 */
export function storageBackend(
  kind: VaultBackendKind,
  setting: VaultStorageSettings | null = currentVaultStorageSettings()
): DatedVaultBackend {
  if (kind === "kv") return kvVaultBackend;
  if (kind === "github") {
    const target = githubStorageTarget(setting);
    // The environment's or Connectors' repository: the default GitHub backend reads them itself.
    if (target && target.source !== "setting") return githubVaultBackend;
    const g = setting?.github;
    if (!g) return githubVaultBackend; // reports "Missing GITHUB_PAT or GITHUB_REPO" on use
    const key = `${g.repo}|${g.branch}|${g.root}`;
    return remember(githubBackends, key, () =>
      createGithubVaultBackend(() => {
        const t = githubStorageTarget(setting);
        if (!t) {
          throw new StorageNotConfiguredError(
            "The GitHub token of Memory → Storage is missing: paste it again in Memory → Storage."
          );
        }
        return t;
      })
    );
  }
  const d = setting?.drive;
  const key = d ? `${d.account}|${d.folderId}` : "";
  return remember(driveBackends, key, () =>
    createDriveVaultBackend({
      config: () => {
        if (!d) {
          throw new StorageNotConfiguredError(
            "No Google Drive folder is chosen: pick one in Memory → Storage."
          );
        }
        return { account: d.account, folderId: d.folderId, folderName: d.folderName };
      },
    })
  );
}

/** The storage backend itself, without index maintenance. */
function rawVaultBackend(): VaultBackend {
  const setting = currentVaultStorageSettings();
  return storageBackend(resolveVaultBackendKind(setting).kind, setting);
}

/**
 * The vault for server code and (through `getCallerVaultBackend`) the tools.
 * MSR-02: its writes, deletes and moves also update the search index.
 */
export function getVaultBackend(): VaultBackend {
  return withSearchIndex(rawVaultBackend());
}

/** MSR-01: the search index of the current vault (tenant KV, current backend). */
export function getVaultSearchEngine(): LexicalEngine {
  return searchEngineFor(rawVaultBackend());
}

/** MSR-03: search by meaning for the current vault (off, not configured, or its engine). */
export function getVaultSemantic(): Promise<SemanticState> {
  return semanticFor(rawVaultBackend());
}
