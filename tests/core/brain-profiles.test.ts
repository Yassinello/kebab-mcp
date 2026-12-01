/**
 * PRF-01 / PRF-02 / PRF-07 (profiles spec §1.2, §4) — the profile store:
 * CRUD, validation, `default`, tombstones, the cap, mode defaults, the
 * binding of a client and the mirror of its legacy fields; `profileId`
 * kept by every device writer and by rotation; backups never touch profiles.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();
let envVars: Record<string, string> = {};
let violation: string | null = null;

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
  getConfig: (key: string) => envVars[key],
}));

vi.mock("@/core/env-store", () => ({
  getEnvStore: () => ({
    write: async (vars: Record<string, string>) => {
      Object.assign(envVars, vars);
    },
  }),
}));

vi.mock("@/core/first-run", () => ({
  getBootstrapAuthToken: () => null,
  isClaimer: async () => false,
}));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "System/context.md", displayName: "Ana" }),
}));

vi.mock("@/core/tool-rules", async (orig) => ({
  ...(await orig<typeof import("@/core/tool-rules")>()),
  ruleViolation: () => violation,
}));

import {
  BRAIN_PROFILES_MAX,
  BrainProfileError,
  bindDeviceToProfile,
  createBrainProfile,
  deleteBrainProfile,
  getBrainProfile,
  listBrainProfiles,
  mirrorFieldsOf,
  parseBrainProfile,
  readBrainProfileState,
  updateBrainProfile,
  type BrainProfile,
} from "@/core/brain-profiles";
import {
  applyOAuthConsent,
  createOAuthDevice,
  listDevices,
  parseDeviceEntry,
  rotateDeviceToken,
  setDeviceConnectors,
  setDeviceLabel,
  setDeviceProfileId,
  setDeviceTools,
  suspendDevice,
} from "@/core/devices";
import { exportBackup, importBackup } from "@/core/backup";
import { getProfileContent, profileExists, saveProfile } from "@/core/profiles";
import { tokenId } from "@/core/auth";

const TOKEN = "a".repeat(64);
const ID = tokenId(TOKEN);

function entry(id = ID): Record<string, unknown> {
  return JSON.parse(mem.map.get(`devices:${id}`) ?? "null") as Record<string, unknown>;
}

function putDevice(fields: Record<string, unknown>, id = ID): void {
  mem.map.set(
    `devices:${id}`,
    JSON.stringify({ label: "Laptop", createdAt: "2026-11-01T00:00:00.000Z", ...fields })
  );
}

beforeEach(() => {
  mem.reset();
  violation = null;
  envVars = { MCP_AUTH_TOKEN: TOKEN, ADMIN_AUTH_TOKEN: "separate-admin-token" };
});

describe("PRF-01 — default", () => {
  it("is synthesized while it is not stored, and never deletable", async () => {
    const d = await getBrainProfile("default");
    expect(d).toMatchObject({
      id: "default",
      name: "Chief of Staff",
      mode: "full",
      rules: {},
      tools: null,
      connectors: null,
      accounts: {},
      skillTags: null,
      contextDocs: [],
      vaultRead: null,
      vaultWrite: null,
      budgets: null,
      approvalTtlSeconds: null,
      origin: "builtin",
    });
    expect(d).not.toHaveProperty("role");
    expect((await listBrainProfiles()).map((p) => p.id)).toEqual(["default"]);
    await expect(deleteBrainProfile("default")).rejects.toMatchObject({ code: "default_profile" });
  });

  it("is editable (name, role); the stored version is then served", async () => {
    await updateBrainProfile("default", { name: "Captain", role: "chief of staff" });
    expect(await getBrainProfile("default")).toMatchObject({
      name: "Captain",
      role: "chief of staff",
      mode: "full",
      origin: "builtin",
    });
    await updateBrainProfile("default", { role: null });
    expect(await getBrainProfile("default")).not.toHaveProperty("role");
  });

  it("a stored but malformed profile is unreadable (never replaced by default)", async () => {
    mem.map.set("brainprofile:default", "{oops");
    expect(await readBrainProfileState("default")).toEqual({ kind: "corrupt" });
    mem.map.set("brainprofile:x", JSON.stringify({ id: "x", name: "X" }));
    expect(await readBrainProfileState("x")).toEqual({ kind: "corrupt" });
    expect(await readBrainProfileState("nope")).toEqual({ kind: "missing" });
    expect(await readBrainProfileState("tombstones")).toEqual({ kind: "missing" });
  });
});

describe("PRF-01 — create, update, delete", () => {
  it("creates from a name and a mode, with a slug id; ids never collide", async () => {
    const a = await createBrainProfile({ name: "Work Laptop", mode: "read" });
    expect(a).toMatchObject({
      id: "work-laptop",
      name: "Work Laptop",
      mode: "read",
      origin: "owner",
    });
    const b = await createBrainProfile({ name: "work laptop", mode: "memory" });
    expect(b.id).toBe("work-laptop-2");
    const c = await createBrainProfile({ name: "Default", mode: "read" });
    expect(c.id).toBe("default-2");
    expect(parseBrainProfile(mem.map.get("brainprofile:work-laptop")!, "work-laptop")).toEqual(a);
  });

  it("an `assist` profile starts from the chief-of-staff preset and a work folder", async () => {
    const p = await createBrainProfile({ name: "Captain", mode: "assist" });
    expect(p.vaultWrite).toEqual(["Agents/captain/"]);
    expect(p.budgets).toEqual({
      outbound: 30,
      proposals: 100,
      external: 100,
      egress: 200,
      vaultWrites: 500,
    });
    expect(p.approvalTtlSeconds).toBe(14_400);
    // Review: no frozen tool list — the mode, plus the preset's extra
    // permissions as rules (tools added later reach it like any Asks first).
    expect(p.tools).toBeNull();
    expect(p.rules).toEqual({
      gmail_draft: "allow",
      notion_create: "allow",
      save_article: "blocked",
    });
    // …and the chief of staff's instructions, created empty (COS-01 parity).
    expect(p.contextDocs).toEqual(["default", "cos-rules"]);
    expect(await profileExists("cos-rules")).toBe(true);
    const given = await createBrainProfile({
      name: "Bot",
      mode: "assist",
      vaultWrite: ["Bots/bot"],
      contextDocs: ["default"],
    });
    expect(given.vaultWrite).toEqual(["Bots/bot/"]);
    // Explicit documents are kept.
    expect(given.contextDocs).toEqual(["default"]);
    // Other modes serve About you alone, as before.
    expect((await createBrainProfile({ name: "Reader", mode: "read" })).contextDocs).toEqual([]);
  });

  it("Review — an existing cos-rules document is kept as it is", async () => {
    await saveProfile("cos-rules", "# Rules\nBe brief.");
    const p = await createBrainProfile({ name: "Cos", mode: "assist" });
    expect(p.contextDocs).toEqual(["default", "cos-rules"]);
    expect(await getProfileContent("cos-rules")).toBe("# Rules\nBe brief.");
  });

  it("validates every field (400 with the field)", async () => {
    const bad = async (patch: Record<string, unknown>, field: string) => {
      const err = await createBrainProfile({ name: "P", mode: "full", ...patch }).catch((e) => e);
      expect(err).toBeInstanceOf(BrainProfileError);
      expect(err).toMatchObject({ code: "invalid_profile", status: 400, field });
    };
    await bad({ name: "x".repeat(61) }, "name");
    await bad({ name: "a\nb" }, "name");
    await bad({ role: "r".repeat(81) }, "role");
    await bad({ connectors: ["nope"] }, "connectors");
    await bad({ accounts: { nope: [] } }, "accounts");
    await bad({ contextDocs: ["missing-doc"] }, "contextDocs");
    await bad({ contextDocs: ["Bad Name!"] }, "contextDocs");
    await bad({ vaultRead: ["../up"] }, "vaultRead");
    await bad({ budgets: { outbound: -1 } }, "budgets");
    await bad({ approvalTtlSeconds: 10 }, "approvalTtlSeconds");
    await bad({ rules: { vault_read: "maybe" } }, "rules");
    await bad({ rules: { made_up_tool: "allow" } }, "rules");
    await expect(
      createBrainProfile({ name: "P", mode: "assist", vaultWrite: ["Memory/"] })
    ).rejects.toMatchObject({ field: "vaultWrite" });
    // A rule on an unknown tool can only be "blocked".
    expect(
      (await createBrainProfile({ name: "P", mode: "full", rules: { made_up_tool: "blocked" } }))
        .rules
    ).toEqual({ made_up_tool: "blocked" });
  });

  it("contextDocs: at most 5 existing names, in order", async () => {
    for (const n of ["a", "b", "c", "d", "e", "f"]) await saveProfile(n, `# ${n}`);
    const p = await createBrainProfile({ name: "Docs", mode: "full", contextDocs: ["B", "a"] });
    expect(p.contextDocs).toEqual(["b", "a"]);
    await expect(
      updateBrainProfile(p.id, { contextDocs: ["a", "b", "c", "d", "e", "f"] })
    ).rejects.toMatchObject({ field: "contextDocs" });
  });

  it("PRF-07 / §1.5 — a rule that breaks a hard limit is refused on write", async () => {
    violation = "Blocked in Asks first.";
    await expect(
      createBrainProfile({ name: "P", mode: "full", rules: { vault_delete: "allow" } })
    ).rejects.toMatchObject({ field: "rules", message: expect.stringMatching(/vault_delete/) });
    violation = null;
    const p = await createBrainProfile({
      name: "P",
      mode: "full",
      rules: { vault_delete: "allow" },
    });
    // A stored rule is not re-checked by an unrelated edit…
    violation = "now refused";
    await expect(updateBrainProfile(p.id, { name: "Q" })).resolves.toMatchObject({ name: "Q" });
    // …but is when it changes.
    await expect(
      updateBrainProfile(p.id, { rules: { vault_delete: "approval" } })
    ).rejects.toMatchObject({ field: "rules" });
  });

  it("sending `mode` resets the rules and the mode's defaults", async () => {
    const p = await createBrainProfile({
      name: "P",
      mode: "full",
      rules: { vault_delete: "blocked" },
      tools: ["vault_read"],
    });
    const assist = await updateBrainProfile(p.id, { mode: "assist" });
    // The rules the mode starts with replace the old ones; no tool list.
    expect(assist.rules).toEqual({
      gmail_draft: "allow",
      notion_create: "allow",
      save_article: "blocked",
    });
    expect(assist.tools).toBeNull();
    expect(assist.vaultWrite).toEqual(["Agents/p/"]);
    const read = await updateBrainProfile(p.id, { mode: "read" });
    expect(read).toMatchObject({
      tools: null,
      budgets: null,
      approvalTtlSeconds: null,
      vaultWrite: null,
    });
  });

  it("refuses unknown fields and a missing profile", async () => {
    await expect(updateBrainProfile("default", { nope: 1 } as never)).rejects.toMatchObject({
      field: "nope",
    });
    await expect(updateBrainProfile("ghost", { name: "x" })).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
  });

  it(`at most ${BRAIN_PROFILES_MAX} profiles, default included`, async () => {
    for (let i = 1; i < BRAIN_PROFILES_MAX; i++) {
      await createBrainProfile({ name: `P${i}`, mode: "read" });
    }
    await expect(createBrainProfile({ name: "One more", mode: "read" })).rejects.toMatchObject({
      code: "too_many_profiles",
    });
  });

  it("a deleted id is tombstoned and never created again", async () => {
    const p = await createBrainProfile({ name: "Temp", mode: "read" });
    await deleteBrainProfile(p.id);
    expect(await getBrainProfile("temp")).toBeNull();
    expect((await createBrainProfile({ name: "Temp", mode: "read" })).id).toBe("temp-2");
    await expect(deleteBrainProfile("temp")).rejects.toMatchObject({ code: "not_found" });
  });

  it("§4.3 — deleting a profile used by a client (suspended included) is refused", async () => {
    const p = await createBrainProfile({ name: "Used", mode: "read" });
    putDevice({});
    await setDeviceProfileId(ID, p.id);
    await suspendDevice(ID);
    await expect(deleteBrainProfile(p.id)).rejects.toMatchObject({
      code: "profile_in_use",
      status: 409,
    });
    // A revoked client does not hold it.
    putDevice({ revokedAt: "2026-11-02T00:00:00Z", profileId: p.id });
    await expect(deleteBrainProfile(p.id)).resolves.toBeUndefined();
  });
});

describe("PRF-02 / §4.5 — binding and mirror", () => {
  it("binding writes profileId and mirrors the profile on the legacy fields", async () => {
    await saveProfile("work", "# work");
    await saveProfile("rules", "# rules");
    const p = await createBrainProfile({
      name: "Notes",
      mode: "memory",
      connectors: ["vault"],
      skillTags: ["Perso"],
      contextDocs: ["work", "rules"],
      vaultRead: ["Notes/"],
    });
    putDevice({ access: "full", tools: ["x"], profile: "old" });
    await setDeviceProfileId(ID, p.id);
    const e = entry();
    expect(e).toMatchObject({
      label: "Laptop",
      profileId: p.id,
      access: "memory",
      connectors: ["vault"],
      skillTags: ["perso"],
      profiles: ["work", "rules"],
      vaultRead: ["Notes/"],
    });
    expect(e).not.toHaveProperty("tools");
    expect(e).not.toHaveProperty("profile");
    // Every profile write rewrites the bound clients.
    await updateBrainProfile(p.id, { connectors: null, contextDocs: ["work"] });
    expect(entry()).toMatchObject({ profile: "work" });
    expect(entry()).not.toHaveProperty("connectors");
    expect(entry()).not.toHaveProperty("profiles");
  });

  it("a rule that is not 'allow' is folded to the safe side (the tool leaves the list)", async () => {
    const p = await createBrainProfile({
      name: "Folded",
      mode: "full",
      rules: { vault_delete: "blocked", vault_write: "approval", vault_read: "allow" },
    });
    const m = await mirrorFieldsOf(p);
    expect(m.tools).not.toBeNull();
    expect(m.tools).not.toContain("vault_delete");
    expect(m.tools).not.toContain("vault_write");
    expect(m.tools).toContain("vault_read");
    expect(m.tools).toContain("vault_move");
    // With a list, the list minus the withheld tools — never more.
    const listed = { ...p, tools: ["vault_read", "vault_delete"] } as BrainProfile;
    expect((await mirrorFieldsOf(listed)).tools).toEqual(["vault_read"]);
    // In Asks first, the computed list holds only what the mode allows without one.
    const assist = { ...p, mode: "assist", tools: null } as BrainProfile;
    const tools = (await mirrorFieldsOf(assist)).tools!;
    expect(tools).not.toContain("web_browse");
    expect(tools).not.toContain("vault_delete");
  });

  it("binding to a missing profile is refused; null unbinds and keeps the mirror", async () => {
    putDevice({});
    await expect(setDeviceProfileId(ID, "ghost")).rejects.toMatchObject({ code: "not_found" });
    const p = await createBrainProfile({ name: "R", mode: "read" });
    await bindDeviceToProfile(ID, p.id);
    await setDeviceProfileId(ID, null);
    expect(entry()).not.toHaveProperty("profileId");
    expect(entry()).toMatchObject({ access: "read" });
  });

  it("AGT-05 — a key that opens the dashboard never gets an Asks first profile", async () => {
    delete envVars.ADMIN_AUTH_TOKEN;
    putDevice({});
    const p = await createBrainProfile({ name: "Bot", mode: "assist" });
    await expect(setDeviceProfileId(ID, p.id)).rejects.toMatchObject({
      code: "admin_token_assist",
    });
    const full = await createBrainProfile({ name: "Full", mode: "full" });
    await setDeviceProfileId(ID, full.id);
    await expect(updateBrainProfile(full.id, { mode: "assist" })).rejects.toMatchObject({
      code: "admin_token_assist",
    });
  });
});

describe("PRF-02 — profileId survives every writer and rotation", () => {
  const bound = { profileId: "default", access: "full" };

  it("rename, connectors, tools, suspension", async () => {
    putDevice(bound);
    await setDeviceLabel(ID, "New name");
    await setDeviceConnectors(ID, ["vault"]);
    await setDeviceTools(ID, ["vault_read"]);
    await suspendDevice(ID);
    expect(entry()).toMatchObject({ profileId: "default", label: "New name" });
  });

  it("rotation carries profileId to the new token id", async () => {
    // A-01: the first legacy token is the main key (rotated on the host).
    envVars.MCP_AUTH_TOKEN = `${"f".repeat(64)},${TOKEN}`;
    putDevice(bound);
    const { newTokenId } = await rotateDeviceToken(ID);
    expect(entry(newTokenId)).toMatchObject({ profileId: "default" });
    expect(entry()).toHaveProperty("revokedAt");
  });

  it("OAuth re-consent and re-creation keep it; listDevices shows it", async () => {
    const oid = "0b0b0b0b";
    await createOAuthDevice({
      id: oid,
      label: "Claude",
      clientId: "c1",
      clientName: "Claude",
      connectors: null,
      skillTags: null,
      profile: null,
      access: "read",
    });
    mem.map.set(`devices:${oid}`, JSON.stringify({ ...entry(oid), profileId: "default" }));
    await applyOAuthConsent({
      fallbackId: oid,
      label: "Claude",
      clientId: "c1",
      clientName: "Claude",
      skillTags: null,
      profile: null,
      access: "read",
    });
    expect(entry(oid)).toMatchObject({ profileId: "default" });
    await createOAuthDevice({
      id: oid,
      label: "Claude",
      clientId: "c1",
      clientName: "Claude",
      connectors: null,
      skillTags: null,
      profile: null,
      access: "read",
    });
    expect(entry(oid)).toMatchObject({ profileId: "default" });
    expect((await listDevices()).find((d) => d.tokenId === oid)?.profileId).toBe("default");
  });

  it("a malformed profileId makes the entry corrupt (fail closed)", () => {
    expect(parseDeviceEntry(JSON.stringify({ label: "x", profileId: "../x" })).kind).toBe(
      "corrupt"
    );
    expect(parseDeviceEntry(JSON.stringify({ label: "x", profileId: 3 })).kind).toBe("corrupt");
  });

  it("PRF-11 — consent with a profile binds the client in the same write", async () => {
    const p = await createBrainProfile({ name: "Notes", mode: "memory", connectors: ["vault"] });
    const id = await applyOAuthConsent({
      fallbackId: "0c0c0c0c",
      label: "ignored",
      clientId: "c2",
      clientName: "ChatGPT",
      skillTags: ["ignored"],
      profile: "ignored",
      access: "full",
      profileId: p.id,
    });
    expect(entry(id)).toMatchObject({
      profileId: p.id,
      access: "memory",
      writeAllowed: false,
      connectors: ["vault"],
    });
    expect(entry(id)).not.toHaveProperty("skillTags");
    await expect(
      applyOAuthConsent({
        fallbackId: "0d0d0d0d",
        label: "x",
        clientId: "c3",
        clientName: "X",
        skillTags: null,
        profile: null,
        access: "full",
        profileId: "ghost",
      })
    ).rejects.toThrow(/profile_not_found/);
  });
});

describe("PRF-07 / §4.2 — backups never write nor delete profiles", () => {
  it("export lists them; neither a redacted nor a full import touches them", async () => {
    const p = await createBrainProfile({ name: "Kept", mode: "read" });
    const stored = mem.map.get(`brainprofile:${p.id}`)!;
    const backup = await exportBackup({ kv: mem.kv as never });
    expect(Object.keys(backup.entries)).toContain(`brainprofile:${p.id}`);
    const forged = {
      ...backup,
      entries: {
        [`brainprofile:${p.id}`]: JSON.stringify({ ...JSON.parse(stored), mode: "full" }),
        "brainprofile:evil": JSON.stringify({ ...JSON.parse(stored), id: "evil" }),
        "brainprofile:tombstones": "[]",
        "settings:x": "1",
      },
    };
    for (const includeSecrets of [false, true]) {
      for (const mode of ["merge", "replace"] as const) {
        const r = await importBackup(forged, { kv: mem.kv as never, includeSecrets, mode });
        expect(r.ok).toBe(true);
        expect(mem.map.get(`brainprofile:${p.id}`)).toBe(stored);
        expect(mem.map.has("brainprofile:evil")).toBe(false);
      }
    }
    // A replace import from a backup without profiles deletes none.
    await importBackup(
      { ...backup, entries: { "settings:x": "1" } },
      { kv: mem.kv as never, mode: "replace", includeSecrets: true }
    );
    expect(mem.map.get(`brainprofile:${p.id}`)).toBe(stored);
  });
});

describe("AGT-05 — default cannot ask first while a dashboard key is or would be its client", () => {
  it("the unbound main key counts for `default`: Asks first is refused with an owner message", async () => {
    delete envVars.ADMIN_AUTH_TOKEN; // the MCP key also opens the dashboard
    // No entry for the main key yet: the migration would bind it to default.
    const err = await updateBrainProfile("default", { mode: "assist" }).catch((e) => e);
    expect(err).toBeInstanceOf(BrainProfileError);
    expect(err).toMatchObject({ code: "admin_token_assist", status: 409 });
    expect((err as Error).message).toMatch(/Give that client its own connection/);
    expect((await getBrainProfile("default"))!.mode).toBe("full");
    // An unbound entry without settings counts too.
    putDevice({});
    await expect(updateBrainProfile("default", { mode: "assist" })).rejects.toMatchObject({
      code: "admin_token_assist",
    });
    // Bound to default: refused as before.
    putDevice({ profileId: "default", access: "full" });
    await expect(updateBrainProfile("default", { mode: "assist" })).rejects.toMatchObject({
      code: "admin_token_assist",
    });
  });

  it("allowed when the main key does not open the dashboard, or goes to another profile", async () => {
    await expect(updateBrainProfile("default", { mode: "assist" })).resolves.toMatchObject({
      mode: "assist",
    });
    delete envVars.ADMIN_AUTH_TOKEN;
    await updateBrainProfile("default", { mode: "full" });
    // The main key has its own settings: rule 2 gives it its own profile.
    putDevice({ access: "read" });
    await expect(updateBrainProfile("default", { mode: "assist" })).resolves.toMatchObject({
      mode: "assist",
    });
  });
});

describe("Profiles v3 — group rules (tools added later)", () => {
  it("PATCH stores valid group rules; refuses an unknown group, connector or value", async () => {
    const p = await createBrainProfile({ name: "G", mode: "full" });
    const next = await updateBrainProfile(p.id, {
      groupRules: { "vault:write": "approval", "github:read": "blocked" },
    });
    expect(next.groupRules).toEqual({ "vault:write": "approval", "github:read": "blocked" });
    expect((await getBrainProfile(p.id))!.groupRules).toEqual(next.groupRules);
    const bad = async (groupRules: unknown) =>
      expect(updateBrainProfile(p.id, { groupRules } as never)).rejects.toMatchObject({
        code: "invalid_profile",
        field: "groupRules",
      });
    await bad({ "vault:delete": "blocked" });
    await bad({ "nope:read": "blocked" });
    await bad({ vault: "blocked" });
    await bad({ "vault:read": "maybe" });
    await bad(["vault:read"]);
    // null or {} clears them.
    expect((await updateBrainProfile(p.id, { groupRules: null })).groupRules).toBeUndefined();
    // Choosing a mode resets them with the rules.
    await updateBrainProfile(p.id, { groupRules: { "vault:read": "approval" } });
    expect((await updateBrainProfile(p.id, { mode: "read" })).groupRules).toBeUndefined();
  });

  it("a stored profile with malformed group rules is unreadable (fail closed)", () => {
    const base = { ...createdShape(), id: "g" };
    expect(parseBrainProfile(JSON.stringify(base), "g")).not.toBeNull();
    expect(
      parseBrainProfile(JSON.stringify({ ...base, groupRules: { "vault:read": "allow" } }), "g")
        ?.groupRules
    ).toEqual({ "vault:read": "allow" });
    expect(
      parseBrainProfile(JSON.stringify({ ...base, groupRules: { "vault:read": "maybe" } }), "g")
    ).toBeNull();
    expect(
      parseBrainProfile(JSON.stringify({ ...base, groupRules: { "x y": "blocked" } }), "g")
    ).toBeNull();
  });

  it("§4.5 — the mirror folds a non-allow group rule to the safe side; a tool rule wins", async () => {
    const p = await createBrainProfile({
      name: "Folded groups",
      mode: "full",
      groupRules: { "vault:write": "blocked", "vault:read": "allow" },
      rules: { vault_move: "allow" },
    });
    const m = await mirrorFieldsOf(p);
    expect(m.tools).not.toBeNull();
    expect(m.tools).not.toContain("vault_delete");
    expect(m.tools).not.toContain("vault_write");
    expect(m.tools).toContain("vault_move"); // its own rule wins
    expect(m.tools).toContain("vault_read");
    // "allow" groups alone change nothing in the mirror.
    const allowOnly = { ...p, rules: {}, groupRules: { "vault:read": "allow" } } as BrainProfile;
    expect((await mirrorFieldsOf(allowOnly)).tools).toBeNull();
  });
});

/** A valid stored profile shape (parseBrainProfile tests). */
function createdShape(): Record<string, unknown> {
  return {
    name: "G",
    mode: "full",
    rules: {},
    tools: null,
    connectors: null,
    accounts: {},
    skillTags: null,
    contextDocs: [],
    vaultRead: null,
    vaultWrite: null,
    budgets: null,
    approvalTtlSeconds: null,
    origin: "owner",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  };
}

describe("In-client approval (spec §2.4) — approvalChannel", () => {
  it("defaults to the client, validates, and is forced to the Inbox for Asks first", async () => {
    const { effectiveApprovalChannel } = await import("@/core/brain-profiles");
    const p = await createBrainProfile({ name: "Desk", mode: "full" });
    expect(p.approvalChannel).toBeUndefined();
    expect(effectiveApprovalChannel(p)).toBe("client");

    const inbox = await updateBrainProfile(p.id, { approvalChannel: "inbox" });
    expect(inbox.approvalChannel).toBe("inbox");
    expect(effectiveApprovalChannel(inbox)).toBe("inbox");
    expect((await updateBrainProfile(p.id, { approvalChannel: null })).approvalChannel).toBe(
      undefined
    );

    await expect(
      updateBrainProfile(p.id, { approvalChannel: "slack" as never })
    ).rejects.toMatchObject({ field: "approvalChannel", status: 400 });

    // Asks first: "client" is refused, and a mode switch drops it.
    const cos = await createBrainProfile({ name: "Cos", mode: "assist" });
    expect(effectiveApprovalChannel(cos)).toBe("inbox");
    await expect(updateBrainProfile(cos.id, { approvalChannel: "client" })).rejects.toMatchObject({
      field: "approvalChannel",
      status: 400,
    });
    await updateBrainProfile(p.id, { approvalChannel: "client" });
    const switched = await updateBrainProfile(p.id, { mode: "assist" });
    expect(switched.approvalChannel).toBeUndefined();
    expect(effectiveApprovalChannel(switched)).toBe("inbox");
  });

  it("a stored profile without the field still parses (migration default), a bad value does not", () => {
    const base = {
      id: "x",
      name: "X",
      mode: "full",
      rules: {},
      tools: null,
      connectors: null,
      accounts: {},
      skillTags: null,
      contextDocs: [],
      vaultRead: null,
      vaultWrite: null,
      budgets: null,
      approvalTtlSeconds: null,
      origin: "owner",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    expect(parseBrainProfile(JSON.stringify(base), "x")).not.toBeNull();
    expect(
      parseBrainProfile(JSON.stringify({ ...base, approvalChannel: "inbox" }), "x")?.approvalChannel
    ).toBe("inbox");
    expect(parseBrainProfile(JSON.stringify({ ...base, approvalChannel: "fax" }), "x")).toBeNull();
    // A stored "client" on an Asks first profile reads as the Inbox.
    expect(
      parseBrainProfile(JSON.stringify({ ...base, mode: "assist", approvalChannel: "client" }), "x")
        ?.approvalChannel
    ).toBeUndefined();
  });
});

describe("In-client approval — the caller meta carries the profile's channel", () => {
  it("only when set; the Asks first caller resolves to the Inbox", async () => {
    const { callerMetaForProfile } = await import("@/core/token-scope");
    const { approvalChannelOf } = await import("@/core/in-client-approval");
    const p = await createBrainProfile({ name: "Desk", mode: "full" });
    expect(callerMetaForProfile(p)).not.toHaveProperty("approvalChannel");
    expect(approvalChannelOf(callerMetaForProfile(p))).toBe("client");
    const inbox = await updateBrainProfile(p.id, { approvalChannel: "inbox" });
    expect(callerMetaForProfile(inbox).approvalChannel).toBe("inbox");
    expect(approvalChannelOf(callerMetaForProfile(inbox))).toBe("inbox");
    const cos = await createBrainProfile({ name: "Cos", mode: "assist" });
    expect(approvalChannelOf(callerMetaForProfile(cos))).toBe("inbox");
  });
});
