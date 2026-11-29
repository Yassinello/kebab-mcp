/**
 * PRP-06 — composed profiles on the device entry: the setter, its
 * validation, preservation by the other writers, and the caller meta the
 * transport hands to my_context.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { contextKV } from "../helpers/memory-kv";

const envVars: Record<string, string> = {};

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => contextKV.kv,
  getCurrentTenantId: () => null,
}));

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  // One namespace for the test: root and context are the same store.
  getKVStore: () => contextKV.kv,
}));

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (key: string) => envVars[key],
}));

vi.mock("@/core/first-run", () => ({ getBootstrapAuthToken: () => null }));

import {
  DEVICE_PROFILES_MAX,
  setDeviceLabel,
  setDeviceProfile,
  setDeviceProfiles,
  setDeviceTools,
} from "@/core/devices";
import { resolveCallerMeta } from "@/core/token-scope";

const ID = "abcd1234";
const entry = () => JSON.parse(contextKV.map.get(`devices:${ID}`)!) as Record<string, unknown>;

beforeEach(() => {
  contextKV.reset();
  contextKV.map.set(
    `devices:${ID}`,
    JSON.stringify({ label: "Laptop", createdAt: "2026-11-01T00:00:00Z", profile: "work" })
  );
});

describe("PRP-06 — device profiles", () => {
  it("PRP-06 — the setter keeps the order, normalizes, dedups, clears with null or []", async () => {
    await setDeviceProfiles(ID, ["Work", "perso", "work", "default"]);
    expect(entry().profiles).toEqual(["work", "perso", "default"]);
    // The single profile is untouched: it applies again once the list is cleared.
    expect(entry().profile).toBe("work");
    await setDeviceProfiles(ID, []);
    expect(entry().profiles).toBeUndefined();
    await setDeviceProfiles(ID, ["perso"]);
    await setDeviceProfiles(ID, null);
    expect(entry().profiles).toBeUndefined();
  });

  it("PRP-06 — at most 5 valid names", async () => {
    expect(DEVICE_PROFILES_MAX).toBe(5);
    await expect(setDeviceProfiles(ID, ["a", "b", "c", "d", "e", "f"])).rejects.toThrow(
      /at most 5/
    );
    await expect(setDeviceProfiles(ID, ["Not valid!"])).rejects.toThrow(/Invalid profile name/);
    expect(entry().profiles).toBeUndefined();
  });

  it("PRP-06 — preserved by the other writers", async () => {
    await setDeviceProfiles(ID, ["perso", "work"]);
    await setDeviceLabel(ID, "Desk");
    await setDeviceTools(ID, ["my_context"]);
    await setDeviceProfile(ID, "perso");
    expect(entry()).toMatchObject({ label: "Desk", profiles: ["perso", "work"], profile: "perso" });
  });

  it("PRP-06 — the caller meta carries the ordered list to my_context", async () => {
    await setDeviceProfiles(ID, ["perso", "work"]);
    const meta = await resolveCallerMeta(ID);
    expect(meta.profiles).toEqual(["perso", "work"]);
    expect(meta.profile).toBe("work");
  });
});
