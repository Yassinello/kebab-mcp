/**
 * Personal brain CDC §7.7 — non-regression for OAuth clients (written BEFORE
 * the `assist` level): an existing client keeps its level, a re-consent
 * applies the level the owner chose, and a decision without a valid level
 * fails closed to read.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

async function freshKv(): Promise<void> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-pb-oauth-"));
  vi.stubEnv("MYMCP_KV_PATH", path.join(tmp, "kv.json"));
  const { resetKVStoreCache } = await import("@/core/kv-store");
  resetKVStoreCache();
}

describe("personal brain §7.7 — existing OAuth client", () => {
  beforeEach(async () => {
    await freshKv();
  });

  it.each(["read", "memory", "full"] as const)("keeps its %s level", async (access) => {
    const { createOAuthDevice, findOAuthDeviceByClientId, getDeviceAccessLevelFrom } =
      await import("@/core/devices");
    const { getKVStore } = await import("@/core/kv-store");
    await createOAuthDevice({
      id: "0a0a0a0a",
      label: "Claude",
      clientId: "kc_claude",
      clientName: "Claude",
      connectors: null,
      skillTags: null,
      profile: null,
      access,
    });
    expect((await findOAuthDeviceByClientId("kc_claude"))?.access).toBe(access);
    expect(await getDeviceAccessLevelFrom("0a0a0a0a", getKVStore())).toBe(access);
  });

  it("a re-consent updates the same device with the chosen level", async () => {
    const { createOAuthDevice, applyOAuthConsent, findOAuthDeviceByClientId } =
      await import("@/core/devices");
    await createOAuthDevice({
      id: "0b0b0b0b",
      label: "Claude",
      clientId: "kc_claude",
      clientName: "Claude",
      connectors: ["vault"],
      skillTags: null,
      profile: null,
      access: "read",
    });
    const id = await applyOAuthConsent({
      fallbackId: "0c0c0c0c",
      label: "Claude",
      clientId: "kc_claude",
      clientName: "Claude",
      skillTags: null,
      profile: null,
      access: "memory",
    });
    expect(id).toBe("0b0b0b0b");
    const device = await findOAuthDeviceByClientId("kc_claude");
    expect(device).toMatchObject({ access: "memory", connectors: ["vault"] });
  });

  it("an invalid level on creation fails closed to read", async () => {
    const { createOAuthDevice, findOAuthDeviceByClientId } = await import("@/core/devices");
    await createOAuthDevice({
      id: "0d0d0d0d",
      label: "Claude",
      clientId: "kc_other",
      clientName: "Claude",
      connectors: null,
      skillTags: null,
      profile: null,
      access: "everything" as unknown as "read",
    });
    expect((await findOAuthDeviceByClientId("kc_other"))?.access).toBe("read");
  });
});
