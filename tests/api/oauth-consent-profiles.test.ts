/**
 * Profiles v3 (PRF-11) — the profiles the OAuth consent page offers
 * (app/oauth/authorize/consent-profiles.ts): read through the profile store
 * (listBrainProfiles, spec §1.2), `default` first and synthesized when
 * missing, malformed records skipped; the profile of an existing OAuth
 * device (getDeviceProfileId).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getKVStore, resetKVStoreCache, flushKVWrites } from "@/core/kv-store";
import { synthesizedDefaultProfile } from "@/core/brain-profiles";
import {
  DEFAULT_CONSENT_PROFILE,
  consentProfileOf,
  loadConsentProfiles,
} from "../../app/oauth/authorize/consent-profiles";

/** A stored profile record, as the store writes it. */
function record(id: string, name: string, mode: string, createdAt: string): string {
  return JSON.stringify({
    ...synthesizedDefaultProfile(),
    id,
    name,
    mode,
    origin: id === "default" ? "builtin" : "owner",
    createdAt,
    updatedAt: createdAt,
  });
}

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
    expect(DEFAULT_CONSENT_PROFILE).toMatchObject({
      id: "default",
      name: "Chief of Staff",
      mode: "full",
      custom: false,
    });
  });

  it("lists the stored profiles, default first, and skips what is not a profile", async () => {
    const kv = getKVStore();
    await kv.set("brainprofile:work", record("work", "Work", "memory", "2026-11-03T00:00:00Z"));
    await kv.set(
      "brainprofile:default",
      record("default", "Jarvis", "full", "1970-01-01T00:00:00.000Z")
    );
    await kv.set(
      "brainprofile:captain",
      record("captain", "Captain", "assist", "2026-11-02T00:00:00Z")
    );
    await kv.set("brainprofile:broken", "{not json");
    await kv.set("brainprofile:badmode", JSON.stringify({ name: "X", mode: "everything" }));
    await kv.set("brainprofile:tombstones", JSON.stringify(["old"]));
    const list = await loadConsentProfiles();
    expect(list.map(({ id, name, mode, custom }) => ({ id, name, mode, custom }))).toEqual([
      { id: "default", name: "Jarvis", mode: "full", custom: false },
      { id: "captain", name: "Captain", mode: "assist", custom: false },
      { id: "work", name: "Work", mode: "memory", custom: false },
    ]);
  });

  it("marks a profile with rules as Custom, with a summary of the changes", async () => {
    const kv = getKVStore();
    await kv.set(
      "brainprofile:cap",
      JSON.stringify({
        ...JSON.parse(record("cap", "Cap", "full", "2026-11-02T00:00:00Z")),
        rules: { gmail_send: "approval", vault_delete: "blocked" },
        groupRules: { "slack:write": "approval" },
      })
    );
    const cap = (await loadConsentProfiles()).find((p) => p.id === "cap");
    expect(cap).toMatchObject({
      custom: true,
      summary: "3 changes from Acts directly: 2 ask you · 1 blocked",
    });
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
