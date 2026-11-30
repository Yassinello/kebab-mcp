/**
 * UX 2026-11 — the owner's case: a GitHub vault whose GITHUB_PAT and
 * GITHUB_REPO were saved in Connectors → Memory Vault (the credential store,
 * not environment variables), and a keywords index that read "0 notes, last
 * sync never, Not built yet".
 *
 * Through the real request pipeline (credentials hydrated into the request
 * context, the tenant's KV), the Memory → Search screen's calls:
 *   - the status reads the same KV the build writes (root tenant);
 *   - POST /api/admin/vault/reindex builds the index from the GitHub
 *     repository, step after step, until every note is indexed;
 *   - `{ mode: "sync" }` picks up a note changed on GitHub;
 *   - a search from the dashboard's Memory page starts the build when the
 *     index is missing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";
import { FakeGitHub } from "../helpers/fake-github";

const mem = makeMemoryKV();
const SAVED = { GITHUB_PAT: "saved-in-connectors", GITHUB_REPO: "me/brain" };

vi.mock("@/core/auth", async (orig) => ({
  ...(await orig<typeof import("@/core/auth")>()),
  checkAdminAuth: async () => null,
}));

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => mem.kv,
  getTenantKVStore: () => mem.kv,
}));

vi.mock("@/core/credential-store", async (orig) => ({
  ...(await orig<typeof import("@/core/credential-store")>()),
  hydrateCredentialsFromKV: async () => undefined,
  getHydratedCredentialSnapshot: () => ({ ...SAVED }),
}));

import { GET as semanticGET } from "../../app/api/admin/vault/semantic/route";
import { POST as reindexPOST } from "../../app/api/admin/vault/reindex/route";
import { GET as memoryGET } from "../../app/api/config/memory/route";
import { clearSearchIndexCache } from "@/connectors/vault/lib/search/lexical";
import { __resetVaultStorageSnapshotForTests } from "@/core/vault-storage";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const ORIGIN = "https://kebab.test";
const REPO = "me/brain";

function req(path: string, method = "GET", body?: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      host: "kebab.test",
      "sec-fetch-site": "same-origin",
      origin: ORIGIN,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function lexical(): Promise<Json> {
  const res = await semanticGET(req("/api/admin/vault/semantic"));
  expect(res.status).toBe(200);
  return ((await res.json()) as Json).lexical as Json;
}

let gh: FakeGitHub;
const ENV_KEYS = ["GITHUB_PAT", "GITHUB_REPO", "KEBAB_VAULT_BACKEND"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  mem.reset();
  clearSearchIndexCache();
  __resetVaultStorageSnapshotForTests();
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  gh = new FakeGitHub();
  gh.addRepo(REPO, { private: true });
  const files: Record<string, string> = {};
  for (let i = 0; i < 130; i++) {
    files[`Notes/${String(i).padStart(3, "0")}.md`] = `# Note ${i}\nAbout project number ${i}.`;
  }
  files["People/maria.md"] = "# Maria\nMaria works from home two days a week.";
  gh.edit(REPO, files, "init");
  vi.stubGlobal("fetch", gh.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("Memory → Search on a GitHub vault saved in Connectors", () => {
  it("the screen's build reaches every note, and the status reads it", async () => {
    expect(await lexical()).toMatchObject({ state: "empty", notes: 0, syncedAt: null });

    let last: Json = {};
    for (let i = 0; i < 20; i++) {
      const res = await reindexPOST(req("/api/admin/vault/reindex", "POST", { restart: false }));
      expect(res.status).toBe(200);
      last = (await res.json()) as Json;
      expect(last.status.state).not.toBe("empty");
      if (last.progress.finished) break;
    }
    expect(last.progress.finished).toBe(true);
    expect(last.status).toMatchObject({ state: "ready", notes: 131 });
    expect(await lexical()).toMatchObject({ state: "ready", ready: true, notes: 131 });
    // Read from the repository saved in Connectors, by blob SHA.
    expect(gh.calls.some((c) => c.path.startsWith(`/repos/${REPO}/git/trees/main`))).toBe(true);

    // A note edited on GitHub (Obsidian Git) is picked up by the sync.
    gh.edit(REPO, { "People/maria.md": "# Maria\nMaria now works from home three days." });
    const res = await reindexPOST(req("/api/admin/vault/reindex", "POST", { mode: "sync" }));
    const sync = (await res.json()) as Json;
    expect(sync.sync).toMatchObject({ changed: 1, removed: 0, complete: true });
    expect((await lexical()).syncedAt).not.toBeNull();
  });

  it("a search from the Memory page starts the build when the index is missing", async () => {
    const res = await memoryGET(req("/api/config/memory?q=maria"));
    expect(res.status).toBe(200);
    await vi.waitFor(async () => expect((await lexical()).state).not.toBe("empty"));
  });
});
