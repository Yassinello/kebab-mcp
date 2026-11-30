/**
 * Memory spec v2, lot 2 (MST-03): copying the notes between storages —
 * every direction of KV ↔ GitHub ↔ Drive (fakes), the report before any
 * write, conflicts (the newer version at the path, the other one under
 * Conflicts/<date>/), nothing ever changed at the source, the switch and
 * the reindex, and a copy interrupted then resumed in another invocation.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { KVStore } from "@/core/kv-store";
import type { DatedVaultBackend, VaultBackendKind } from "../backend";
import { createKvVaultBackend } from "../kv-backend";
import { createGithubVaultBackend } from "../github-backend";
import { createDriveVaultBackend } from "../drive-backend";
import {
  cancelStorageMove,
  MOVE_JOB_KEY,
  planStorageMove,
  readStorageMoveJob,
  startStorageMove,
  stepStorageMove,
  type StorageMoveDeps,
  type StorageMoveJob,
} from "../storage-move";
import { makeMemoryKV } from "./memory-kv";
import { FakeGitHub } from "../../../../../tests/helpers/fake-github";
import { FakeGoogleDrive } from "../../../../../tests/helpers/fake-google-drive";

const REPO = "me/notes";

let gh: FakeGitHub;
let drive: FakeGoogleDrive;
let driveFolder: string;
let vaultKv: ReturnType<typeof makeMemoryKV>;
let jobKv: ReturnType<typeof makeMemoryKV>;
let backends: Record<VaultBackendKind, DatedVaultBackend>;
let active: VaultBackendKind;
let reindexCalls: Array<{ restart: boolean }>;

function deps(): StorageMoveDeps {
  return {
    kv: () => jobKv as KVStore,
    backend: (k) => backends[k],
    activeKind: () => active,
    switchTo: async (k) => {
      active = k;
    },
    reindex: async ({ restart }) => {
      reindexCalls.push({ restart });
      return { finished: true, done: 3, total: 3 };
    },
  };
}

beforeEach(() => {
  gh = new FakeGitHub();
  gh.addRepo(REPO);
  gh.edit(REPO, { "README.md": "outside the vault folder" }, "init");
  vi.stubGlobal("fetch", gh.fetch);
  drive = new FakeGoogleDrive();
  driveFolder = drive.addFolder("Brain");
  vaultKv = makeMemoryKV();
  jobKv = makeMemoryKV({ shared: true });
  active = "kv";
  reindexCalls = [];
  backends = {
    kv: createKvVaultBackend(() => vaultKv),
    // Notes in the `vault/` folder of the repository (root folder of Memory → Storage).
    github: createGithubVaultBackend(() => ({
      pat: "t",
      repo: REPO,
      branch: "main",
      root: "vault",
    })),
    drive: createDriveVaultBackend({
      config: () => ({ account: "me", folderId: driveFolder }),
      token: async () => "token",
      fetch: drive.fetch as typeof fetch,
      sleep: async () => undefined,
      treeTtlMs: 0,
    }),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function contents(kind: VaultBackendKind): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of await backends[kind].tree()) {
    out[f.path] = (await backends[kind].read(f.path)).content;
  }
  return out;
}

async function runToEnd(d: StorageMoveDeps, job: StorageMoveJob): Promise<StorageMoveJob> {
  let j: StorageMoveJob | null = job;
  for (let i = 0; i < 50 && j && j.phase === "compare"; i++) j = await stepStorageMove(d);
  j = await startStorageMove(d);
  for (let i = 0; i < 50 && j && j.phase !== "done"; i++) j = await stepStorageMove(d);
  return j!;
}

const DIRECTIONS: Array<[VaultBackendKind, VaultBackendKind]> = [
  ["kv", "github"],
  ["github", "kv"],
  ["kv", "drive"],
  ["drive", "kv"],
  ["github", "drive"],
  ["drive", "github"],
];

describe("copy between storages (MST-03)", () => {
  it.each(DIRECTIONS)(
    "%s → %s: report, copy, conflict kept, source untouched",
    async (from, to) => {
      await backends[from].write("Notes/only-source.md", "# Only at the source");
      await backends[from].write("Notes/same.md", "# Same everywhere");
      await backends[from].write("Projects/acme.md", "# Acme\nsource version");
      await backends[to].write("Notes/same.md", "# Same everywhere");
      await backends[to].write("Projects/acme.md", "# Acme\ndestination version");
      await backends[to].write("Notes/only-destination.md", "# Only at the destination");
      if (from === "github") gh.edit(REPO, { "vault/diagram.png": "PNG" }, "image");
      const sourceBefore = await contents(from);

      const d = deps();
      const planned = await planStorageMove(d, { from, to, switchAfter: true });
      // Nothing is written by the report.
      expect(await contents(to)).not.toHaveProperty(["Notes/only-source.md"]);
      let j: StorageMoveJob | null = planned;
      for (let i = 0; i < 10 && j && j.phase === "compare"; i++) j = await stepStorageMove(d);
      expect(j!.phase).toBe("ready");
      expect(j!.report).toMatchObject({
        sourceNotes: 3,
        toCopy: 1,
        unchanged: 1,
        conflicts: 1,
        toCompare: 0,
        skipped: from === "github" ? 1 : 0,
      });
      expect(j!.report.samples.conflicts).toEqual(["Projects/acme.md"]);

      const done = await runToEnd(d, j!);
      expect(done.phase).toBe("done");
      expect(done.progress).toMatchObject({ copied: 1, failed: 0 });
      expect(done.progress.replaced + done.progress.keptAside).toBe(1);
      expect(active).toBe(to);
      expect(reindexCalls[0]).toEqual({ restart: true });

      const after = await contents(to);
      const day = done.conflictFolder;
      expect(day).toMatch(/^Conflicts\/\d{4}-\d{2}-\d{2}$/);
      expect(after["Notes/only-source.md"]).toBe("# Only at the source");
      expect(after["Notes/only-destination.md"]).toBe("# Only at the destination");
      expect(after["Notes/same.md"]).toBe("# Same everywhere");
      // Both versions of the conflict are kept.
      expect(new Set([after["Projects/acme.md"], after[`${day}/Projects/acme.md`]])).toEqual(
        new Set(["# Acme\nsource version", "# Acme\ndestination version"])
      );
      // Never deletes nor changes anything at the source.
      expect(await contents(from)).toEqual(sourceBefore);
      if (to === "github") {
        // The repository's own files outside the vault folder are untouched.
        expect(gh.files(REPO, gh.getRef(REPO, "heads/main")!)["README.md"]).toBe(
          "outside the vault folder"
        );
      }
    }
  );

  it("conflict: the newer version wins the path, the other is kept under Conflicts/<date>/", async () => {
    // KV notes are dated now; Drive's clock is set before, then after.
    drive.clock = Date.parse("2001-01-01T00:00:00Z");
    await backends.kv.write("a.md", "kv is newer");
    await backends.drive.write("a.md", "drive is older");
    let d = deps();
    let job = await runToEnd(
      d,
      await planStorageMove(d, { from: "kv", to: "drive", switchAfter: false })
    );
    expect(job.progress).toMatchObject({ replaced: 1, keptAside: 0 });
    let after = await contents("drive");
    expect(after["a.md"]).toBe("kv is newer");
    expect(after[`${job.conflictFolder}/a.md`]).toBe("drive is older");
    // Not switched, and Drive is not in use: no reindex.
    expect(active).toBe("kv");
    expect(reindexCalls).toEqual([]);

    drive.clock = Date.parse("2100-01-01T00:00:00Z");
    await backends.drive.write("b.md", "drive is newer");
    await backends.kv.write("b.md", "kv is older");
    d = deps();
    job = await runToEnd(
      d,
      await planStorageMove(d, { from: "kv", to: "drive", switchAfter: false })
    );
    // a.md is now the same in both (compared again because the version schemes differ).
    expect(job.progress).toMatchObject({ replaced: 0, keptAside: 1, unchanged: 1 });
    after = await contents("drive");
    expect(after["b.md"]).toBe("drive is newer");
    expect(after[`${job.conflictFolder}/b.md`]).toBe("kv is older");
    // Running the copy again changes nothing (the conflict copy is not written twice).
    const again = await runToEnd(
      d,
      await planStorageMove(d, { from: "kv", to: "drive", switchAfter: false })
    );
    expect(again.report.conflicts).toBe(1);
    expect(await contents("drive")).toEqual(after);
  });

  it("interrupted half-way (time budget, then a crashed invocation) and resumed elsewhere", async () => {
    for (let i = 0; i < 10; i++) await backends.kv.write(`Notes/n${i}.md`, `note ${i}`);
    const d = deps();
    await planStorageMove(d, { from: "kv", to: "github", switchAfter: true });
    let job = await startStorageMove(d, { maxItems: 3 });
    expect(job).toMatchObject({ phase: "copy", cursor: 3 });
    expect(Object.keys(await contents("github"))).toHaveLength(3);

    // The next invocation dies after writing notes but before saving its cursor
    // (its job saves, the cursor and the error, never reach the KV).
    const set = jobKv.set.bind(jobKv);
    let failures = 0;
    jobKv.set = async (k: string, v: string) => {
      if (k === MOVE_JOB_KEY && failures++ < 2) throw new Error("lambda killed");
      return set(k, v);
    };
    await expect(stepStorageMove(d, { maxItems: 4 })).rejects.toThrow(/lambda killed/);
    jobKv.set = set;
    expect((await readStorageMoveJob(jobKv))!.cursor).toBe(3);
    expect(Object.keys(await contents("github")).length).toBeGreaterThan(3);

    // A fresh invocation resumes from the saved cursor; notes already written are identical.
    const fresh = deps();
    for (let i = 0; i < 20 && job.phase !== "done"; i++) job = (await stepStorageMove(fresh))!;
    expect(job.phase).toBe("done");
    expect(job.progress.copied + job.progress.unchanged).toBe(10);
    expect(job.progress.failed).toBe(0);
    const repo = await contents("github");
    expect(Object.keys(repo).sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `Notes/n${i}.md`).sort()
    );
    expect(active).toBe("github");
  });

  it("one step at a time, no new report while copying, cancel keeps the copied notes", async () => {
    for (let i = 0; i < 5; i++) await backends.kv.write(`n${i}.md`, `note ${i}`);
    const d = deps();
    await planStorageMove(d, { from: "kv", to: "drive", switchAfter: true });
    await startStorageMove(d, { maxItems: 2 });
    await expect(
      planStorageMove(d, { from: "kv", to: "github", switchAfter: true })
    ).rejects.toThrow(/in progress/);
    await jobKv.set("vstore:lock", "someone");
    await expect(stepStorageMove(d)).rejects.toThrow(/already running/);
    await jobKv.delete("vstore:lock");
    expect(await cancelStorageMove(d)).toBe(true);
    expect(await readStorageMoveJob(jobKv)).toBeNull();
    expect([...jobKv.store.keys()].filter((k) => k.startsWith("vstore:"))).toEqual([]);
    expect(Object.keys(await contents("drive"))).toHaveLength(2);
    expect(active).toBe("kv");
    await expect(planStorageMove(d, { from: "kv", to: "kv", switchAfter: true })).rejects.toThrow(
      /different/
    );
  });

  it("KV destination: notes over 256 KB are reported, not copied", async () => {
    drive.addFile("big.md", "x".repeat(300 * 1024), driveFolder);
    await backends.drive.write("small.md", "small");
    const d = deps();
    const job = await planStorageMove(d, { from: "drive", to: "kv", switchAfter: false });
    expect(job.report).toMatchObject({ toCopy: 1, tooLarge: 1, samples: { tooLarge: ["big.md"] } });
    const done = await runToEnd(d, job);
    expect(done.progress.copied).toBe(1);
    expect(Object.keys(await contents("kv"))).toEqual(["small.md"]);
    // Copied into the storage in use: its search index catches up.
    expect(reindexCalls).toEqual([{ restart: false }]);
  });
});
