/**
 * VLT-04 (Kebab House phase 2): which vault backend serves this request.
 *
 *   1. `KEBAB_VAULT_BACKEND=github|kv` forces a backend (explicit choice —
 *      e.g. `kv` after importing a GitHub vault, to stop using GitHub
 *      without deleting the credentials).
 *   2. Otherwise `github` when both `GITHUB_PAT` and `GITHUB_REPO` are set
 *      (existing instances keep their vault, unchanged);
 *   3. otherwise `kv` — the vault lives in the instance's KV store.
 *
 * Resolved on every call (not cached): credentials saved from the dashboard
 * arrive through the request context, and an operator switching the env var
 * expects the next call to follow.
 */
import { getConfig } from "@/core/config-facade";
import type { VaultBackend, VaultBackendKind } from "./backend";
import { githubVaultBackend } from "./github-backend";
import { kvVaultBackend } from "./kv-backend";
import {
  searchEngineFor,
  semanticFor,
  withSearchIndex,
  type SemanticState,
} from "./search/vault-engine";
import type { LexicalEngine } from "./search/lexical";

export interface VaultBackendChoice {
  kind: VaultBackendKind;
  /** Why this backend: forced by the env var, or detected from credentials. */
  reason: "forced" | "github-credentials" | "default";
  githubConfigured: boolean;
}

export function githubVaultConfigured(): boolean {
  return Boolean(getConfig("GITHUB_PAT") && getConfig("GITHUB_REPO"));
}

const warnedInvalid = new Set<string>();

export function resolveVaultBackendKind(): VaultBackendChoice {
  const githubConfigured = githubVaultConfigured();
  const forced = (getConfig("KEBAB_VAULT_BACKEND") ?? "").trim().toLowerCase();
  if (forced === "github" || forced === "kv") {
    return { kind: forced, reason: "forced", githubConfigured };
  }
  if (forced && !warnedInvalid.has(forced)) {
    warnedInvalid.add(forced);
    console.warn(
      `[Doggybrain] KEBAB_VAULT_BACKEND="${forced}" is not "github" or "kv" — ignored (auto-detect).`
    );
  }
  return githubConfigured
    ? { kind: "github", reason: "github-credentials", githubConfigured }
    : { kind: "kv", reason: "default", githubConfigured };
}

/** The storage backend itself, without index maintenance. */
function rawVaultBackend(): VaultBackend {
  return resolveVaultBackendKind().kind === "github" ? githubVaultBackend : kvVaultBackend;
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
