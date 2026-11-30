/**
 * MSR-01 / MSR-02 / MSR-05 / MSR-06 through the tools:
 *   - vault_search falls back to the legacy search while the index is being
 *     built (and says so), then answers from the index with passages;
 *   - every write / append / move / delete through the tools updates the index;
 *   - the caller's read zones apply to the index results and their count;
 *   - on a GitHub vault (fake GitHub): the first build reads every note by
 *     blob SHA, notes edited outside Doggybrain are picked up by the SHA
 *     sync, the reindex pauses on a low rate limit and resumes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "../../__tests__/memory-kv";
import type { KVStore } from "@/core/kv-store";

const kvRef: { current: KVStore } = { current: makeMemoryKV() };

vi.mock("@/core/request-context", async () => {
  const actual =
    await vi.importActual<typeof import("@/core/request-context")>("@/core/request-context");
  return { ...actual, getContextKVStore: () => kvRef.current };
});

import { handleVaultSearch } from "../../../tools/vault-search";
import { handleVaultWrite } from "../../../tools/vault-write";
import { handleVaultAppend } from "../../../tools/vault-append";
import { handleVaultMove } from "../../../tools/vault-move";
import { handleVaultDelete } from "../../../tools/vault-delete";
import { getVaultSearchEngine } from "../../select";
import { clearSearchIndexCache } from "../lexical";
import { runWithCallerMeta, type CallerMeta } from "@/core/token-scope";
import { frameUntrustedResult } from "@/core/untrusted-content";
import { FakeGitHub } from "../../../../../../tests/helpers/fake-github";

interface Out {
  method: string;
  totalCount: number;
  index?: string;
  note?: string;
  results: Array<{
    path: string;
    passage?: string | null;
    heading?: string | null;
    provenance: string;
    matches: string[];
    agent?: boolean;
  }>;
}
function out(r: { content: Array<{ text: string }> }): Out {
  return JSON.parse(r.content[0]!.text) as Out;
}

async function buildIndex() {
  const e = getVaultSearchEngine();
  for (let i = 0; i < 50; i++)
    if ((await e.reindex(undefined, { budgetMs: 30_000 })).finished) return;
  throw new Error("reindex did not finish");
}

const ENV_KEYS = ["GITHUB_PAT", "GITHUB_REPO", "KEBAB_VAULT_BACKEND", "GITHUB_BRANCH"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  kvRef.current = makeMemoryKV();
  clearSearchIndexCache();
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

describe("vault_search on the KV vault", () => {
  it("falls back while indexing, then answers from the index with passages", async () => {
    await handleVaultWrite({
      path: "Projects/cadens.md",
      content: "# Cadens\n\n## Pricing\nLe café du matin coûte 2 euros.",
    });
    await handleVaultWrite({ path: "Inbox/todo.md", content: "Penser au cafe" });
    const before = out(await handleVaultSearch({ query: "café" }));
    expect(before).toMatchObject({ method: "kv_index", index: "building", totalCount: 2 });
    expect(before.note).toMatch(/being built/);

    // The first search started the build in the background; let it finish.
    await vi.waitFor(async () => expect((await getVaultSearchEngine().status()).ready).toBe(true));
    const after = out(await handleVaultSearch({ query: "café" }));
    expect(after).toMatchObject({ method: "index", totalCount: 2 });
    expect(after.index).toBeUndefined();
    const top = after.results.find((r) => r.path === "Projects/cadens.md")!;
    expect(top).toMatchObject({ heading: "Pricing", provenance: "assistant" });
    expect(top.passage).toContain("café du matin");
    expect(top.matches[0]).toContain("café");
  });

  it("every write through the tools updates the index", async () => {
    await handleVaultWrite({ path: "Notes/a.md", content: "Alpha about gardening" });
    await buildIndex();
    await handleVaultWrite({ path: "Notes/b.md", content: "Beta about sailing" });
    expect(out(await handleVaultSearch({ query: "sailing" })).results.map((r) => r.path)).toEqual([
      "Notes/b.md",
    ]);

    await handleVaultAppend({ path: "Notes/a.md", content: "Also about beekeeping." });
    expect(
      out(await handleVaultSearch({ query: "beekeeping" })).results.map((r) => r.path)
    ).toEqual(["Notes/a.md"]);

    await handleVaultMove({ from: "Notes/b.md", to: "Archive/b.md" });
    expect(out(await handleVaultSearch({ query: "sailing" })).results.map((r) => r.path)).toEqual([
      "Archive/b.md",
    ]);

    await handleVaultDelete({ path: "Archive/b.md" });
    const gone = out(await handleVaultSearch({ query: "sailing" }));
    expect(gone).toMatchObject({ method: "index", totalCount: 0 });
  });

  it("MSR-06 — a note outside the caller's read zones is neither returned nor counted", async () => {
    await handleVaultWrite({ path: "Work/plan.md", content: "Zebra launch plan" });
    await handleVaultWrite({ path: "Private/diary.md", content: "Zebra secret diary" });
    await handleVaultWrite({
      path: "Agents/bot/x.md",
      content: "---\nagent: bot\n---\nZebra agent note",
    });
    await buildIndex();
    const meta: CallerMeta = {
      tokenId: "abcd1234",
      label: "laptop",
      profile: null,
      access: "read",
      writeAllowed: false,
      vaultRead: ["Work/"],
    } as CallerMeta;
    const r = await runWithCallerMeta(meta, () => handleVaultSearch({ query: "zebra" }));
    const o = out(r);
    expect(o).toMatchObject({ method: "index", totalCount: 1 });
    expect(o.results.map((x) => x.path)).toEqual(["Work/plan.md"]);
    const outside = out(
      await runWithCallerMeta(meta, () => handleVaultSearch({ query: "zebra", folder: "Private/" }))
    );
    expect(outside).toMatchObject({ totalCount: 0, results: [] });

    // The owner (no token) sees the agent note, flagged and framed as untrusted.
    const owner = await handleVaultSearch({ query: "zebra agent" });
    const agentHit = out(owner).results.find((x) => x.path === "Agents/bot/x.md");
    expect(agentHit?.agent).toBe(true);
    const framed = frameUntrustedResult("vault_search", owner);
    expect(framed.content[0]!.text).toContain("<untrusted_content");
  });
});

describe("vault_search on a GitHub vault (fake GitHub)", () => {
  const REPO = "owner/vault";
  let gh: FakeGitHub;

  beforeEach(() => {
    gh = new FakeGitHub();
    gh.addRepo(REPO);
    const files: Record<string, string> = {};
    // 40 notes before the target in tree order: the legacy fallback read 20.
    for (let i = 0; i < 40; i++)
      files[`A/${String(i).padStart(2, "0")}.md`] = `Filler note ${i} about teams.`;
    files["Projects/zeta.md"] = "# Zeta\nThe Belacom contract renews in March.";
    files["Raw/clip.md"] = "---\nprovenance: external\n---\nRaw clipping about quantum batteries.";
    files["image.png"] = "binary";
    gh.edit(REPO, files, "init");
    process.env.GITHUB_PAT = "test-pat";
    process.env.GITHUB_REPO = REPO;
    vi.stubGlobal("fetch", gh.fetch);
  });

  it("legacy fallback misses the note; the index finds it without any GitHub call at search time", async () => {
    const legacy = out(await handleVaultSearch({ query: "Belacom contract" }));
    expect(legacy).toMatchObject({ method: "tree_grep", index: "building" });
    expect(legacy.results.map((r) => r.path)).not.toContain("Projects/zeta.md");

    await vi.waitFor(async () => expect((await getVaultSearchEngine().status()).ready).toBe(true));
    // Every note was read once, by blob SHA; the PNG was not.
    const blobReads = gh.calls.filter((c) => c.path.includes("/git/blobs/"));
    expect(blobReads).toHaveLength(42);
    await getVaultSearchEngine().sync();

    const calls = gh.calls.length;
    const r = out(await handleVaultSearch({ query: "Belacom contract" }));
    expect(r.method).toBe("index");
    expect(r.results[0]!.path).toBe("Projects/zeta.md");
    // Raw/ is indexed, external notes keep their provenance.
    const raw = out(await handleVaultSearch({ query: "quantum batteries" }));
    expect(raw.results[0]).toMatchObject({ path: "Raw/clip.md", provenance: "external" });
    expect(gh.calls.length).toBe(calls);
  });

  it("MSR-02 — a note edited directly on GitHub is found after the SHA sync", async () => {
    await buildIndex();
    await getVaultSearchEngine().sync();
    gh.edit(REPO, {
      "Projects/zeta.md": "# Zeta\nThe Belacom contract was cancelled; we moved to Orano.",
      "A/00.md": null,
    });
    expect(out(await handleVaultSearch({ query: "Orano" })).totalCount).toBe(0);
    const report = await getVaultSearchEngine().sync();
    expect(report).toMatchObject({ changed: 1, removed: 1, complete: true });
    expect(out(await handleVaultSearch({ query: "Orano" })).results[0]!.path).toBe(
      "Projects/zeta.md"
    );
    expect(
      out(await handleVaultSearch({ query: "Filler note 0" })).results.map((r) => r.path)
    ).not.toContain("A/00.md");
  });

  it("writes through Doggybrain update the index on GitHub too", async () => {
    await buildIndex();
    await handleVaultWrite({ path: "Inbox/new.md", content: "A note about heliotropes." });
    const r = out(await handleVaultSearch({ query: "heliotropes" }));
    expect(r.results.map((x) => x.path)).toEqual(["Inbox/new.md"]);
  });

  it("the initial build pauses when the rate limit runs low and resumes from its cursor", async () => {
    let reads = 0;
    let lowQuotaSent = false;
    const realFetch = gh.fetch;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const res = await realFetch(input, init);
      if (!String(input).includes("/git/blobs/")) return res;
      reads++;
      if (reads >= 10 && !lowQuotaSent) {
        // Answer, but announce a nearly exhausted quota (reset already passed).
        lowQuotaSent = true;
        const headers = new Headers(res.headers);
        headers.set("x-ratelimit-remaining", "5");
        headers.set("x-ratelimit-reset", String(Math.floor(Date.now() / 1000) - 1));
        return new Response(await res.text(), { status: res.status, headers });
      }
      return res;
    });
    const e = getVaultSearchEngine();
    const p1 = await e.reindex(undefined, { budgetMs: 30_000 });
    expect(p1.finished).toBe(false);
    expect(p1.pausedUntil).toBeDefined();
    expect(p1.done).toBeLessThan(42);
    let p = p1;
    for (let i = 0; i < 10 && !p.finished; i++)
      p = await e.reindex(undefined, { budgetMs: 30_000 });
    expect(p).toMatchObject({ finished: true, total: 42, failed: 0 });
    // Each note read once, plus at most the batch cut short by the pause.
    expect(reads).toBeLessThanOrEqual(42 + 6);
    expect(out(await handleVaultSearch({ query: "Belacom" })).results[0]!.path).toBe(
      "Projects/zeta.md"
    );
  });
});
