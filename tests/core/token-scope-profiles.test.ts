/**
 * PRF-03 (profiles spec §3) — resolution of a client bound to a profile:
 * every resolver (standing, access, skill scope, caller metadata) reads the
 * PROFILE's settings through resolveCallerSettings; a missing or malformed
 * profile is a 401 (never `default`); a tenant header is a 403; a client
 * without profileId resolves as before. Also the role line (§3).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const rootKV = new Map<string, string>();
const tenantKV = new Map<string, string>();
let currentTenant: string | null = null;
/** Keys whose read fails (a KV error). */
const failing = new Set<string>();

function mapStore(m: Map<string, string>) {
  return {
    get: async (k: string) => {
      if (failing.has(k)) throw new Error("kv down");
      return m.get(k) ?? null;
    },
    set: async (k: string, v: string) => {
      m.set(k, v);
    },
    delete: async (k: string) => {
      m.delete(k);
    },
    list: async (p?: string) => [...m.keys()].filter((k) => !p || k.startsWith(p)),
  };
}

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => mapStore(rootKV),
  getTenantKVStore: (t: string | null) => mapStore(t === null ? rootKV : tenantKV),
}));

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getCurrentTenantId: () => currentTenant,
  getContextKVStore: () => mapStore(currentTenant === null ? rootKV : tenantKV),
}));

let displayName = "Ana";
vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ displayName, contextPath: "System/context.md" }),
}));

import {
  CallerMetaUnavailableError,
  callerMetaForProfile,
  resolveCallerMeta,
  resolveTokenAccess,
  resolveTokenSkillScope,
  resolveTokenStanding,
} from "@/core/token-scope";
import { synthesizedDefaultProfile, type BrainProfile } from "@/core/brain-profiles";
import { profileRoleLine } from "@/core/profile-role";
import { renderProjection } from "@/connectors/context/lib/projections";

const ID = "abcd1234";
const AT = "2026-11-01T00:00:00.000Z";

function profile(over: Partial<BrainProfile> = {}): BrainProfile {
  return {
    ...synthesizedDefaultProfile(),
    id: "notes",
    name: "Notes",
    origin: "owner",
    ...over,
  };
}

function putProfile(p: BrainProfile): void {
  rootKV.set(`brainprofile:${p.id}`, JSON.stringify(p));
}

function putDevice(entry: Record<string, unknown>, kv = rootKV): void {
  kv.set(`devices:${ID}`, JSON.stringify({ label: "Agent", createdAt: AT, ...entry }));
}

beforeEach(() => {
  failing.clear();
  rootKV.clear();
  tenantKV.clear();
  currentTenant = null;
  displayName = "Ana";
});

describe("PRF-03 — a bound client gets the profile's settings", () => {
  it("the profile's fields replace the entry's (identity and life cycle kept)", async () => {
    putProfile(
      profile({
        mode: "memory",
        connectors: ["vault"],
        skillTags: ["perso"],
        tools: ["vault_read"],
        contextDocs: ["work", "rules"],
        vaultRead: ["Notes/"],
        vaultWrite: ["Notes/inbox/"],
        budgets: { outbound: 3 },
        approvalTtlSeconds: 3600,
        rules: { vault_read: "allow" },
        accounts: { google: ["me@x.test"] },
        role: "researcher",
      })
    );
    // The legacy fields of the entry say more: they are not read.
    putDevice({
      profileId: "notes",
      deviceId: "dev_abcdef12",
      access: "full",
      connectors: ["vault", "google"],
      skillTags: ["all"],
      profile: "other",
    });
    const meta = await resolveCallerMeta(ID);
    expect(meta).toMatchObject({
      label: "Agent",
      deviceId: "dev_abcdef12",
      access: "memory",
      writeAllowed: false,
      profile: null,
      profiles: ["work", "rules"],
      vaultRead: ["Notes/"],
      vaultWrite: ["Notes/inbox/"],
      budgets: { outbound: 3 },
      approvalTtlSeconds: 3600,
      profileId: "notes",
      rules: { vault_read: "allow" },
      accounts: { google: ["me@x.test"] },
      profileName: "Notes",
      profileRole: "researcher",
    });
    expect([...meta.tools!]).toEqual(["vault_read"]);
    const access = await resolveTokenAccess(ID);
    expect(access.kind).toBe("scoped");
    expect(access.kind === "scoped" && [...access.connectors].includes("google")).toBe(false);
    expect(await resolveTokenSkillScope(ID)).toEqual(["perso"]);
    expect(await resolveTokenStanding(ID)).toEqual({ ok: true });
  });

  it("one document → `profile`; none → default", async () => {
    putProfile(profile({ contextDocs: ["work"] }));
    putDevice({ profileId: "notes" });
    expect(await resolveCallerMeta(ID)).toMatchObject({ profile: "work", profiles: null });
    putProfile(profile({ contextDocs: [] }));
    expect(await resolveCallerMeta(ID)).toMatchObject({ profile: null, profiles: null });
  });

  it("`default`, even synthesized, gives full access with no scope", async () => {
    putDevice({ profileId: "default", access: "read" });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "full" });
    expect(await resolveCallerMeta(ID)).toMatchObject({
      access: "full",
      profileId: "default",
      profileName: "Chief of Staff",
      profileRole: null,
    });
  });

  it("missing or malformed profile ⇒ 401 everywhere, never default", async () => {
    putDevice({ profileId: "ghost" });
    expect(await resolveTokenStanding(ID)).toMatchObject({ ok: false, status: 401 });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "revoked", reason: "missing_profile" });
    expect(await resolveTokenSkillScope(ID)).toEqual([]);
    expect(await resolveCallerMeta(ID)).toMatchObject({ access: "read", writeAllowed: false });
    rootKV.set("brainprofile:ghost", "{broken");
    expect(await resolveTokenStanding(ID)).toMatchObject({ ok: false, status: 401 });
    rootKV.set("brainprofile:default", JSON.stringify({ id: "default" }));
    putDevice({ profileId: "default" });
    expect(await resolveTokenStanding(ID)).toMatchObject({ ok: false, status: 401 });
  });

  it("profileId + tenant header ⇒ 403", async () => {
    putProfile(profile());
    putDevice({ profileId: "notes" });
    currentTenant = "acme";
    expect(await resolveTokenStanding(ID)).toMatchObject({ ok: false, status: 403 });
    currentTenant = null;
    expect(await resolveTokenStanding(ID)).toEqual({ ok: true });
  });

  it("a suspended, expired or revoked bound client is refused like before", async () => {
    putProfile(profile());
    putDevice({ profileId: "notes", suspendedAt: AT });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "revoked", reason: "suspended" });
    putDevice({ profileId: "notes", expiresAt: "2020-01-01T00:00:00Z" });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "revoked", reason: "expired" });
    putDevice({ profileId: "notes", revokedAt: AT });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "revoked", reason: "revoked" });
  });

  it("an `assist` profile is root-only too (403 with a tenant header)", async () => {
    putProfile(profile({ mode: "assist" }));
    putDevice({ profileId: "notes" });
    currentTenant = "acme";
    expect(await resolveTokenStanding(ID)).toMatchObject({ ok: false, status: 403 });
  });

  it("without profileId: unchanged (no profile fields in the metadata)", async () => {
    putDevice({ access: "memory", skillTags: ["a"] });
    const meta = await resolveCallerMeta(ID);
    expect(meta.access).toBe("memory");
    expect(meta).not.toHaveProperty("profileId");
    expect(meta).not.toHaveProperty("rules");
    expect(meta).not.toHaveProperty("profileName");
    expect(await resolveTokenSkillScope(ID)).toEqual(["a"]);
  });

  it("a KV error on the bound profile fails closed: no meta without its rules, folders or accounts", async () => {
    putProfile(
      profile({
        mode: "read",
        rules: { vault_read: "blocked" },
        vaultRead: ["Notes/"],
        accounts: { google: ["work"] },
      })
    );
    putDevice({ profileId: "notes" });
    expect((await resolveCallerMeta(ID)).rules).toEqual({ vault_read: "blocked" });
    failing.add("brainprofile:notes");
    await expect(resolveCallerMeta(ID)).rejects.toBeInstanceOf(CallerMetaUnavailableError);
    // The auth step's own check fails closed on the same error (503 there).
    await expect(resolveTokenStanding(ID)).rejects.toThrow(/kv down/);
  });

  it("callerMetaForProfile gives what a client of the profile gets", async () => {
    const p = profile({ mode: "read", connectors: ["vault"], tools: ["vault_read"] });
    putProfile(p);
    putDevice({ profileId: "notes" });
    const viaClient = await resolveCallerMeta(ID);
    const direct = callerMetaForProfile(p);
    expect({ ...direct, tokenId: ID, deviceId: ID, label: "Agent" }).toEqual(viaClient);
  });
});

describe("PRF-13 — the role line", () => {
  it("names the owner, the role and the profile; nothing without a role", async () => {
    expect(await profileRoleLine({ profileName: "Captain", profileRole: "chief of staff" })).toBe(
      `You work as Ana's chief of staff. Ana calls this role "Captain".`
    );
    displayName = "User";
    expect(await profileRoleLine({ profileName: "Captain", profileRole: "chief of staff" })).toBe(
      `You work as the owner's chief of staff. The owner calls this role "Captain".`
    );
    expect(await profileRoleLine({ profileName: "Captain", profileRole: null })).toBeNull();
    expect(await profileRoleLine({ profileName: "Captain", profileRole: "  " })).toBeNull();
    expect(await profileRoleLine(null)).toBeNull();
  });

  it("projections carry it after the generated note (not USER.md); byte-identical without", () => {
    const caller = { label: "Bot", access: "full" as const };
    const docs = [{ name: "default", mode: "inline" as const, content: "# Me" }];
    const line = `You work as Ana's chief of staff. Ana calls this role "Captain".`;
    for (const f of ["claude-md", "agents-md", "soul-md"] as const) {
      const without = renderProjection(f, caller, docs);
      const withLine = renderProjection(f, caller, docs, line);
      expect(renderProjection(f, caller, docs, null)).toBe(without);
      const [note, ...rest] = without.split("\n\n");
      expect(withLine).toBe([note, line, ...rest].join("\n\n"));
    }
    expect(renderProjection("user-md", caller, docs, line)).toBe(
      renderProjection("user-md", caller, docs)
    );
  });
});
