/**
 * MSR-01 / MSR-02 / MSR-06: the lexical index — BM25 ranking, every note
 * indexed, read zones, sync on write, sync of outside changes (SHA diff),
 * resumable and idempotent reindex, compaction.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { makeMemoryKV, type MemoryKV } from "../../../../../../tests/helpers/memory-kv";
import { blobSha } from "../../kv-backend";
import { clearSearchIndexCache, createLexicalEngine, SEARCH_KEY_PREFIX } from "../lexical";
import type { NoteSource, SourceEntry } from "../sources";
import type { KVStore } from "@/core/kv-store";

/** A vault held in a Map, read through the NoteSource interface. */
function memorySource(files: Map<string, string>, opts: { batchSize?: number } = {}) {
  const reads: string[] = [];
  const source: NoteSource = {
    kind: "kv",
    batchSize: opts.batchSize ?? 50,
    async list() {
      return [...files.entries()].map(([path, c]) => ({ path, sha: blobSha(c) }));
    },
    async read(entries: readonly SourceEntry[]) {
      const docs = [];
      const failed: string[] = [];
      for (const e of entries) {
        reads.push(e.path);
        const c = files.get(e.path);
        if (c === undefined) failed.push(e.path);
        else docs.push({ path: e.path, sha: blobSha(c), content: c });
      }
      return { docs, failed, skipped: [] };
    },
  };
  return { source, reads };
}

let mem: MemoryKV;
let files: Map<string, string>;
let src: ReturnType<typeof memorySource>;
let clock: number;

function engine(source?: NoteSource) {
  return createLexicalEngine({
    kv: () => mem.kv as unknown as KVStore,
    source: () => source ?? src.source,
    now: () => clock,
  });
}

async function build(e = engine()) {
  for (let i = 0; i < 100; i++) {
    const p = await e.reindex(undefined, { budgetMs: 60_000 });
    if (p.finished) return p;
  }
  throw new Error("reindex did not finish");
}

async function paths(
  query: string,
  opts: Partial<Parameters<ReturnType<typeof engine>["search"]>[1]> = {}
) {
  const r = await engine().search(query, { k: 10, ...opts });
  return r.hits.map((h) => h.path);
}

beforeEach(() => {
  mem = makeMemoryKV();
  files = new Map();
  src = memorySource(files);
  clock = Date.parse("2026-11-30T10:00:00Z");
  clearSearchIndexCache();
});

describe("MSR-01 — BM25 over every passage", () => {
  beforeEach(async () => {
    // 30 notes sorted before the target: the legacy GitHub fallback read only 20.
    for (let i = 0; i < 30; i++) {
      files.set(
        `Archive/a-${String(i).padStart(2, "0")}.md`,
        `# Note ${i}\nGeneral notes about coffee and teams ${i}.`
      );
    }
    files.set(
      "Projects/zeta/pricing-review.md",
      "# Pricing review\nWe decided the Belacom subscription price: 49 euros per month."
    );
    files.set("Projects/pricing.md", "# Pricing\nA list of links.");
    files.set(
      "Meetings/2026-11-03.md",
      "# Réunion d'équipe\n\n## Lancement\nLe lancement de la bêta est prévu le 12 janvier.\n\n## Budget\nLe budget marketing reste à 20 000 euros."
    );
    files.set(
      "Agents/scout/report.md",
      "---\nagent: scout\nprovenance: external\n---\nBelacom raised its prices according to a blog."
    );
    await build();
  });

  it("finds a note far down the vault by its content", async () => {
    expect((await paths("Belacom subscription price"))[0]).toBe("Projects/zeta/pricing-review.md");
  });

  it("accent-insensitive and stemmed across inflections (FR)", async () => {
    expect((await paths("quand est prévu le lancement de la beta"))[0]).toBe(
      "Meetings/2026-11-03.md"
    );
    expect((await paths("lancer beta"))[0]).toBe("Meetings/2026-11-03.md");
  });

  it("returns the best passage and its heading", async () => {
    const r = await engine().search("budget marketing", { k: 5 });
    expect(r.hits[0]!.path).toBe("Meetings/2026-11-03.md");
    expect(r.hits[0]!.passage?.text).toContain("20 000 euros");
    expect(r.hits[0]!.title).toBe("Réunion d'équipe");
  });

  it("a file name alone never outranks content", async () => {
    const got = await paths("pricing decision subscription");
    expect(got[0]).toBe("Projects/zeta/pricing-review.md");
  });

  it("rare terms weigh more than common ones", async () => {
    const got = await paths("coffee Belacom");
    expect(got[0]).toMatch(/pricing-review|Agents/);
  });

  it("counts every matching note and paginates", async () => {
    const all = await engine().search("notes", { k: 5 });
    expect(all.total).toBe(30);
    const page2 = await engine().search("notes", { k: 5, offset: 5 });
    expect(page2.hits).toHaveLength(5);
    expect(page2.hits.map((h) => h.path)).not.toContain(all.hits[0]!.path);
  });

  it("folder filter", async () => {
    expect(await paths("pricing", { folder: "Projects/zeta/" })).toEqual([
      "Projects/zeta/pricing-review.md",
    ]);
  });

  it("keeps provenance and the agent flag", async () => {
    const r = await engine().search("blog Belacom raised", { k: 3 });
    const agentHit = r.hits.find((h) => h.path === "Agents/scout/report.md")!;
    expect(agentHit.provenance).toBe("external");
    expect(agentHit.agent).toBe(true);
  });

  it("MSR-06 — read zones apply before ranking and counting", async () => {
    const zone = (p: string) => p.startsWith("Meetings/") || p.startsWith("Archive/");
    const r = await engine().search("Belacom price budget", { k: 10, readZones: zone });
    expect(r.hits.map((h) => h.path)).toEqual(["Meetings/2026-11-03.md"]);
    expect(r.total).toBe(1);
  });

  it("a query of stopwords only finds nothing", async () => {
    expect((await engine().search("the and of", { k: 5 })).hits).toEqual([]);
  });

  it("stores only vsearch: keys, each under 1 MB", async () => {
    for (const [k, v] of mem.map) {
      expect(k.startsWith(SEARCH_KEY_PREFIX)).toBe(true);
      expect(v.length).toBeLessThan(1_000_000);
    }
  });
});

describe("MSR-02 — the index follows the notes", () => {
  beforeEach(async () => {
    files.set("Inbox/a.md", "Alpha note about gardening.");
    files.set("Inbox/b.md", "Beta note about sailing.");
    await build();
  });

  it("index / remove / move update the results at once", async () => {
    const e = engine();
    const content = "Gamma note about woodworking.";
    files.set("Inbox/c.md", content);
    await e.index({ path: "Inbox/c.md", sha: blobSha(content), content });
    expect(await paths("woodworking")).toEqual(["Inbox/c.md"]);

    await e.index({
      path: "Inbox/a.md",
      sha: blobSha("Alpha now about pottery."),
      content: "Alpha now about pottery.",
    });
    expect(await paths("gardening")).toEqual([]);
    expect(await paths("pottery")).toEqual(["Inbox/a.md"]);

    expect(await e.move("Inbox/b.md", "Archive/b.md")).toBe("moved");
    expect(await paths("sailing")).toEqual(["Archive/b.md"]);

    await e.remove("Inbox/c.md");
    expect(await paths("woodworking")).toEqual([]);
    const st = await e.status();
    expect(st).toMatchObject({ ready: true, state: "ready", notes: 2 });
  });

  it("sync applies outside changes by comparing versions", async () => {
    files.set("Inbox/a.md", "Alpha rewritten about astronomy.");
    files.delete("Inbox/b.md");
    files.set("Inbox/new.md", "Brand new note about calligraphy.");
    expect(await paths("astronomy")).toEqual([]);
    const report = await engine().sync();
    expect(report).toMatchObject({ changed: 2, removed: 1, complete: true });
    expect(await paths("astronomy")).toEqual(["Inbox/a.md"]);
    expect(await paths("calligraphy")).toEqual(["Inbox/new.md"]);
    expect(await paths("sailing")).toEqual([]);
    // Nothing left to do: unchanged notes are not read again.
    src.reads.length = 0;
    expect(await engine().sync()).toMatchObject({ changed: 0, removed: 0, complete: true });
    expect(src.reads).toEqual([]);
  });

  it("refreshIfDue: at most once an hour, earlier after a failed write", async () => {
    const e = engine();
    await e.sync();
    expect(await e.refreshIfDue()).toBe(false);
    clock += 61 * 60_000;
    expect(await e.refreshIfDue()).toBe(true);
    // The sync lock is held until the background sync ends.
    expect(await e.refreshIfDue()).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    clock += 60_000;
    expect(await e.refreshIfDue()).toBe(false);
    await e.markStale();
    clock += 1;
    expect(await e.refreshIfDue()).toBe(true);
  });

  it("compaction folds the delta into a new generation (same results, old keys gone)", async () => {
    const e = engine();
    for (let i = 0; i < 5; i++) {
      const c = `Extra note ${i} about origami`;
      await e.index({ path: `Extra/${i}.md`, sha: blobSha(c), content: c });
    }
    await e.remove("Inbox/b.md");
    const before = await engine().search("origami", { k: 10 });
    const oldGen = JSON.parse(mem.map.get("vsearch:meta")!).gen as string;
    await e.compact();
    const meta = JSON.parse(mem.map.get("vsearch:meta")!);
    expect(meta.gen).not.toBe(oldGen);
    expect(mem.map.has("vsearch:delta")).toBe(false);
    expect([...mem.map.keys()].some((k) => k.includes(`:g:${oldGen}:`))).toBe(false);
    const after = await engine().search("origami", { k: 10 });
    expect(after.hits.map((h) => h.path).sort()).toEqual(before.hits.map((h) => h.path).sort());
    expect(after.total).toBe(5);
    expect(await paths("sailing")).toEqual([]);
    expect(meta.notes).toBe(6);
  });
});

describe("MSR-02 — resumable, idempotent reindex", () => {
  it("resumes across invocations and does not re-read what it already has", async () => {
    for (let i = 0; i < 25; i++) files.set(`N/${i}.md`, `note number ${i} mentions kiwi${i}`);
    const small = memorySource(files, { batchSize: 4 });
    const e = engine(small.source);
    let steps = 0;
    let p = await e.reindex(undefined, { budgetMs: 0 });
    while (!p.finished) {
      steps++;
      expect(await e.status()).toMatchObject({ state: "building", ready: false });
      p = await e.reindex(undefined, { budgetMs: 0 });
      if (steps > 200) throw new Error("no progress");
    }
    expect(steps).toBeGreaterThan(3);
    expect(p).toMatchObject({ finished: true, total: 25, done: 25, failed: 0 });
    expect(await paths("kiwi17")).toEqual(["N/17.md"]);
    expect(small.reads).toHaveLength(25);

    // A full reindex again: same index, no note re-read (passages are content-addressed).
    small.reads.length = 0;
    const p2 = await build(e);
    expect(p2.total).toBe(25);
    expect(small.reads).toEqual([]);
    expect(await paths("kiwi17")).toEqual(["N/17.md"]);
    expect((await e.status()).notes).toBe(25);
  });

  it("a second reindex while one runs is refused (job lock)", async () => {
    files.set("a.md", "x y z");
    await mem.kv.set("vsearch:job-lock", "other");
    const p = await engine().reindex(undefined, { budgetMs: 1000 });
    expect(p.finished).toBe(false);
    expect(mem.map.has("vsearch:meta")).toBe(false);
  });

  it("search before any build says not ready", async () => {
    await expect(engine().search("x", { k: 1 })).rejects.toThrow(/not built/);
    expect(await engine().status()).toMatchObject({ state: "empty", ready: false });
  });
});
