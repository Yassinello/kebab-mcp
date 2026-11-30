/**
 * "Take your brain to go" / "Bring your brain" routes: the summary, the
 * download (browser session only, passphrase checked), and the import
 * actions (browser session only, errors as plain messages).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();
const config: Record<string, string> = {};

vi.mock("@/core/auth", async (orig) => ({
  ...(await orig<typeof import("@/core/auth")>()),
  checkAdminAuth: async () => null,
}));
vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => mem.kv,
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

import { GET as exportGET, POST as exportPOST } from "../../app/api/admin/brain/export/route";
import { GET as importGET, POST as importPOST } from "../../app/api/admin/brain/import/route";
import { __resetVaultStorageSnapshotForTests } from "@/core/vault-storage";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const ORIGIN = "https://kebab.test";

function req(path: string, method: string, body?: unknown, browser = true): Request {
  return new Request(`${ORIGIN}${path}`, {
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

beforeEach(() => {
  mem.reset();
  for (const k of Object.keys(config)) delete config[k];
  __resetVaultStorageSnapshotForTests();
});

describe("/api/admin/brain/export", () => {
  it("GET counts what the file would hold, and names secrets without their values", async () => {
    await mem.kv.set("settings:displayName", "Alex");
    await mem.kv.set("cred:NOTION_API_KEY", "secret_notion_value");
    const res = await exportGET(req("/api/admin/brain/export", "GET"));
    const data = (await res.json()) as Json;
    expect(res.status).toBe(200);
    expect(data.summary.counts.settings).toBe(1);
    expect(data.summary.secretNames).toContain("NOTION_API_KEY");
    expect(JSON.stringify(data)).not.toContain("secret_notion_value");
  });

  it("POST streams a .dbrain file; refused with an app key in a header", async () => {
    await mem.kv.set("settings:displayName", "Alex");
    const denied = await exportPOST(
      req("/api/admin/brain/export", "POST", { notes: "include" }, false)
    );
    expect(denied.status).toBe(403);

    const res = await exportPOST(req("/api/admin/brain/export", "POST", { notes: "include" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/doggybrain-\d{4}-\d{2}-\d{2}\.dbrain/);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const manifest = JSON.parse(strFromU8(files["manifest.json"]!)) as Json;
    expect(manifest.format).toBe("doggybrain-brain");
  });

  it("POST with secrets needs a passphrase of 10 characters at least", async () => {
    const res = await exportPOST(
      req("/api/admin/brain/export", "POST", {
        notes: "include",
        includeSecrets: true,
        passphrase: "short",
      })
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).error).toBe("weak_passphrase");
  });
});

describe("/api/admin/brain/import", () => {
  it("refuses writes without the browser session", async () => {
    const res = await importPOST(
      req("/api/admin/brain/import", "POST", { action: "cancel" }, false)
    );
    expect(res.status).toBe(403);
  });

  it("explains a file that is not a brain, or made by a newer version", async () => {
    const r1 = await importPOST(
      req("/api/admin/brain/import", "POST", { action: "inspect", manifest: { format: "zip" } })
    );
    expect(r1.status).toBe(400);
    expect(((await r1.json()) as Json).error).toBe("not_brain");
    const r2 = await importPOST(
      req("/api/admin/brain/import", "POST", {
        action: "inspect",
        manifest: { format: "doggybrain-brain", version: 9 },
      })
    );
    expect(((await r2.json()) as Json).message).toMatch(/newer Doggybrain/);
  });

  it("GET shows no job and the storage in use; an apply without a job is refused", async () => {
    const res = await importGET(req("/api/admin/brain/import", "GET"));
    const data = (await res.json()) as Json;
    expect(data).toMatchObject({ ok: true, job: null, storage: "kv", reconnect: [] });
    const apply = await importPOST(
      req("/api/admin/brain/import", "POST", {
        action: "apply",
        path: "brain/about.json",
        content: "{}",
      })
    );
    expect(apply.status).toBe(400);
    expect(((await apply.json()) as Json).error).toBe("no_job");
  });
});
