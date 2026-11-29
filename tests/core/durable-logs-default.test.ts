/**
 * AI clients (2026-11) — technical logs are durable by default when an
 * external KV (Upstash) is configured; `KEBAB_DURABLE_LOGS=false` turns
 * them off explicitly (src/core/logging.ts `durableLogsEnabled`).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { durableLogsEnabled } from "@/core/logging";

afterEach(() => {
  vi.unstubAllEnvs();
});

function upstash(on: boolean): void {
  for (const k of [
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "KV_REST_API_URL",
    "KV_REST_API_TOKEN",
  ]) {
    vi.stubEnv(k, "");
  }
  if (on) {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "t");
  }
}

describe("durable logs default", () => {
  it("unset + Upstash configured → on", () => {
    upstash(true);
    vi.stubEnv("KEBAB_DURABLE_LOGS", "");
    vi.stubEnv("MYMCP_DURABLE_LOGS", "");
    expect(durableLogsEnabled()).toBe(true);
  });

  it("unset + no external KV → off (one process: memory is enough)", () => {
    upstash(false);
    vi.stubEnv("KEBAB_DURABLE_LOGS", "");
    vi.stubEnv("MYMCP_DURABLE_LOGS", "");
    expect(durableLogsEnabled()).toBe(false);
  });

  it("KEBAB_DURABLE_LOGS=false wins over Upstash; true / 1 force it on", () => {
    upstash(true);
    vi.stubEnv("KEBAB_DURABLE_LOGS", "false");
    expect(durableLogsEnabled()).toBe(false);
    vi.stubEnv("KEBAB_DURABLE_LOGS", "0");
    expect(durableLogsEnabled()).toBe(false);
    upstash(false);
    vi.stubEnv("KEBAB_DURABLE_LOGS", "true");
    expect(durableLogsEnabled()).toBe(true);
    vi.stubEnv("KEBAB_DURABLE_LOGS", "1");
    expect(durableLogsEnabled()).toBe(true);
  });

  it("documented in .env.example", async () => {
    const { readFileSync } = await import("node:fs");
    const env = readFileSync(".env.example", "utf8");
    expect(env).toMatch(/Default: ON when an external KV \(Upstash/);
    expect(env).toMatch(/^# KEBAB_DURABLE_LOGS=false$/m);
  });
});
