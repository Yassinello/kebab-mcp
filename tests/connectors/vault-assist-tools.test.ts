/**
 * AGT-08 — the vault tools and resources for an `assist` caller, on the KV
 * vault backend (in-memory KV): writes in the zone marked `agent:`,
 * `provenance: external` kept by save_article, agent notes framed on read,
 * the vaultWrites budget (root namespace, fail closed), and `my_context` in
 * vault mode still served whatever the caller's read folders.
 *
 * Also the A1 risk on redirects: save_article refuses a reader result whose
 * reported source is this instance; the browser refuses a landing page of
 * this instance.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeMemoryKV } from "@/connectors/vault/lib/__tests__/memory-kv";

const vaultKv = { current: makeMemoryKV() };
const rootStore = new Map<string, string>();
let rootFails = false;

vi.mock("@/core/request-context", async () => {
  const actual =
    await vi.importActual<typeof import("@/core/request-context")>("@/core/request-context");
  return { ...actual, getContextKVStore: () => vaultKv.current };
});

vi.mock("@/core/kv-store", async () => {
  const actual = await vi.importActual<typeof import("@/core/kv-store")>("@/core/kv-store");
  const kv = {
    kind: "filesystem" as const,
    get: async (k: string) => {
      if (rootFails) throw new Error("kv down");
      return rootStore.get(k) ?? null;
    },
    set: async (k: string, v: string) => {
      if (rootFails) throw new Error("kv down");
      rootStore.set(k, v);
    },
    delete: async (k: string) => {
      rootStore.delete(k);
    },
    list: async () => [...rootStore.keys()],
    incr: async (k: string) => {
      if (rootFails) throw new Error("kv down");
      const n = Number(rootStore.get(k) ?? "0") + 1;
      rootStore.set(k, String(n));
      return n;
    },
  };
  return { ...actual, getKVStore: () => kv };
});

vi.mock("@/core/config", async (orig) => ({
  ...(await orig<typeof import("@/core/config")>()),
  getInstanceConfigAsync: async () => ({
    displayName: "x",
    timezone: "UTC",
    locale: "en",
    contextPath: "System/context.md",
  }),
}));

vi.mock("@/core/profiles", async (orig) => ({
  ...(await orig<typeof import("@/core/profiles")>()),
  getDefaultProfileMode: async () => "vault" as const,
}));

import { runWithCallerMeta, type CallerMeta } from "@/core/token-scope";
import { handleVaultWrite } from "@/connectors/vault/tools/vault-write";
import { handleVaultRead } from "@/connectors/vault/tools/vault-read";
import { handleVaultAppend } from "@/connectors/vault/tools/vault-append";
import { handleVaultBatchRead } from "@/connectors/vault/tools/vault-batch-read";
import { handleSaveArticle, reportedSourceUrl } from "@/connectors/vault/tools/save-article";
import { vaultResources } from "@/connectors/vault/resources";
import { kvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import { handleMyContext } from "@/connectors/context/tools/my-context";
import { frameUntrustedResult } from "@/core/untrusted-content";
import { budgetKey } from "@/core/budgets";
import { assertLandedOutsideInstance } from "@/connectors/browser/lib/browserbase";

const AGENT: CallerMeta = {
  tokenId: "abcd1234",
  label: "Chief of staff",
  profile: null,
  access: "assist",
  writeAllowed: false,
  deviceId: "dev_toolsuite",
  vaultWrite: ["Agents/cos/"],
  vaultRead: ["Agents/cos/", "Projects/"],
};

const LAPTOP: CallerMeta = {
  tokenId: "beef5678",
  label: "Laptop",
  profile: null,
  access: "full",
  writeAllowed: true,
};

function asAgent<T>(fn: () => Promise<T>, meta: CallerMeta = AGENT): Promise<T> {
  return runWithCallerMeta(meta, fn);
}

function stored(path: string): string {
  const raw = vaultKv.current.store.get(`vault:note:${path}`);
  return raw ? (JSON.parse(raw) as { content: string }).content : "";
}

const ENV_KEYS = ["GITHUB_PAT", "GITHUB_REPO", "KEBAB_VAULT_BACKEND", "KEBAB_PUBLIC_URL"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  vaultKv.current = makeMemoryKV();
  rootStore.clear();
  rootFails = false;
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
  vi.restoreAllMocks();
});

describe("AGT-08 — vault tools of an assist device", () => {
  it("AGT-08 — vault_write in the zone is marked agent:, refused outside", async () => {
    await asAgent(() =>
      handleVaultWrite({ path: "Agents/cos/brief", content: "hello", frontmatter: { tags: ["a"] } })
    );
    const note = stored("Agents/cos/brief.md");
    expect(note).toMatch(/^---\n/);
    expect(note).toContain("agent: Chief of staff");
    expect(note).toContain("provenance: assistant");
    expect(note).toContain("tags:");
    await expect(
      asAgent(() => handleVaultWrite({ path: "Notes/x.md", content: "x" }))
    ).rejects.toThrow(/outside this client's vault folders/);
    await expect(
      asAgent(() => handleVaultWrite({ path: "Memory/x.md", content: "x" }))
    ).rejects.toThrow();
  });

  it("AGT-08 — vault_append keeps the agent mark on every write", async () => {
    await kvVaultBackend.write("Agents/cos/log.md", "---\nprovenance: user\n---\n\nowner text");
    await asAgent(() => handleVaultAppend({ path: "Agents/cos/log.md", content: "agent text" }));
    const note = stored("Agents/cos/log.md");
    expect(note).toContain("agent: Chief of staff");
    expect(note).toContain("provenance: assistant");
    expect(note).toContain("owner text");
    expect(note).toContain("agent text");
  });

  it("AGT-08 — save_article in the zone keeps provenance: external and gets agent:", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("Title: An article\nURL Source: https://news.example/a\n\nBody", {
          status: 200,
        })
    );
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await asAgent(() =>
      handleSaveArticle({ url: "https://news.example/a", folder: "Agents/cos/reading" })
    );
    const path = [...vaultKv.current.store.keys()]
      .find((k) => k.startsWith("vault:note:Agents/cos/reading/"))!
      .slice("vault:note:".length);
    const note = stored(path);
    expect(note).toContain("provenance: external");
    expect(note).toContain("agent: Chief of staff");
    // The default folder (Veille/) is outside the zone.
    await expect(
      asAgent(() => handleSaveArticle({ url: "https://news.example/a" }))
    ).rejects.toThrow(/outside/);
  });

  it("AGT-08 — a note carrying agent: is framed as untrusted when read back", async () => {
    await asAgent(() => handleVaultWrite({ path: "Agents/cos/plan.md", content: "Do X." }));
    await kvVaultBackend.write("Notes/mine.md", "---\nprovenance: user\n---\n\nmine");
    const framed = frameUntrustedResult(
      "vault_read",
      await asAgent(() => handleVaultRead({ path: "Agents/cos/plan.md" }), LAPTOP)
    );
    expect(framed.content[0]!.type === "text" && framed.content[0]!.text).toMatch(
      /<untrusted_content source="vault_read">/
    );
    const batch = frameUntrustedResult(
      "vault_batch_read",
      await asAgent(() => handleVaultBatchRead({ paths: ["Agents/cos/plan.md"] }), LAPTOP)
    );
    expect(JSON.stringify(batch)).toContain("untrusted_content");
    const plain = frameUntrustedResult(
      "vault_read",
      await asAgent(() => handleVaultRead({ path: "Notes/mine.md" }), LAPTOP)
    );
    expect(JSON.stringify(plain)).not.toContain("untrusted_content");
    // vault:// read, by explicit path.
    const res = await asAgent(() => vaultResources.read("vault://Agents/cos/plan.md"), LAPTOP);
    expect(res.text).toContain("<untrusted_content");
    const listed = await asAgent(() => vaultResources.list(), LAPTOP);
    expect(listed.map((r) => r.uri)).toEqual(["vault://Notes/mine.md"]);
  });

  it("AGT-08 — read folders: vault_read outside them is refused", async () => {
    await kvVaultBackend.write("Notes/private.md", "secret");
    await expect(asAgent(() => handleVaultRead({ path: "Notes/private.md" }))).rejects.toThrow(
      /outside/
    );
    await expect(asAgent(() => vaultResources.read("vault://Notes/private.md"))).rejects.toThrow(
      /outside/
    );
  });

  it("AGT-08 — the vaultWrites budget: root-namespace counter, ceiling, KV error refuses", async () => {
    const meta = { ...AGENT, budgets: { vaultWrites: 2 } };
    await asAgent(() => handleVaultWrite({ path: "Agents/cos/1.md", content: "x" }), meta);
    await asAgent(() => handleVaultWrite({ path: "Agents/cos/2.md", content: "x" }), meta);
    expect(rootStore.get(budgetKey("dev_toolsuite", "vaultWrites"))).toBe("2");
    await expect(
      asAgent(() => handleVaultWrite({ path: "Agents/cos/3.md", content: "x" }), meta)
    ).rejects.toThrow(/daily budget of vault writes/);
    expect(stored("Agents/cos/3.md")).toBe("");

    rootStore.clear();
    rootFails = true;
    await expect(
      asAgent(() => handleVaultWrite({ path: "Agents/cos/4.md", content: "x" }))
    ).rejects.toThrow(/cannot be checked/);
    expect(stored("Agents/cos/4.md")).toBe("");
    // Other levels never touch the budget, even with the KV down.
    await asAgent(() => handleVaultWrite({ path: "Notes/n.md", content: "x" }), LAPTOP);
    expect(stored("Notes/n.md")).toContain("x");
  });

  it("AGT-08 — my_context in vault mode is still served to an assist device outside System/", async () => {
    await kvVaultBackend.write("System/context.md", "# Me\nI am the owner.");
    const out = await asAgent(() => handleMyContext());
    expect(out.content[0]!.type === "text" && out.content[0]!.text).toBe("# Me\nI am the owner.");
    // …while the same note is outside its read folders for the vault tools.
    await expect(asAgent(() => handleVaultRead({ path: "System/context.md" }))).rejects.toThrow(
      /outside/
    );
  });
});

describe("AGT-05 follow-up — redirects the code can see", () => {
  it("AGT-14 — save_article reads the source the reader reports", () => {
    expect(reportedSourceUrl("Title: x\nURL Source: https://a.example/p\n\nbody")).toBe(
      "https://a.example/p"
    );
    expect(reportedSourceUrl("no header")).toBeNull();
  });

  it("AGT-14 — save_article saves nothing when the reader landed on this instance", async () => {
    process.env.KEBAB_PUBLIC_URL = "https://house.example.com";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Title: Approve\nURL Source: https://house.example.com/approve/x\n\nApprove?", {
        status: 200,
      })
    );
    await expect(
      handleSaveArticle({ url: "https://short.example/redirect", folder: "Inbox" })
    ).rejects.toThrow(/redirects to this Kebab House instance/);
    expect([...vaultKv.current.store.keys()].some((k) => k.startsWith("vault:note:"))).toBe(false);
  });

  it("AGT-14 — the browser refuses a landing page of this instance, and records its hostname", () => {
    process.env.KEBAB_PUBLIC_URL = "https://house.example.com";
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(() => assertLandedOutsideInstance("https://house.example.com/approve/x?sig=1")).toThrow(
      /redirected to this Kebab House instance/
    );
    expect(() => assertLandedOutsideInstance("https://elsewhere.example/a")).not.toThrow();
    expect(() => assertLandedOutsideInstance("about:blank")).not.toThrow();
    runWithCallerMeta(AGENT, () => assertLandedOutsideInstance("https://landed.example/p?q=1"));
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
      "[Kebab MCP] egress dev_toolsuite landed.example",
    ]);
  });
});
