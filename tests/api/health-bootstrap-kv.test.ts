/**
 * AI clients (2026-11) — /api/health on an instance set up through /welcome:
 * no MCP_AUTH_TOKEN, the token lives in KV (the "bootstrap"). A cold lambda
 * has nothing in memory yet; health must still say `active`, read only
 * (nothing rehydrated, nothing reset), and never show the token.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { GET } from "@/../app/api/health/route";
import {
  __resetFirstRunForTestsAsync,
  getBootstrapAuthToken,
  hasPersistedBootstrap,
} from "@/core/first-run";
import { flushKVWrites, getKVStore, resetKVStoreCache } from "@/core/kv-store";

const TOKEN = "f".repeat(64);
let tmp: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-health-boot-"));
  vi.stubEnv("MYMCP_KV_PATH", path.join(tmp, "kv.json"));
  vi.stubEnv("MCP_AUTH_TOKEN", "");
  vi.stubEnv("VERCEL", "");
  for (const k of [
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "KV_REST_API_URL",
    "KV_REST_API_TOKEN",
  ]) {
    vi.stubEnv(k, "");
  }
  resetKVStoreCache();
  await __resetFirstRunForTestsAsync();
  await flushKVWrites();
});

afterEach(async () => {
  await __resetFirstRunForTestsAsync();
  await flushKVWrites();
  vi.unstubAllEnvs();
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe("/api/health — bootstrap token only in KV", () => {
  it("pending when nothing is persisted", async () => {
    const body = await (await GET(new Request("http://localhost/api/health"))).json();
    expect(body.bootstrap).toEqual({ state: "pending" });
  });

  it("active when the bootstrap is in KV, without rehydrating or leaking it", async () => {
    await getKVStore().set(
      "mymcp:firstrun:bootstrap",
      JSON.stringify({ claimId: "c".repeat(32), token: TOKEN, createdAt: Date.now() - 86_400_000 })
    );
    expect(await hasPersistedBootstrap()).toBe(true);
    const res = await GET(new Request("http://localhost/api/health"));
    const body = await res.json();
    expect(body.bootstrap).toEqual({ state: "active" });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
    // Read only: the lambda's auth cache was not filled by a public probe.
    expect(getBootstrapAuthToken()).toBeNull();
  });
});
