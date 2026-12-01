/**
 * D-02 (audit v0.1.32): one configuration source. Dashboard saves land in
 * the KV (the filesystem KV of a local / Docker instance here), never in
 * `.env` nor `process.env`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { saveOwnerCredentials, isRuntimeSavableKey } from "@/core/credential-save";
import { getKVStore, resetKVStoreCache } from "@/core/kv-store";
import { clearStorageModeCache } from "@/core/storage-mode";
import {
  getHydratedCredentialSnapshot,
  hydrateCredentialsFromKV,
  resetHydrationFlag,
} from "@/core/credential-store";
import { saveDashboardCredentials } from "@/connectors/vault/lib/search/credentials";
import { getEnvStore } from "@/core/env-store";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cred-save-test-"));
  vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
  vi.stubEnv("MYMCP_KV_PATH", path.join(tmpDir, "data", "kv.json"));
  for (const k of [
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "KV_REST_API_URL",
    "KV_REST_API_TOKEN",
    "VERCEL",
    "VERCEL_TOKEN",
    "VERCEL_PROJECT_ID",
    "D02_TEST_KEY",
    "MCP_AUTH_TOKEN",
    "KEBAB_APPROVAL_MODE",
    "KEBAB_WEBHOOK_ALLOW_UNSIGNED",
    "SLACK_BOT_TOKEN",
  ]) {
    vi.stubEnv(k, "");
    delete process.env[k];
  }
  resetKVStoreCache();
  clearStorageModeCache();
  resetHydrationFlag();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetKVStoreCache();
  clearStorageModeCache();
  resetHydrationFlag();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

async function envFileExists(): Promise<boolean> {
  return fs
    .access(path.join(tmpDir, ".env"))
    .then(() => true)
    .catch(() => false);
}

describe("saveOwnerCredentials (D-02)", () => {
  it("file mode: writes cred:<KEY> to the filesystem KV, never .env nor process.env", async () => {
    const res = await saveOwnerCredentials({ D02_TEST_KEY: "value-1" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.backend).toBe("filesystem");
    expect(await getKVStore().get("cred:D02_TEST_KEY")).toBe("value-1");
    expect(process.env.D02_TEST_KEY).toBeUndefined();
    expect(await envFileExists()).toBe(false);
  });

  it("refuses the instance's own keys and the KV location", async () => {
    const own = await saveOwnerCredentials({ MCP_AUTH_TOKEN: "x".repeat(40) });
    expect(own).toMatchObject({ ok: false, status: 400, error: "boot_only" });
    const kv = await saveOwnerCredentials({ UPSTASH_REDIS_REST_URL: "https://x.upstash.io" });
    expect(kv).toMatchObject({ ok: false, status: 422, error: "boot_only" });
    expect(await getKVStore().get("cred:MCP_AUTH_TOKEN")).toBeNull();
    expect(isRuntimeSavableKey("SLACK_BOT_TOKEN")).toBe(true);
    expect(isRuntimeSavableKey("ADMIN_AUTH_TOKEN")).toBe(false);
  });

  it("on Vercel without a KV nor the Vercel API: refuses (static), writes nothing", async () => {
    vi.stubEnv("VERCEL", "1");
    clearStorageModeCache();
    const res = await saveOwnerCredentials({ D02_TEST_KEY: "v" });
    expect(res).toMatchObject({ ok: false, status: 422, error: "static" });
    expect(await envFileExists()).toBe(false);
  });
});

describe("security settings come from the environment only (2026-12 review)", () => {
  it("a dashboard save refuses them on the KV path", async () => {
    const res = await saveOwnerCredentials({ KEBAB_WEBHOOK_ALLOW_UNSIGNED: "1" });
    expect(res).toMatchObject({ ok: false, status: 422, error: "boot_only" });
    expect(await getKVStore().get("cred:KEBAB_WEBHOOK_ALLOW_UNSIGNED")).toBeNull();
    expect(isRuntimeSavableKey("KEBAB_APPROVAL_MODE")).toBe(false);
    expect(isRuntimeSavableKey("CRON_SECRET")).toBe(false);
  });

  it("hydration ignores them when the store holds them anyway", async () => {
    const kv = getKVStore();
    await kv.set("cred:KEBAB_APPROVAL_MODE", "confirm");
    await kv.set("cred:KEBAB_WEBHOOK_ALLOW_UNSIGNED", "1");
    await kv.set("cred:SLACK_BOT_TOKEN", "xoxb-test");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await hydrateCredentialsFromKV();
    const snap = getHydratedCredentialSnapshot();
    expect(snap.SLACK_BOT_TOKEN).toBe("xoxb-test");
    expect(snap.KEBAB_APPROVAL_MODE).toBeUndefined();
    expect(snap.KEBAB_WEBHOOK_ALLOW_UNSIGNED).toBeUndefined();
  });
});

describe("saveDashboardCredentials goes through saveOwnerCredentials (2026-12 review)", () => {
  it("refuses what the owner write path refuses", async () => {
    expect(await saveDashboardCredentials({ MCP_AUTH_TOKEN: "x".repeat(40) })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(await saveDashboardCredentials({ KEBAB_APPROVAL_MODE: "confirm" })).toMatchObject({
      ok: false,
      status: 422,
    });
    expect(await getKVStore().get("cred:MCP_AUTH_TOKEN")).toBeNull();
    expect(await getKVStore().get("cred:KEBAB_APPROVAL_MODE")).toBeNull();
  });

  it("saves an ordinary key to the KV, never .env", async () => {
    const res = await saveDashboardCredentials({ D02_TEST_KEY: "v" });
    expect(res).toEqual({ ok: true, storage: "file" });
    expect(await getKVStore().get("cred:D02_TEST_KEY")).toBe("v");
    expect(await envFileExists()).toBe(false);
  });
});

describe("FilesystemEnvStore.write (D-02)", () => {
  it("routes ordinary keys to the KV; only the legacy device list touches .env", async () => {
    const store = getEnvStore();
    expect(store.kind).toBe("filesystem");
    await store.write({ D02_TEST_KEY: "from-env-store" });
    expect(await getKVStore().get("cred:D02_TEST_KEY")).toBe("from-env-store");
    expect(process.env.D02_TEST_KEY).toBeUndefined();
    expect(await envFileExists()).toBe(false);

    await store.write({ MCP_AUTH_TOKEN: "legacy-a,legacy-b" });
    const env = await fs.readFile(path.join(tmpDir, ".env"), "utf-8");
    expect(env).toContain("MCP_AUTH_TOKEN=legacy-a,legacy-b");
    // No fixed-name temp file is left behind.
    const left = await fs.readdir(tmpDir);
    expect(left.filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});
