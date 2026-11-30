/**
 * Memory spec v2 (MSR-01 / MSR-02): /api/admin/vault/reindex — status, and
 * a resumable full reindex started from the dashboard (browser session).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();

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
  getConfig: () => undefined,
}));

import { GET, POST } from "../../app/api/admin/vault/reindex/route";
import { kvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import { getVaultSearchEngine } from "@/connectors/vault/lib/select";
import { clearSearchIndexCache } from "@/connectors/vault/lib/search/lexical";

const ORIGIN = "https://kebab.test";

function req(method: string, body?: unknown, bearer = false): Request {
  return new Request(`${ORIGIN}/api/admin/vault/reindex`, {
    method,
    headers: bearer
      ? { "content-type": "application/json", host: "kebab.test", authorization: "Bearer x" }
      : {
          "content-type": "application/json",
          host: "kebab.test",
          "sec-fetch-site": "same-origin",
          origin: ORIGIN,
        },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  mem.reset();
  clearSearchIndexCache();
});

describe("/api/admin/vault/reindex", () => {
  it("GET reports an empty index; POST builds it; a second POST is idempotent", async () => {
    await kvVaultBackend.write("Notes/a.md", "Alpha about tapestry");
    await kvVaultBackend.write("Raw/b.md", "Beta about falconry");

    const s0 = await GET(req("GET"));
    expect(s0.status).toBe(200);
    expect(await s0.json()).toMatchObject({ ok: true, status: { state: "empty", ready: false } });

    const r1 = await POST(req("POST", {}));
    expect(r1.status).toBe(200);
    const b1 = (await r1.json()) as {
      progress: Record<string, unknown>;
      status: Record<string, unknown>;
    };
    expect(b1.progress).toMatchObject({ finished: true, total: 2, done: 2, failed: 0 });
    expect(b1.status).toMatchObject({ state: "ready", ready: true, notes: 2 });
    const hits = await getVaultSearchEngine().search("falconry", { k: 5 });
    expect(hits.hits.map((h) => h.path)).toEqual(["Raw/b.md"]);

    const r2 = await POST(req("POST", { restart: true }));
    expect(((await r2.json()) as { status: { notes: number } }).status.notes).toBe(2);
  });

  it("POST refuses an app key (browser session only)", async () => {
    const res = await POST(req("POST", {}, true));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "browser_session_required" });
    expect(mem.map.has("vsearch:meta")).toBe(false);
  });
});
