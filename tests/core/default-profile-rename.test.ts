/**
 * The default profile is named "Chief of Staff" (owner decision, v0.1.36).
 * New instances get it; an instance whose `default` still has the old
 * built-in name ("Assistant") reads and stores it as "Chief of Staff", once
 * and idempotently; a name the owner chose is never touched; the id stays
 * `default`.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => mem.kv,
  getTenantKVStore: () => mem.kv,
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

vi.mock("@/core/first-run", () => ({
  getBootstrapAuthToken: () => null,
  isClaimer: async () => false,
}));

import {
  getBrainProfile,
  listBrainProfiles,
  parseBrainProfile,
  synthesizedDefaultProfile,
  updateBrainProfile,
} from "@/core/brain-profiles";
import {
  renameLegacyDefaultProfile,
  runBrainProfilesMigration,
} from "@/core/brain-profiles-migration";
import {
  DEFAULT_PROFILE_NAME,
  LEGACY_DEFAULT_PROFILE_NAME,
  defaultProfileName,
} from "@/core/default-profile-name";

const KEY = "brainprofile:default";

function storeDefault(fields: Record<string, unknown>): string {
  const raw = JSON.stringify({ ...synthesizedDefaultProfile(), origin: "builtin", ...fields });
  mem.map.set(KEY, raw);
  return raw;
}

function stored(): Record<string, unknown> {
  return JSON.parse(mem.map.get(KEY) ?? "null") as Record<string, unknown>;
}

beforeEach(() => {
  mem.reset();
});

describe("default profile name", () => {
  it("is Chief of Staff on a new instance (synthesized), id `default`", async () => {
    expect(DEFAULT_PROFILE_NAME).toBe("Chief of Staff");
    const d = await getBrainProfile("default");
    expect(d).toMatchObject({ id: "default", name: "Chief of Staff" });
    expect((await listBrainProfiles())[0]).toMatchObject({ id: "default", name: "Chief of Staff" });
  });

  it("reads a stored `default` still named Assistant as Chief of Staff, keeping everything else", async () => {
    storeDefault({ name: LEGACY_DEFAULT_PROFILE_NAME, role: "my right hand", mode: "assist" });
    const d = await getBrainProfile("default");
    expect(d).toMatchObject({ name: "Chief of Staff", role: "my right hand", mode: "assist" });
    // Only `default` is renamed: another profile named Assistant keeps its name.
    const other = parseBrainProfile(
      JSON.stringify({ ...synthesizedDefaultProfile(), id: "helper", name: "Assistant" }),
      "helper"
    );
    expect(other?.name).toBe("Assistant");
  });

  it("never overwrites a name the owner chose", async () => {
    const raw = storeDefault({ name: "Captain" });
    expect((await getBrainProfile("default"))?.name).toBe("Captain");
    expect(await renameLegacyDefaultProfile()).toBe(false);
    expect(mem.map.get(KEY)).toBe(raw);
    expect(defaultProfileName("Captain")).toBe("Captain");
  });

  it("the migration pass stores the new name once; a second pass changes nothing", async () => {
    storeDefault({ name: LEGACY_DEFAULT_PROFILE_NAME, role: "ops" });
    await runBrainProfilesMigration();
    const after = mem.map.get(KEY);
    expect(stored()).toMatchObject({ id: "default", name: "Chief of Staff", role: "ops" });
    await runBrainProfilesMigration();
    expect(mem.map.get(KEY)).toBe(after);
    expect(await renameLegacyDefaultProfile()).toBe(false);
  });

  it("renames only the record as read (compare-and-set), and leaves an unreadable one alone", async () => {
    mem.map.set(KEY, "{not json");
    expect(await renameLegacyDefaultProfile()).toBe(false);
    expect(mem.map.get(KEY)).toBe("{not json");
    mem.map.delete(KEY);
    // Nothing stored: nothing written (the synthesized default already has the new name).
    expect(await renameLegacyDefaultProfile()).toBe(false);
    expect(mem.map.has(KEY)).toBe(false);
  });

  it("an edit of the legacy-named `default` stores the new name", async () => {
    storeDefault({ name: LEGACY_DEFAULT_PROFILE_NAME });
    await updateBrainProfile("default", { role: "runs my week" });
    expect(stored()).toMatchObject({ name: "Chief of Staff", role: "runs my week" });
  });
});
