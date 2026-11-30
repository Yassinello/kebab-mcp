/**
 * Memory spec v2, lot 2 (MST-01..03): /api/admin/vault/storage — the state
 * (storage in use, environment override, never a secret), GitHub setup
 * (repositories the token reaches, save, test access; the token goes to
 * the credential store), Google Drive setup (folders, save, test access and
 * the Drive access granted), switching without copying (the search index
 * follows), the copy report and the copy, writes behind the browser session.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";
import { FakeGitHub } from "../helpers/fake-github";
import { FakeGoogleDrive } from "../helpers/fake-google-drive";

const mem = makeMemoryKV();
const config: Record<string, string> = {};
const saved: Array<Record<string, string>> = [];

vi.mock("@/core/auth", async (orig) => ({
  ...(await orig<typeof import("@/core/auth")>()),
  checkAdminAuth: async () => null,
}));

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => mem.kv,
  getCurrentTenantId: () => null,
}));

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (k: string) => config[k],
}));

// The keys saved from the dashboard (Connectors → Memory Vault), as hydrated.
const connectorsCreds: Record<string, string> = {};
vi.mock("@/core/credential-store", async (orig) => ({
  ...(await orig<typeof import("@/core/credential-store")>()),
  getHydratedCredentialSnapshot: () => connectorsCreds,
}));

vi.mock("@/connectors/vault/lib/search/credentials", () => ({
  saveDashboardCredentials: async (vars: Record<string, string>) => {
    saved.push(vars);
    Object.assign(config, vars);
    return { ok: true, storage: "kv" };
  },
}));

vi.mock("@/core/connector-accounts", async (orig) => ({
  ...(await orig<typeof import("@/core/connector-accounts")>()),
  listAccounts: async (id: string) =>
    id === "google" ? [{ slug: "me", name: "me@example.com", tokens: {} }] : [],
}));

vi.mock("@/connectors/google/lib/google-auth", () => ({
  getGoogleAccessToken: async () => "google-access-token",
  evictGoogleTokenCache: async () => undefined,
}));

import { GET, POST } from "../../app/api/admin/vault/storage/route";
import { kvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import { getVaultSearchEngine, resolveVaultBackendKind } from "@/connectors/vault/lib/select";
import { clearSearchIndexCache } from "@/connectors/vault/lib/search/lexical";
import { __resetVaultStorageSnapshotForTests } from "@/core/vault-storage";

// Loosely typed JSON answers (the route's own types are internal).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const ORIGIN = "https://kebab.test";
const TOKEN = "github_pat_secret_value_123";

function req(method: string, body?: unknown, browser = true): Request {
  return new Request(`${ORIGIN}/api/admin/vault/storage`, {
    method,
    headers: browser
      ? {
          "content-type": "application/json",
          host: "kebab.test",
          "sec-fetch-site": "same-origin",
          origin: ORIGIN,
        }
      : { "content-type": "application/json", host: "kebab.test", authorization: "Bearer x" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function post(body: unknown) {
  const res = await POST(req("POST", body));
  return { status: res.status, data: (await res.json()) as Json };
}

let gh: FakeGitHub;
let drive: FakeGoogleDrive;

beforeEach(() => {
  mem.reset();
  clearSearchIndexCache();
  __resetVaultStorageSnapshotForTests();
  for (const k of Object.keys(config)) delete config[k];
  for (const k of Object.keys(connectorsCreds)) delete connectorsCreds[k];
  saved.length = 0;
  gh = new FakeGitHub();
  gh.addRepo("me/notes", { private: true });
  gh.edit("me/notes", { "vault/Notes/hello.md": "# Hello from GitHub" }, "init");
  drive = new FakeGoogleDrive();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return url.startsWith("https://api.github.com")
      ? gh.fetch(input, init)
      : drive.fetch(input, init);
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("/api/admin/vault/storage", () => {
  it("GET: the database by default, the environment override when set, never a secret", async () => {
    let data = (await (await GET(req("GET"))).json()) as Json;
    expect(data).toMatchObject({
      ok: true,
      active: { kind: "kv", reason: "default" },
      envOverride: null,
      configured: { kv: true, github: false, drive: false },
      google: { accounts: [{ slug: "me", name: "me@example.com" }] },
      job: null,
    });
    config.KEBAB_VAULT_BACKEND = "kv";
    data = (await (await GET(req("GET"))).json()) as Json;
    expect(data.envOverride).toEqual({ variable: "KEBAB_VAULT_BACKEND", kind: "kv" });
    delete config.KEBAB_VAULT_BACKEND;
    config.GITHUB_PAT = "env-pat";
    config.GITHUB_REPO = "me/notes";
    data = (await (await GET(req("GET"))).json()) as Json;
    expect(data.envOverride).toEqual({ variable: "GITHUB_PAT", kind: "github" });
    expect(JSON.stringify(data)).not.toContain("env-pat");
  });

  it("writes need the browser session", async () => {
    const res = await POST(req("POST", { action: "github-test" }, false));
    expect(res.status).toBe(403);
  });

  it("GitHub: list the repositories, save (token to the credential store), test, switch", async () => {
    const repos = await post({ action: "github-repos", token: TOKEN });
    expect(repos.data.repos).toEqual([
      { fullName: "me/notes", private: true, defaultBranch: "main", canWrite: true },
    ]);
    const bad = await post({ action: "github-save", token: TOKEN, repo: "me/notes", root: "../x" });
    expect(bad.status).toBe(400);
    const save = await post({
      action: "github-save",
      token: TOKEN,
      repo: "me/notes",
      root: "/vault/",
    });
    expect(save.status).toBe(200);
    expect(saved).toEqual([{ KEBAB_VAULT_GITHUB_TOKEN: TOKEN }]);
    expect(save.data.setting.github).toEqual({
      repo: "me/notes",
      branch: "main",
      root: "vault",
      tokenSaved: true,
    });
    expect(save.data.configured.github).toBe(true);
    expect(JSON.stringify(save.data)).not.toContain(TOKEN);
    // The saved token is reused when none is pasted.
    expect((await post({ action: "github-repos" })).data.repos).toHaveLength(1);

    const test = await post({ action: "github-test" });
    expect(test.data.check).toMatchObject({ ok: true, details: { notes: 1, root: "vault" } });

    const use = await post({ action: "use", kind: "github" });
    expect(use.data).toMatchObject({
      switched: "github",
      active: { kind: "github", reason: "setting" },
    });
    expect(resolveVaultBackendKind().kind).toBe("github");
    // The search index now follows the repository (its root folder).
    const engine = getVaultSearchEngine();
    for (let i = 0; i < 10 && !(await engine.reindex()).finished; i++);
    expect((await engine.search("hello", { k: 5 })).hits.map((h) => h.path)).toEqual([
      "Notes/hello.md",
    ]);
  });

  it("Google Drive: browse and create folders, save, test access (scopes), copy KV → Drive and switch", async () => {
    const top = await post({ action: "drive-folders", account: "me" });
    expect(top.data).toMatchObject({ parent: { id: "root", name: "My Drive" }, folders: [] });
    const made = await post({ action: "drive-create", account: "me", name: "Doggybrain notes" });
    const folderId = made.data.folder.id as string;
    expect((await post({ action: "drive-folders", account: "me" })).data.folders).toEqual([
      { id: folderId, name: "Doggybrain notes" },
    ]);
    const save = await post({ action: "drive-save", account: "me", folderId });
    expect(save.data).toMatchObject({
      access: "full",
      setting: { drive: { account: "me", folderId, folderName: "Doggybrain notes" } },
      configured: { drive: true },
    });

    drive.scopes = "https://www.googleapis.com/auth/drive.readonly";
    let test = await post({ action: "drive-test" });
    expect(test.data.check).toMatchObject({
      ok: false,
      message: expect.stringMatching(/only lets Doggybrain read/),
    });
    drive.scopes =
      "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file";
    test = await post({ action: "drive-test" });
    expect(test.data.check).toMatchObject({ ok: true, details: { access: "app-files" } });

    await kvVaultBackend.write("Notes/a.md", "# A");
    await kvVaultBackend.write("Notes/b.md", "# B");
    const report = await post({ action: "move-report", from: "kv", to: "drive" });
    expect(report.data.job).toMatchObject({
      phase: "ready",
      report: { toCopy: 2, bytesToCopy: 6 },
    });
    let job = (await post({ action: "move-start" })).data.job;
    for (let i = 0; i < 10 && job.phase !== "done"; i++)
      job = (await post({ action: "move-step" })).data.job;
    expect(job.failures).toEqual([]);
    expect(job).toMatchObject({
      phase: "done",
      progress: { copied: 2 },
      index: { finished: true },
    });
    expect(drive.snapshot(folderId)).toEqual({ "Notes/a.md": "# A", "Notes/b.md": "# B" });
    expect(resolveVaultBackendKind()).toMatchObject({ kind: "drive", reason: "setting" });
    // The KV copy is untouched (never deleted at the source).
    expect((await kvVaultBackend.tree()).map((f) => f.path)).toEqual(["Notes/a.md", "Notes/b.md"]);
    expect((await getVaultSearchEngine().search("A", { k: 5 })).total).toBeGreaterThanOrEqual(0);
  });

  it("refuses to switch while an environment variable decides, and an unknown action", async () => {
    config.KEBAB_VAULT_BACKEND = "kv";
    const use = await post({ action: "use", kind: "kv" });
    expect(use.status).toBe(409);
    expect(use.data.message).toMatch(/KEBAB_VAULT_BACKEND/);
    const move = await post({ action: "move-report", from: "kv", to: "github" });
    expect(move.status).toBe(400);
    expect((await post({ action: "nope" })).status).toBe(400);
  });

  it("UX 2026-11: GitHub saved in Connectors → Memory Vault — named with its source, not a lock", async () => {
    gh.addRepo("me/brain", { private: true });
    gh.edit("me/brain", { "a.md": "# A", "b.md": "# B", "img.png": "x" }, "init");
    Object.assign(config, { GITHUB_PAT: "connectors-pat", GITHUB_REPO: "me/brain" });
    Object.assign(connectorsCreds, { GITHUB_PAT: "connectors-pat", GITHUB_REPO: "me/brain" });
    const data = (await (await GET(req("GET"))).json()) as Json;
    expect(data.envOverride).toBeNull();
    expect(data.active).toEqual({ kind: "github", reason: "github-connectors", notes: 2 });
    expect(data.github).toEqual({
      repo: "me/brain",
      branch: "main",
      root: "",
      url: "https://github.com/me/brain",
      source: "connectors",
    });
    expect(data.configured.github).toBe(true);
    expect(JSON.stringify(data)).not.toContain("connectors-pat");

    // Another storage can be picked on the screen, and it wins.
    const use = await post({ action: "use", kind: "kv" });
    expect(use.status).toBe(200);
    expect(use.data.active).toMatchObject({ kind: "kv", reason: "setting" });
    expect(resolveVaultBackendKind().kind).toBe("kv");
    // And back to the Connectors repository.
    const back = await post({ action: "use", kind: "github" });
    expect(back.data.active).toMatchObject({ kind: "github", reason: "setting", notes: 2 });
    expect(back.data.github.repo).toBe("me/brain");

    // Another repository set up here replaces it when `use` is sent.
    const save = await post({ action: "github-save", token: TOKEN, repo: "me/notes", use: true });
    expect(save.status).toBe(200);
    expect(save.data.used).toBe(true);
    expect(save.data.github).toMatchObject({ repo: "me/notes", source: "setting" });
  });

  it("UX 2026-11: the host's GITHUB_PAT + GITHUB_REPO stay a lock, and say how to unlock", async () => {
    Object.assign(config, { GITHUB_PAT: "host-pat", GITHUB_REPO: "me/notes" });
    const data = (await (await GET(req("GET"))).json()) as Json;
    expect(data.envOverride).toEqual({ variable: "GITHUB_PAT", kind: "github" });
    expect(data.github).toMatchObject({ repo: "me/notes", source: "env" });
    const use = await post({ action: "use", kind: "kv" });
    expect(use.status).toBe(409);
    expect(use.data.message).toMatch(/GITHUB_PAT and GITHUB_REPO environment variables/);
    expect(use.data.message).toMatch(/redeploy/);
  });
});
