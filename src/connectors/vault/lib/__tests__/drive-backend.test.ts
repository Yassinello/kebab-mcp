/**
 * Memory spec v2, lot 2 (MST-02): the Google Drive vault backend against a
 * fake Drive — the whole `VaultBackend` contract, versions (`md5Checksum`),
 * optimistic concurrency, sub-folders as paths, trash on delete, moves that
 * keep the file, retries on rate limits, and the search index built and
 * synced from a Drive vault.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { VaultConflictError, VaultNotFoundError } from "@/core/connector-errors";
import { createDriveVaultBackend, type DriveVaultBackend } from "../drive-backend";
import { versionOf } from "../backend";
import { createLexicalEngine } from "../search/lexical";
import { backendNoteSource } from "../search/sources";
import { makeMemoryKV } from "./memory-kv";
import { FakeGoogleDrive } from "../../../../../tests/helpers/fake-google-drive";

const md5 = (s: string) => createHash("md5").update(Buffer.from(s, "utf8")).digest("hex");

let drive: FakeGoogleDrive;
let folder: string;
let backend: DriveVaultBackend;
let clock: number;

function make(ttl = 0): DriveVaultBackend {
  return createDriveVaultBackend({
    config: () => ({ account: "me", folderId: folder }),
    token: async () => "token",
    fetch: drive.fetch as typeof fetch,
    sleep: async () => undefined,
    treeTtlMs: ttl,
    now: () => clock,
  });
}

beforeEach(() => {
  drive = new FakeGoogleDrive();
  folder = drive.addFolder("Brain");
  clock = 1_000_000;
  backend = make();
});

describe("Drive vault backend", () => {
  it("writes, reads (MD5 as version), lists and builds the tree with sub-folders", async () => {
    const w = await backend.write("Projects/acme.md", "# Acme\nLaunch in May");
    expect(w).toEqual({
      path: "Projects/acme.md",
      sha: md5("# Acme\nLaunch in May"),
      created: true,
    });
    expect(versionOf("drive", "# Acme\nLaunch in May")).toBe(w.sha);
    await backend.write("inbox.md", "hello");

    const r = await backend.read("Projects/acme.md");
    expect(r).toMatchObject({
      path: "Projects/acme.md",
      name: "acme.md",
      sha: w.sha,
      content: "# Acme\nLaunch in May",
    });

    expect(drive.snapshot(folder)).toEqual({
      "Projects/acme.md": "# Acme\nLaunch in May",
      "inbox.md": "hello",
    });
    expect(await backend.list()).toEqual([
      { name: "Projects", path: "Projects", type: "dir", size: 0 },
      { name: "inbox.md", path: "inbox.md", type: "file", size: 5 },
    ]);
    expect(await backend.list("Projects")).toEqual([
      { name: "acme.md", path: "Projects/acme.md", type: "file", size: 20 },
    ]);
    const tree = await backend.tree();
    expect(tree.map((t) => [t.path, t.sha])).toEqual([
      ["Projects/acme.md", w.sha],
      ["inbox.md", md5("hello")],
    ]);
    expect(tree[0]!.mtime).toMatch(/^2026-/);
    expect(await backend.stats()).toMatchObject({
      totalNotes: 2,
      folderCounts: { Projects: 1, "(root)": 1 },
    });
    await expect(backend.read("missing.md")).rejects.toBeInstanceOf(VaultNotFoundError);
    await expect(backend.list("nope")).rejects.toBeInstanceOf(VaultNotFoundError);
  });

  it("updates in place and refuses a stale version (optimistic concurrency)", async () => {
    const first = await backend.write("a.md", "v1");
    const second = await backend.write("a.md", "v2", { expectedVersion: first.sha });
    expect(second.created).toBe(false);
    expect(Object.keys(drive.snapshot(folder))).toEqual(["a.md"]);
    await expect(
      backend.write("a.md", "v3", { expectedVersion: first.sha })
    ).rejects.toBeInstanceOf(VaultConflictError);
    // Changed in Obsidian (Drive for desktop): the version Doggybrain read is stale.
    const id = [...drive.files.values()].find((f) => f.name === "a.md")!.id;
    drive.editFile(id, "edited elsewhere");
    await expect(backend.delete("a.md", { expectedVersion: second.sha })).rejects.toBeInstanceOf(
      VaultConflictError
    );
    expect((await backend.read("a.md")).content).toBe("edited elsewhere");
  });

  it("deletes to the trash, moves keep the file, refuses to replace a destination", async () => {
    await backend.write("a.md", "alpha");
    await backend.write("b.md", "beta");
    const id = [...drive.files.values()].find((f) => f.name === "a.md")!.id;
    await expect(backend.move("a.md", "b.md")).rejects.toThrow(/already exists/);
    expect(await backend.move("a.md", "Archive/2026/a2.md")).toEqual({
      from: "a.md",
      to: "Archive/2026/a2.md",
    });
    expect(drive.files.get(id)!.name).toBe("a2.md");
    expect(drive.snapshot(folder)).toEqual({ "Archive/2026/a2.md": "alpha", "b.md": "beta" });
    await backend.move("Archive/2026/a2.md", "b.md", { overwrite: true });
    expect(drive.snapshot(folder)).toEqual({ "b.md": "alpha" });

    await backend.delete("b.md");
    expect(drive.snapshot(folder)).toEqual({});
    expect([...drive.files.values()].filter((f) => f.trashed).length).toBe(2);
    await expect(backend.delete("b.md")).rejects.toBeInstanceOf(VaultNotFoundError);
    await expect(backend.write(".github/x.yml", "x")).rejects.toThrow(/not allowed/);
  });

  it("recent, modifiedAt, search fallback, health; skips Google Docs and other folders", async () => {
    await backend.write("Notes/old.md", "falconry basics");
    await backend.write("Notes/new.md", "tapestry weaving");
    drive.addFile("Doc", "", folder, "application/vnd.google-apps.document");
    const elsewhere = drive.addFolder("Private");
    drive.addFile("secret.md", "tapestry secret", elsewhere);

    const recent = await backend.recent(5);
    expect(recent.map((r) => r.path)).toEqual(["Notes/new.md", "Notes/old.md"]);
    expect(recent[0]).toMatchObject({ author: "Owner", message: "Changed in Google Drive" });
    expect(await backend.recent(5, { folder: "Notes/old.md" })).toHaveLength(1);
    expect(await backend.modifiedAt!("Notes/new.md")).toBe(recent[0]!.date);
    expect((await backend.tree()).map((t) => t.path)).toEqual(["Notes/new.md", "Notes/old.md"]);

    const found = await backend.search("tapestry", { limit: 10, page: 1 });
    expect(found.method).toBe("drive_search");
    expect(found.results.map((r) => r.path)).toEqual(["Notes/new.md"]);

    expect(await backend.health()).toMatchObject({ ok: true, backend: "drive" });
    const gone = createDriveVaultBackend({
      config: () => ({ account: "me", folderId: "nope" }),
      token: async () => "t",
      fetch: drive.fetch as typeof fetch,
      sleep: async () => undefined,
    });
    expect(await gone.health()).toMatchObject({
      ok: false,
      message: expect.stringMatching(/not found/),
    });
  });

  it("retries rate limits (429 and 403 userRateLimitExceeded), then gives up with a clear error", async () => {
    await backend.write("a.md", "alpha");
    drive.failNext(429, "rateLimitExceeded", 2);
    drive.failNext(403, "userRateLimitExceeded", 1);
    expect((await backend.read("a.md")).content).toBe("alpha");
    drive.failNext(403, "insufficientPermissions", 1);
    await expect(backend.read("a.md")).rejects.toThrow(/403/);
    drive.failNext(503, "backendError", 10);
    await expect(backend.read("a.md")).rejects.toThrow(/503/);
  });

  it("paginates folder listings and reads many notes by id", async () => {
    drive.pageSize = 2;
    for (let i = 0; i < 5; i++) await backend.write(`n${i}.md`, `note ${i}`);
    const cached = make(60_000);
    expect((await cached.tree()).length).toBe(5);
    const before = drive.calls.length;
    const many = await cached.readMany(["n0.md", "n4.md", "zz.md"]);
    expect((many[0] as { content: string }).content).toBe("note 0");
    expect((many[1] as { content: string }).content).toBe("note 4");
    expect(many[2]).toBeInstanceOf(VaultNotFoundError);
    // Two downloads, one lookup for the unknown note: no folder walk.
    expect(drive.calls.length - before).toBeLessThanOrEqual(4);
  });

  it("feeds the search index: build, then a note edited in Drive is re-indexed by its MD5", async () => {
    await backend.write("Notes/a.md", "# Alpha\nAbout tapestry");
    await backend.write("Notes/b.md", "# Beta\nAbout falconry");
    const mem = makeMemoryKV();
    const engine = createLexicalEngine({ kv: () => mem, source: () => backendNoteSource(backend) });
    for (
      let i = 0;
      i < 20 && !(await engine.reindex(undefined, { budgetMs: 10_000 })).finished;
      i++
    );
    expect((await engine.search("tapestry", { k: 5 })).hits.map((h) => h.path)).toEqual([
      "Notes/a.md",
    ]);

    const id = [...drive.files.values()].find((f) => f.name === "b.md")!.id;
    drive.editFile(id, "# Beta\nNow about tapestry too");
    const sync = await engine.sync();
    expect(sync).toMatchObject({ changed: 1, removed: 0, complete: true });
    expect((await engine.search("tapestry", { k: 5 })).hits.map((h) => h.path).sort()).toEqual([
      "Notes/a.md",
      "Notes/b.md",
    ]);
  });
});
