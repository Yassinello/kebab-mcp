/**
 * Memory spec v2, lot 2 (MST-01): the storage chosen in Memory → Storage is
 * an instance setting; the environment (`KEBAB_VAULT_BACKEND`, `GITHUB_PAT`
 * + `GITHUB_REPO`) still wins over it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "./memory-kv";
import type { KVStore } from "@/core/kv-store";

const kvRef: { current: KVStore } = { current: makeMemoryKV() };

vi.mock("@/core/request-context", async () => {
  const actual =
    await vi.importActual<typeof import("@/core/request-context")>("@/core/request-context");
  return { ...actual, getContextKVStore: () => kvRef.current };
});

const savedCreds: { current: Record<string, string> } = { current: {} };
vi.mock("@/core/credential-store", async () => {
  const actual =
    await vi.importActual<typeof import("@/core/credential-store")>("@/core/credential-store");
  return { ...actual, getHydratedCredentialSnapshot: () => savedCreds.current };
});

import { runWithCredentials } from "@/core/request-context";
import {
  __resetVaultStorageSnapshotForTests,
  currentVaultStorageSettings,
  refreshVaultStorageSettings,
  VAULT_STORAGE_KEY,
  writeVaultStorageSettings,
} from "@/core/vault-storage";
import {
  getVaultBackend,
  githubCredentialSource,
  githubStorageTarget,
  resolveVaultBackendKind,
  storageBackend,
} from "../select";
import { githubVaultBackend } from "../github-backend";
import { kvVaultBackend } from "../kv-backend";

const ENV_KEYS = [
  "GITHUB_PAT",
  "GITHUB_REPO",
  "GITHUB_BRANCH",
  "KEBAB_VAULT_BACKEND",
  "KEBAB_VAULT_GITHUB_TOKEN",
];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  kvRef.current = makeMemoryKV();
  savedCreds.current = {};
  __resetVaultStorageSnapshotForTests();
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const DRIVE = { account: "me", folderId: "f1", folderName: "Brain" };
const GITHUB = { repo: "me/notes", branch: "main", root: "vault" };

describe("UX 2026-11: GITHUB_PAT + GITHUB_REPO saved in Connectors → Memory Vault", () => {
  const CONNECTORS = { GITHUB_PAT: "saved-pat", GITHUB_REPO: "me/brain" };
  const inRequest = <T>(fn: () => T | Promise<T>) => runWithCredentials(CONNECTORS, fn);

  it("are not a host lock: GitHub until another storage is picked on the Storage screen", async () => {
    savedCreds.current = { ...CONNECTORS };
    await inRequest(async () => {
      expect(githubCredentialSource()).toBe("connectors");
      expect(resolveVaultBackendKind()).toMatchObject({
        kind: "github",
        reason: "github-connectors",
      });
      expect(githubStorageTarget()).toMatchObject({ repo: "me/brain", source: "connectors" });
      expect(storageBackend("github")).toBe(githubVaultBackend);
      // A setting saved while setting a storage up (no pick) does not change it.
      await writeVaultStorageSettings({ kind: "kv", github: null, drive: DRIVE });
      expect(resolveVaultBackendKind()).toMatchObject({ reason: "github-connectors" });
      // A pick on the screen wins.
      await writeVaultStorageSettings(
        { kind: "drive", github: null, drive: DRIVE },
        { chosen: true }
      );
      expect(resolveVaultBackendKind()).toMatchObject({ kind: "drive", reason: "setting" });
      expect(currentVaultStorageSettings()?.chosenAt).toBeTruthy();
      // A repository set up on the screen and picked: that one, with its own token.
      process.env.KEBAB_VAULT_GITHUB_TOKEN = "tok";
      await writeVaultStorageSettings(
        { kind: "github", github: GITHUB, drive: null },
        { chosen: true }
      );
      expect(githubStorageTarget()).toEqual({ pat: "tok", ...GITHUB, source: "setting" });
      expect(storageBackend("github")).not.toBe(githubVaultBackend);
    });
  });

  it("the host's own variables stay a lock", async () => {
    process.env.GITHUB_PAT = "pat";
    process.env.GITHUB_REPO = "me/env-repo";
    expect(githubCredentialSource()).toBe("host");
    await writeVaultStorageSettings({ kind: "kv", github: null, drive: null }, { chosen: true });
    expect(resolveVaultBackendKind()).toMatchObject({
      kind: "github",
      reason: "github-credentials",
    });
    expect(githubStorageTarget()).toMatchObject({ repo: "me/env-repo", source: "env" });
  });
});

describe("MST-01: storage setting vs environment", () => {
  it("environment only: unchanged (KV by default, GitHub with GITHUB_PAT + GITHUB_REPO, forced)", () => {
    expect(resolveVaultBackendKind()).toEqual({
      kind: "kv",
      reason: "default",
      githubConfigured: false,
    });
    expect(getVaultBackend().kind).toBe("kv");
    process.env.GITHUB_PAT = "pat";
    process.env.GITHUB_REPO = "me/env-repo";
    expect(resolveVaultBackendKind()).toMatchObject({
      kind: "github",
      reason: "github-credentials",
    });
    expect(storageBackend("github")).toBe(githubVaultBackend);
    process.env.KEBAB_VAULT_BACKEND = "kv";
    expect(resolveVaultBackendKind()).toMatchObject({ kind: "kv", reason: "forced" });
  });

  it("setting only: the storage chosen in Memory → Storage is used", async () => {
    await writeVaultStorageSettings({ kind: "drive", github: GITHUB, drive: DRIVE });
    expect(resolveVaultBackendKind()).toEqual({
      kind: "drive",
      reason: "setting",
      githubConfigured: false,
    });
    expect(getVaultBackend().kind).toBe("drive");

    await writeVaultStorageSettings({ kind: "github", github: GITHUB, drive: DRIVE });
    expect(resolveVaultBackendKind()).toMatchObject({ kind: "github", reason: "setting" });
    // Its own token (credential store), never GITHUB_PAT.
    expect(githubStorageTarget()).toBeNull();
    process.env.KEBAB_VAULT_GITHUB_TOKEN = "tok";
    expect(githubStorageTarget()).toEqual({ pat: "tok", ...GITHUB, source: "setting" });
    expect(storageBackend("github")).not.toBe(githubVaultBackend);
    // Same configuration → same backend object (index wrapper and caches reused).
    expect(storageBackend("github")).toBe(storageBackend("github"));

    await writeVaultStorageSettings({ kind: "kv", github: GITHUB, drive: DRIVE });
    expect(getVaultBackend().kind).toBe("kv");
    expect(storageBackend("kv")).toBe(kvVaultBackend);
  });

  it("both: the environment wins over the setting", async () => {
    await writeVaultStorageSettings({ kind: "drive", github: null, drive: DRIVE });
    process.env.GITHUB_PAT = "pat";
    process.env.GITHUB_REPO = "me/env-repo";
    expect(resolveVaultBackendKind()).toMatchObject({
      kind: "github",
      reason: "github-credentials",
    });
    expect(githubStorageTarget()).toMatchObject({ repo: "me/env-repo", root: "", source: "env" });
    process.env.KEBAB_VAULT_BACKEND = "kv";
    expect(resolveVaultBackendKind()).toMatchObject({ kind: "kv", reason: "forced" });
    delete process.env.GITHUB_PAT;
    delete process.env.GITHUB_REPO;
    expect(resolveVaultBackendKind()).toMatchObject({ kind: "kv", reason: "forced" });
    delete process.env.KEBAB_VAULT_BACKEND;
    expect(resolveVaultBackendKind()).toMatchObject({ kind: "drive", reason: "setting" });
  });

  it("the snapshot follows a change saved by another instance", async () => {
    await refreshVaultStorageSettings("1");
    expect(currentVaultStorageSettings()).toBeNull();
    await kvRef.current.set(
      VAULT_STORAGE_KEY,
      JSON.stringify({ kind: "drive", github: null, drive: DRIVE, updatedAt: null })
    );
    // Same revision, fresh snapshot: not read again.
    await refreshVaultStorageSettings("1");
    expect(currentVaultStorageSettings()).toBeNull();
    // The revision moved (bumped by the instance that saved it).
    await refreshVaultStorageSettings("2");
    expect(currentVaultStorageSettings()).toMatchObject({ kind: "drive", drive: DRIVE });
    expect(resolveVaultBackendKind()).toMatchObject({ kind: "drive", reason: "setting" });
  });
});
