/**
 * Profiles v3 (PRF-11) — the profiles the OAuth consent page offers
 * (app/oauth/authorize/consent-profiles.ts): read from the `brainprofile:`
 * records (spec §1.2), `default` first and synthesized when missing,
 * malformed records skipped; the profile of an existing OAuth device.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getKVStore, resetKVStoreCache, flushKVWrites } from "@/core/kv-store";
import {
  DEFAULT_CONSENT_PROFILE,
  consentProfileOf,
  loadConsentProfiles,
} from "../../app/oauth/authorize/consent-profiles";

let tmp: string;
const prevKv = process.env["MYMCP_KV_PATH"];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-consent-"));
  process.env["MYMCP_KV_PATH"] = path.join(tmp, "kv.json");
  resetKVStoreCache();
});

afterEach(async () => {
  await flushKVWrites();
  if (prevKv === undefined) delete process.env["MYMCP_KV_PATH"];
  else process.env["MYMCP_KV_PATH"] = prevKv;
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("loadConsentProfiles", () => {
  it("synthesizes default when there is no profile yet", async () => {
    expect(await loadConsentProfiles()).toEqual([DEFAULT_CONSENT_PROFILE]);
    expect(DEFAULT_CONSENT_PROFILE).toEqual({ id: "default", name: "Assistant", mode: "full" });
  });

  it("lists the stored profiles, default first, and skips what is not a profile", async () => {
    const kv = getKVStore();
    await kv.set("brainprofile:work", JSON.stringify({ id: "work", name: "Work", mode: "memory" }));
    await kv.set(
      "brainprofile:default",
      JSON.stringify({ id: "default", name: "Jarvis", mode: "full" })
    );
    await kv.set(
      "brainprofile:captain",
      JSON.stringify({ id: "captain", name: "Captain", mode: "assist" })
    );
    await kv.set("brainprofile:broken", "{not json");
    await kv.set("brainprofile:badmode", JSON.stringify({ name: "X", mode: "everything" }));
    await kv.set("brainprofile:tombstones", JSON.stringify(["old"]));
    expect(await loadConsentProfiles()).toEqual([
      { id: "default", name: "Jarvis", mode: "full" },
      { id: "captain", name: "Captain", mode: "assist" },
      { id: "work", name: "Work", mode: "memory" },
    ]);
  });
});

describe("consentProfileOf", () => {
  it("reads the profileId of a device entry, null otherwise", async () => {
    const kv = getKVStore();
    await kv.set("devices:0a1b2c3d", JSON.stringify({ label: "Claude", profileId: "captain" }));
    await kv.set("devices:0e0e0e0e", JSON.stringify({ label: "ChatGPT" }));
    expect(await consentProfileOf("0a1b2c3d")).toBe("captain");
    expect(await consentProfileOf("0e0e0e0e")).toBeNull();
    expect(await consentProfileOf("nothex!!")).toBeNull();
  });
});
