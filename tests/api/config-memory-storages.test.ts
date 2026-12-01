/**
 * UX 2026-12 — Memory → Notes read "Nothing saved yet" while Memory → Search
 * showed 472 notes indexed. The owner's notes live in a GitHub repository
 * whose GITHUB_PAT / GITHUB_REPO were saved in Connectors → Memory Vault
 * (the credential store). /api/config/memory ran without the credentials
 * step, so the saved keys (and the storage picked in Memory → Storage) never
 * reached the request: the vault resolved to the empty KV default.
 *
 * Through the real request pipeline, for every storage (KV, GitHub saved in
 * Connectors, GitHub picked in Memory → Storage, Google Drive picked in
 * Memory → Storage): the folders, a folder's notes, a search, one note and
 * the subjects come from the storage in use.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";
import { FakeGitHub } from "../helpers/fake-github";
import { FakeGoogleDrive } from "../helpers/fake-google-drive";

const mem = makeMemoryKV();
const connectorsCreds: Record<string, string> = {};

vi.mock("@/core/auth", async (orig) => ({
  ...(await orig<typeof import("@/core/auth")>()),
  checkAdminAuth: async () => null,
}));

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => mem.kv,
  getTenantKVStore: () => mem.kv,
}));

// The keys saved from the dashboard (Connectors → Memory Vault), as hydrated.
vi.mock("@/core/credential-store", async (orig) => ({
  ...(await orig<typeof import("@/core/credential-store")>()),
  hydrateCredentialsFromKV: async () => undefined,
  getHydratedCredentialSnapshot: () => ({ ...connectorsCreds }),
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

import { GET as memoryGET } from "../../app/api/config/memory/route";
import { GET as hubGET } from "../../app/api/config/hub/route";
import { kvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import { clearSearchIndexCache } from "@/connectors/vault/lib/search/lexical";
import { __resetVaultStorageSnapshotForTests, VAULT_STORAGE_KEY } from "@/core/vault-storage";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const ORIGIN = "https://kebab.test";
const REPO = "me/brain";
const MEMORY_NOTE = [
  "# Maria",
  "",
  "- [preference] Maria works from home two days a week",
  "- [fact] Maria leads the kitchen project",
].join("\n");

function req(path: string): Request {
  return new Request(`${ORIGIN}${path}`, {
    headers: { host: "kebab.test", "sec-fetch-site": "same-origin", origin: ORIGIN },
  });
}

async function get(query: string): Promise<Json> {
  const res = await memoryGET(req(`/api/config/memory${query}`));
  const body = (await res.json()) as Json;
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body;
}

const NOTES: Record<string, string> = {
  "Projects/kitchen.md": "# Kitchen\nThe new oven arrives in March.",
  "Projects/garden.md": "# Garden\nPlant the tomatoes.",
  "Memory/Maria.md": MEMORY_NOTE,
  "readme.md": "# My brain",
};

let gh: FakeGitHub;
let drive: FakeGoogleDrive;
const ENV_KEYS = ["GITHUB_PAT", "GITHUB_REPO", "KEBAB_VAULT_BACKEND", "KEBAB_VAULT_GITHUB_TOKEN"];
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  mem.reset();
  clearSearchIndexCache();
  __resetVaultStorageSnapshotForTests();
  for (const k of Object.keys(connectorsCreds)) delete connectorsCreds[k];
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  gh = new FakeGitHub();
  drive = new FakeGoogleDrive();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return url.startsWith("https://api.github.com")
      ? gh.fetch(input, init)
      : drive.fetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

/** The same checks for every storage: the Notes tab browses the real notes. */
async function expectNotesBrowsable(backend: string): Promise<void> {
  const overview = await get("?view=folders");
  expect(overview).toMatchObject({ backend, totalNotes: 4 });
  expect(overview.folders).toEqual([
    { path: "", count: 1 },
    { path: "Memory", count: 1 },
    { path: "Projects", count: 2 },
  ]);

  const folder = await get("?folder=Projects");
  expect(folder).toMatchObject({ backend, total: 2 });
  expect((folder.notes as Json[]).map((n) => n.name).sort()).toEqual(["garden.md", "kitchen.md"]);

  const search = await get("?q=oven");
  expect((search.results as Json[]).map((r) => r.path)).toContain("Projects/kitchen.md");

  const note = await get(`?path=${encodeURIComponent("Projects/kitchen.md")}`);
  expect(note).toMatchObject({ backend, path: "Projects/kitchen.md" });
  expect(note.content).toContain("The new oven arrives in March.");

  const subjects = await get("?view=subjects");
  expect(subjects).toMatchObject({ backend, totalFacts: 2 });
  expect((subjects.subjects as Json[]).map((s) => s.subject)).toEqual(["Maria"]);
}

describe("Memory → Notes browses the storage in use", () => {
  it("KV (the default)", async () => {
    for (const [p, c] of Object.entries(NOTES)) await kvVaultBackend.write(p, c);
    await expectNotesBrowsable("kv");
  });

  it("GitHub saved in Connectors → Memory Vault (the owner's case)", async () => {
    gh.addRepo(REPO, { private: true });
    gh.edit(REPO, { ...NOTES, ".github/workflows/x.yml": "on: push" }, "init");
    connectorsCreds.GITHUB_PAT = "saved-in-connectors";
    connectorsCreds.GITHUB_REPO = REPO;
    await expectNotesBrowsable("github");
    expect(gh.calls.some((c) => c.path.startsWith(`/repos/${REPO}/git/trees/main`))).toBe(true);
  });

  it("GitHub picked in Memory → Storage (token in the credential store, a root folder)", async () => {
    gh.addRepo("me/notes", { private: true });
    const files: Record<string, string> = {};
    for (const [p, c] of Object.entries(NOTES)) files[`vault/${p}`] = c;
    gh.edit("me/notes", { ...files, "other/outside.md": "# Not in the vault" }, "init");
    connectorsCreds.KEBAB_VAULT_GITHUB_TOKEN = "storage-token";
    await mem.kv.set(
      VAULT_STORAGE_KEY,
      JSON.stringify({
        kind: "github",
        github: { repo: "me/notes", branch: "main", root: "vault" },
        drive: null,
        updatedAt: "2026-11-30T00:00:00Z",
        chosenAt: "2026-11-30T00:00:00Z",
      })
    );
    await expectNotesBrowsable("github");
  });

  it("Google Drive picked in Memory → Storage", async () => {
    const folderId = drive.addFolder("Doggybrain notes");
    const sub: Record<string, string> = {};
    for (const [p, c] of Object.entries(NOTES)) {
      const parts = p.split("/");
      const name = parts.pop()!;
      let parent = folderId;
      for (const dir of parts) parent = sub[dir] ??= drive.addFolder(dir, folderId);
      drive.addFile(name, c, parent);
    }
    await mem.kv.set(
      VAULT_STORAGE_KEY,
      JSON.stringify({
        kind: "drive",
        github: null,
        drive: { account: "me", folderId, folderName: "Doggybrain notes" },
        updatedAt: "2026-11-30T00:00:00Z",
        chosenAt: "2026-11-30T00:00:00Z",
      })
    );
    await expectNotesBrowsable("drive");
  });

  it("the Overview's memory counts read the same storage (/api/config/hub)", async () => {
    gh.addRepo(REPO, { private: true });
    gh.edit(REPO, NOTES, "init");
    connectorsCreds.GITHUB_PAT = "saved-in-connectors";
    connectorsCreds.GITHUB_REPO = REPO;
    const res = await hubGET(req("/api/config/hub"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.notes).toEqual({ count: 4, backend: "github" });
    expect(body.facts).toEqual({ count: 2 });
  });
});
