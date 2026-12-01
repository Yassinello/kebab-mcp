/**
 * AGT-04 / AGT-05 / AGT-06a — the device entry of personal brain spec §7.4.
 *
 *  - every added field survives each of the four writers that copy an entry
 *    field by field (update, rotation, OAuth consent, invite claim) and is
 *    exposed by listDevices;
 *  - a field that is present but malformed makes the entry corrupt (closed);
 *  - a managed device: entry written BEFORE the token is activated; a failed
 *    entry write fails the creation and activates nothing;
 *  - suspension and expiry refuse the device and are reversible;
 *  - a key that opens the dashboard cannot become `assist`.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const store = new Map<string, string>();
let envVars: Record<string, string> = {};
/** When set, kv.set throws for the keys it matches. */
let failSet: ((key: string) => boolean) | null = null;
/** When set, kv.get answers null for the keys it matches (a write that did not land). */
let dropOnRead: ((key: string) => boolean) | null = null;
let failEnvWrite = false;

vi.mock("@/core/request-context", async (orig) => {
  const kv = {
    kind: "filesystem" as const,
    get: async (k: string) => (dropOnRead?.(k) ? null : (store.get(k) ?? null)),
    set: async (k: string, v: string) => {
      if (failSet?.(k)) throw new Error("kv unavailable");
      store.set(k, v);
    },
    delete: async (k: string) => {
      store.delete(k);
    },
    list: async (prefix?: string) =>
      Array.from(store.keys()).filter((k) => (prefix ? k.startsWith(prefix) : true)),
    scan: async (_cursor: string, opts?: { match?: string }) => {
      const match = opts?.match ?? "*";
      const prefix = match.endsWith("*") ? match.slice(0, -1) : match;
      return { cursor: "0", keys: Array.from(store.keys()).filter((k) => k.startsWith(prefix)) };
    },
  };
  return {
    ...(await orig<typeof import("@/core/request-context")>()),
    getContextKVStore: () => kv,
    getCurrentTenantId: () => null,
  };
});

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (key: string) => envVars[key],
}));

vi.mock("@/core/env-store", () => ({
  getEnvStore: () => ({
    kind: "filesystem" as const,
    read: async () => ({ ...envVars }),
    write: async (vars: Record<string, string>) => {
      if (failEnvWrite) throw new Error("env store unavailable");
      envVars = { ...envVars, ...vars };
      return { written: Object.keys(vars).length };
    },
    delete: async (key: string) => {
      const had = key in envVars;
      delete envVars[key];
      return { deleted: had };
    },
  }),
}));

vi.mock("@/core/first-run", () => ({ getBootstrapAuthToken: () => null }));

import {
  AdminTokenAssistError,
  accessLevelOf,
  applyOAuthConsent,
  createManagedDevice,
  createOAuthDevice,
  deviceAccessFromState,
  deviceRefusalOf,
  getDeviceAccessLevelFrom,
  getDeviceConnectors,
  getDeviceMetaFrom,
  getDeviceSkillTagsFrom,
  listDevices,
  parseDeviceEntry,
  resumeDevice,
  rotateDeviceToken,
  migrateEnvManagedKeys,
  __resetEnvManagedMigrationForTests,
  resolveManagedKvToken,
  setDeviceAccessLevel,
  setDeviceConnectors,
  setDeviceExpiry,
  setDeviceLabel,
  setDeviceProfile,
  setDeviceSkillTags,
  setDeviceTools,
  suspendDevice,
} from "@/core/devices";
import { isManagedToken, MANAGED_TOKEN_PREFIX } from "@/core/managed-token";
import { parseTokens, tokenId } from "@/core/auth";

const TOKEN = "c".repeat(64);
const ID = tokenId(TOKEN);
/** The main key: first legacy token of MCP_AUTH_TOKEN (never rotated here, A-01). */
const MAIN = "f".repeat(64);
const kvView = { get: async (k: string) => store.get(k) ?? null };

/** Every field of spec §7.4 added by lot A, with a valid value. */
const AGENT_FIELDS = {
  deviceId: "dev_0123456789abcdef",
  managed: true,
  tools: ["gmail_inbox", "calendar_events", "gmail_draft"],
  vaultWrite: ["Agents/cos/"],
  vaultRead: ["Agents/cos/", "Journal/"],
  profiles: ["default", "cos-rules"],
  suspendedAt: "2026-11-20T08:00:00.000Z",
  expiresAt: "2099-01-01T00:00:00.000Z",
  approvalTtlSeconds: 14400,
  budgets: { outbound: 30, proposals: 100, external: 100, egress: 200, vaultWrites: 500 },
} as const;

type AgentField = keyof typeof AGENT_FIELDS;
const FIELD_NAMES = Object.keys(AGENT_FIELDS) as AgentField[];

function seed(id: string, extra: Record<string, unknown> = {}): void {
  store.set(
    `devices:${id}`,
    JSON.stringify({
      label: "Agent",
      createdAt: "2026-11-01T00:00:00.000Z",
      access: "assist",
      connectors: ["google"],
      ...AGENT_FIELDS,
      ...extra,
    })
  );
}

function entryOf(id: string): Record<string, unknown> {
  return JSON.parse(store.get(`devices:${id}`) ?? "null") as Record<string, unknown>;
}

beforeEach(() => {
  store.clear();
  envVars = {};
  failSet = null;
  dropOnRead = null;
  failEnvWrite = false;
});

describe("AGT-04 — every field survives each writer", () => {
  /** Writer 1: updateDeviceEntry, through each of the setters built on it. */
  const UPDATERS: Record<string, (id: string) => Promise<unknown>> = {
    setDeviceLabel: (id) => setDeviceLabel(id, "Renamed"),
    setDeviceConnectors: (id) => setDeviceConnectors(id, ["vault"]),
    setDeviceSkillTags: (id) => setDeviceSkillTags(id, ["work"]),
    setDeviceProfile: (id) => setDeviceProfile(id, "work"),
    setDeviceAccessLevel: (id) => setDeviceAccessLevel(id, "memory"),
  };

  describe.each(Object.keys(UPDATERS))("writer updateDeviceEntry via %s", (name) => {
    it.each(FIELD_NAMES)("AGT-04 — preserves %s", async (field) => {
      envVars.MCP_AUTH_TOKEN = TOKEN;
      seed(ID);
      await UPDATERS[name]!(ID);
      expect(entryOf(ID)[field]).toEqual(AGENT_FIELDS[field]);
    });
  });

  describe("writer rotateDeviceToken", () => {
    it.each(FIELD_NAMES)("AGT-04 — preserves %s", async (field) => {
      envVars.MCP_AUTH_TOKEN = `${MAIN},${TOKEN}`;
      seed(ID);
      const { newTokenId } = await rotateDeviceToken(ID);
      expect(entryOf(newTokenId)[field]).toEqual(AGENT_FIELDS[field]);
      // And the rest of the entry, as before.
      expect(entryOf(newTokenId)).toMatchObject({
        label: "Agent",
        access: "assist",
        connectors: ["google"],
      });
    });

    it("AGT-04 — an entry without a deviceId is pinned to its old token id", async () => {
      envVars.MCP_AUTH_TOKEN = `${MAIN},${TOKEN}`;
      store.set(`devices:${ID}`, JSON.stringify({ label: "Old", createdAt: "2026-01-01" }));
      const { newTokenId } = await rotateDeviceToken(ID);
      expect(entryOf(newTokenId).deviceId).toBe(ID);
      // Rotating again keeps the same stable id.
      const second = await rotateDeviceToken(newTokenId);
      expect(entryOf(second.newTokenId).deviceId).toBe(ID);
    });
  });

  describe("writer createOAuthDevice (an entry already under that id)", () => {
    it.each(FIELD_NAMES)("AGT-04 — preserves %s", async (field) => {
      seed("0a0b0c0d", { oauth: { clientId: "kc_x", clientName: "Agent" } });
      await createOAuthDevice({
        id: "0a0b0c0d",
        label: "Agent again",
        clientId: "kc_x",
        clientName: "Agent",
        connectors: null,
        skillTags: null,
        profile: null,
        access: "memory",
      });
      expect(entryOf("0a0b0c0d")[field]).toEqual(AGENT_FIELDS[field]);
    });

    it.each(FIELD_NAMES)(
      "AGT-04 — a re-consent (applyOAuthConsent) preserves %s",
      async (field) => {
        seed("0a0b0c0d", { oauth: { clientId: "kc_x", clientName: "Agent" } });
        const id = await applyOAuthConsent({
          fallbackId: "0e0e0e0e",
          label: "Agent",
          clientId: "kc_x",
          clientName: "Agent",
          skillTags: null,
          profile: null,
          access: "memory",
        });
        expect(id).toBe("0a0b0c0d");
        expect(entryOf(id)[field]).toEqual(AGENT_FIELDS[field]);
      }
    );
  });

  describe("writer invite claim (createManagedDevice)", () => {
    const INPUT_FIELDS = FIELD_NAMES.filter(
      (f) => f !== "deviceId" && f !== "managed" && f !== "suspendedAt"
    );

    it.each(INPUT_FIELDS)("AGT-04 — writes %s as given", async (field) => {
      envVars.ADMIN_AUTH_TOKEN = "separate-admin-token";
      const created = await createManagedDevice({
        label: "Chief of staff",
        access: "assist",
        tools: [...AGENT_FIELDS.tools],
        vaultWrite: [...AGENT_FIELDS.vaultWrite],
        vaultRead: [...AGENT_FIELDS.vaultRead],
        profiles: [...AGENT_FIELDS.profiles],
        expiresAt: AGENT_FIELDS.expiresAt,
        approvalTtlSeconds: AGENT_FIELDS.approvalTtlSeconds,
        budgets: { ...AGENT_FIELDS.budgets },
      });
      expect(entryOf(created.tokenId)[field]).toEqual(AGENT_FIELDS[field]);
    });

    it("AGT-04 — the device is managed, has a stable id and an explicit level", async () => {
      const created = await createManagedDevice({ label: "Laptop", access: "memory" });
      const entry = entryOf(created.tokenId);
      expect(entry).toMatchObject({ label: "Laptop", access: "memory", managed: true });
      expect(entry.deviceId).toBe(created.deviceId);
      expect(created.deviceId).toMatch(/^dev_[a-f0-9]{16}$/);
      expect(entry.suspendedAt).toBeUndefined();
    });
  });

  describe("reader listDevices", () => {
    it.each(FIELD_NAMES)("AGT-04 — exposes %s", async (field) => {
      envVars.MCP_AUTH_TOKEN = TOKEN;
      seed(ID);
      const [row] = await listDevices();
      expect((row as unknown as Record<string, unknown>)[field]).toEqual(AGENT_FIELDS[field]);
    });

    it("AGT-04 — reports null / false for a legacy entry (nothing changes for it)", async () => {
      envVars.MCP_AUTH_TOKEN = TOKEN;
      store.set(`devices:${ID}`, JSON.stringify({ label: "Laptop", createdAt: "2026-01-01" }));
      const [row] = await listDevices();
      expect(row).toMatchObject({
        label: "Laptop",
        access: "full",
        connectors: null,
        managed: false,
        deviceId: null,
        tools: null,
        vaultWrite: null,
        vaultRead: null,
        profiles: null,
        suspendedAt: null,
        expiresAt: null,
        approvalTtlSeconds: null,
        budgets: null,
      });
    });

    it("AGT-04 — lists the OAuth devices with the same fields", async () => {
      seed("0a0b0c0d", { oauth: { clientId: "kc_x", clientName: "Agent" } });
      const rows = await listDevices();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "oauth", tools: AGENT_FIELDS.tools, managed: true });
    });
  });
});

describe("AGT-04 — a malformed field makes the entry corrupt (fail closed)", () => {
  const MALFORMED: [AgentField, unknown][] = [
    ["deviceId", 42],
    ["deviceId", "x"],
    ["managed", "yes"],
    ["tools", "gmail_send"],
    ["tools", ["ok", 3]],
    ["tools", ["has space"]],
    ["vaultWrite", ["Agents/cos"]],
    ["vaultWrite", ["/Agents/cos/"]],
    ["vaultWrite", ["Agents/../Memory/"]],
    ["vaultWrite", "Agents/cos/"],
    ["vaultRead", ["Agents//cos/"]],
    ["vaultRead", [7]],
    ["profiles", ["a", "b", "c", "d", "e", "f"]],
    ["profiles", ["Not A Slug"]],
    ["suspendedAt", true],
    ["suspendedAt", "not a date"],
    ["expiresAt", 1767225600000],
    ["expiresAt", ""],
    ["approvalTtlSeconds", 60],
    ["approvalTtlSeconds", 90000],
    ["approvalTtlSeconds", "900"],
    ["approvalTtlSeconds", 900.5],
    ["budgets", { outbound: -1 }],
    ["budgets", { outbound: "30" }],
    ["budgets", { unknown: 3 }],
    ["budgets", []],
    ["budgets", null],
  ];

  it.each(MALFORMED)("AGT-04 — %s = %j", async (field, value) => {
    const raw = JSON.stringify({ label: "Agent", createdAt: "2026-11-01", [field]: value });
    const state = parseDeviceEntry(raw);
    expect(state.kind).toBe("corrupt");
    // Fail closed everywhere, as for any corrupt entry today.
    store.set(`devices:${ID}`, raw);
    expect(await getDeviceConnectors(ID)).toEqual([]);
    expect(await getDeviceSkillTagsFrom(ID, kvView)).toEqual([]);
    expect(await getDeviceAccessLevelFrom(ID, kvView)).toBe("read");
    // A managed token with an unreadable entry is refused outright.
    expect(deviceRefusalOf(state, { managed: true })).toBe("missing_entry");
    expect(deviceRefusalOf(state, { managed: false })).toBeNull();
  });

  it("AGT-04 — every field with a valid value parses", () => {
    const state = parseDeviceEntry(
      JSON.stringify({ label: "Agent", createdAt: "2026-11-01", ...AGENT_FIELDS })
    );
    expect(state.kind).toBe("ok");
  });

  it("AGT-04 — a plain rename refuses a corrupt entry; the setters refuse malformed values", async () => {
    store.set(`devices:${ID}`, JSON.stringify({ label: "x", createdAt: "y", tools: "all" }));
    await expect(setDeviceLabel(ID, "New")).rejects.toThrow(/corrupt/i);
    await expect(setDeviceTools(ID, ["a"])).rejects.toThrow(/corrupt/i);
    store.clear();
    await expect(setDeviceTools(ID, "gmail" as unknown as string[])).rejects.toThrow(
      /Invalid tools/
    );
    await expect(setDeviceTools(ID, [""])).rejects.toThrow(/Invalid tools/);
    await expect(setDeviceExpiry(ID, "tomorrow-ish")).rejects.toThrow(/Invalid expiry/);
  });
});

describe("AGT-04 — the tool list setter", () => {
  it("AGT-04 — stores a deduped list, keeps the other fields, and clears on null", async () => {
    seed(ID, { tools: undefined });
    await setDeviceTools(ID, ["gmail_inbox", " gmail_draft ", "gmail_inbox"]);
    expect(entryOf(ID).tools).toEqual(["gmail_inbox", "gmail_draft"]);
    expect(entryOf(ID)).toMatchObject({ access: "assist", connectors: ["google"], managed: true });
    await setDeviceTools(ID, []);
    expect(entryOf(ID).tools).toEqual([]);
    await setDeviceTools(ID, null);
    expect(entryOf(ID).tools).toBeUndefined();
  });
});

describe("AGT-04 — managed tokens", () => {
  it("AGT-04 — a managed device gets a prefixed token held in KV only (never in MCP_AUTH_TOKEN)", async () => {
    envVars.MCP_AUTH_TOKEN = TOKEN;
    const created = await createManagedDevice({ label: "Laptop", access: "memory" });
    expect(created.token.startsWith(MANAGED_TOKEN_PREFIX)).toBe(true);
    expect(created.token).toMatch(/^kbm_[a-f0-9]{64}$/);
    expect(isManagedToken(created.token)).toBe(true);
    expect(isManagedToken(TOKEN)).toBe(false);
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN]);
    expect(entryOf(created.tokenId)).toMatchObject({ managed: true, access: "memory" });
    expect(entryOf(created.tokenId).tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("AGT-04 — KV write failure ⇒ creation fails and no token is activated", async () => {
    envVars.MCP_AUTH_TOKEN = TOKEN;
    failSet = (k) => k.startsWith("devices:");
    await expect(createManagedDevice({ label: "Laptop", access: "memory" })).rejects.toThrow(
      /kv unavailable/
    );
    expect(envVars.MCP_AUTH_TOKEN).toBe(TOKEN);
    expect([...store.keys()]).toEqual([]);
  });

  it("AGT-04 — an entry that cannot be read back ⇒ creation fails, no token activated", async () => {
    envVars.MCP_AUTH_TOKEN = TOKEN;
    dropOnRead = (k) => k.startsWith("devices:");
    await expect(createManagedDevice({ label: "Laptop", access: "memory" })).rejects.toThrow(
      /could not be stored/
    );
    expect(envVars.MCP_AUTH_TOKEN).toBe(TOKEN);
  });

  it("AGT-04 — creating a key never needs the env store", async () => {
    envVars.MCP_AUTH_TOKEN = TOKEN;
    failEnvWrite = true;
    const created = await createManagedDevice({ label: "Laptop", access: "memory" });
    expect(envVars.MCP_AUTH_TOKEN).toBe(TOKEN);
    expect(entryOf(created.tokenId).managed).toBe(true);
  });

  it("AGT-04 — invalid settings are refused before anything is written", async () => {
    const bad: Parameters<typeof createManagedDevice>[0][] = [
      { label: "", access: "memory" },
      { label: "x", access: "everything" as unknown as "full" },
      { label: "x", access: "memory", vaultWrite: ["no-trailing-slash"] },
      { label: "x", access: "memory", approvalTtlSeconds: 5 },
      { label: "x", access: "memory", budgets: { outbound: -3 } },
      { label: "x", access: "memory", connectors: ["not-a-connector"] },
      { label: "x", access: "memory", expiresAt: "never" },
    ];
    for (const input of bad) {
      await expect(createManagedDevice(input), JSON.stringify(input)).rejects.toThrow();
    }
    expect(store.size).toBe(0);
    expect(envVars.MCP_AUTH_TOKEN).toBeUndefined();
  });

  it("AGT-04 — a managed token rotates into a managed token; so does a legacy one (A-01: KV only)", async () => {
    const created = await createManagedDevice({ label: "Laptop", access: "memory" });
    const rotated = await rotateDeviceToken(created.tokenId);
    expect(rotated.newToken).toMatch(/^kbm_[a-f0-9]{64}$/);
    expect(entryOf(rotated.newTokenId)).toMatchObject({
      managed: true,
      access: "memory",
      deviceId: created.deviceId,
    });

    envVars.MCP_AUTH_TOKEN = `${MAIN},${TOKEN}`;
    store.set(`devices:${ID}`, JSON.stringify({ label: "Old", createdAt: "2026-01-01" }));
    const legacy = await rotateDeviceToken(ID);
    expect(legacy.newToken).toMatch(/^kbm_[a-f0-9]{64}$/);
    expect(entryOf(legacy.newTokenId)).toMatchObject({ managed: true, access: "full" });
    // MCP_AUTH_TOKEN is never written by a rotation.
    expect(envVars.MCP_AUTH_TOKEN).toBe(`${MAIN},${TOKEN}`);
  });

  // Managed tokens listed in MCP_AUTH_TOKEN by earlier versions keep working.
  const LEGACY_MANAGED = `${MANAGED_TOKEN_PREFIX}${"e".repeat(64)}`;

  it("AGT-04 — a managed token whose entry is gone rotates into a locked entry, not a full one", async () => {
    envVars.MCP_AUTH_TOKEN = LEGACY_MANAGED;
    const created = { tokenId: tokenId(LEGACY_MANAGED) };
    const rotated = await rotateDeviceToken(created.tokenId);
    expect(entryOf(rotated.newTokenId)).toMatchObject({
      managed: true,
      access: "read",
      connectors: [],
    });
  });

  it("AGT-04 — an entry rebuilt from nothing for a managed token is locked, never full", async () => {
    envVars.MCP_AUTH_TOKEN = LEGACY_MANAGED;
    const created = { tokenId: tokenId(LEGACY_MANAGED) };
    // The entry is lost; the owner renames the device in the dashboard.
    await setDeviceLabel(created.tokenId, "Laptop again");
    expect(entryOf(created.tokenId)).toMatchObject({
      label: "Laptop again",
      managed: true,
      access: "read",
    });
    // Same when a corrupt entry is reset by a scope edit.
    store.set(`devices:${created.tokenId}`, "{not json");
    await setDeviceConnectors(created.tokenId, ["vault"]);
    expect(entryOf(created.tokenId)).toMatchObject({
      managed: true,
      access: "read",
      connectors: ["vault"],
    });
    // A legacy token keeps the historical behaviour.
    envVars.MCP_AUTH_TOKEN = `${envVars.MCP_AUTH_TOKEN},${TOKEN}`;
    await setDeviceLabel(ID, "Old laptop");
    expect(entryOf(ID).access).toBeUndefined();
    expect(entryOf(ID).managed).toBeUndefined();
  });

  it("AGT-04 — listDevices shows a managed token without an entry as refused, never as full", async () => {
    envVars.MCP_AUTH_TOKEN = LEGACY_MANAGED;
    const [row] = await listDevices();
    expect(row).toMatchObject({ managed: true, access: "read", connectors: [] });
    expect(row!.label).toMatch(/missing entry/);
  });
});

describe("AGT-06a — suspension and expiry in the device-state resolution", () => {
  const ok = (extra: Record<string, unknown>) =>
    parseDeviceEntry(JSON.stringify({ label: "Agent", createdAt: "2026-11-01", ...extra }));

  it("AGT-06a — deviceRefusalOf: revoked, suspended, expired, managed without an entry", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(deviceRefusalOf(ok({}), { now })).toBeNull();
    expect(deviceRefusalOf(ok({ revokedAt: "2026-11-01T00:00:00Z" }), { now })).toBe("revoked");
    expect(deviceRefusalOf(ok({ suspendedAt: "2026-11-01T00:00:00Z" }), { now })).toBe("suspended");
    expect(deviceRefusalOf(ok({ expiresAt: "2026-11-29T11:59:59Z" }), { now })).toBe("expired");
    expect(deviceRefusalOf(ok({ expiresAt: "2026-11-29T12:00:00Z" }), { now })).toBe("expired");
    expect(deviceRefusalOf(ok({ expiresAt: "2026-11-29T12:00:01Z" }), { now })).toBeNull();
    expect(deviceRefusalOf({ kind: "absent" }, { managed: true })).toBe("missing_entry");
    expect(deviceRefusalOf({ kind: "corrupt" }, { managed: true })).toBe("missing_entry");
    // Legacy tokens: no entry = served (full), as before.
    expect(deviceRefusalOf({ kind: "absent" })).toBeNull();
    expect(deviceRefusalOf({ kind: "absent" }, { managed: false })).toBeNull();
  });

  it("AGT-06a — deviceAccessFromState refuses a suspended or expired device like a revoked one", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(deviceAccessFromState(ok({ suspendedAt: "2026-11-01T00:00:00Z" }))).toBe("revoked");
    expect(deviceAccessFromState(ok({ expiresAt: "2020-01-01T00:00:00Z" }), { now })).toBe(
      "revoked"
    );
    expect(deviceAccessFromState({ kind: "absent" }, { managed: true })).toBe("revoked");
    expect(deviceAccessFromState({ kind: "absent" })).toBeNull();
    expect(deviceAccessFromState(ok({ connectors: ["vault"] }))).toEqual(["vault"]);
  });

  it("AGT-06a — suspend refuses every resolver; resume restores identical settings", async () => {
    envVars.MCP_AUTH_TOKEN = TOKEN;
    seed(ID, { suspendedAt: undefined, skillTags: ["work"], profile: "work" });
    const before = entryOf(ID);

    await suspendDevice(ID);
    expect(entryOf(ID).suspendedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(await getDeviceConnectors(ID)).toEqual([]);
    expect(await getDeviceSkillTagsFrom(ID, kvView)).toEqual([]);
    expect(await getDeviceAccessLevelFrom(ID, kvView)).toBe("read");
    expect(await getDeviceMetaFrom(ID, kvView)).toEqual({ label: null, profile: null });
    // Suspending twice keeps the first date.
    const at = entryOf(ID).suspendedAt;
    await suspendDevice(ID);
    expect(entryOf(ID).suspendedAt).toBe(at);
    // Still listed, so the owner can resume it.
    expect((await listDevices())[0]).toMatchObject({ suspendedAt: at, access: "assist" });

    await resumeDevice(ID);
    expect(entryOf(ID)).toEqual(before);
    expect(await getDeviceConnectors(ID)).toEqual(["google"]);
    expect(await getDeviceAccessLevelFrom(ID, kvView)).toBe("assist");
    expect(await getDeviceMetaFrom(ID, kvView)).toEqual({ label: "Agent", profile: "work" });
  });

  it("AGT-06a — an expiry in the past refuses; clearing it restores", async () => {
    seed(ID, { suspendedAt: undefined, expiresAt: undefined });
    await setDeviceExpiry(ID, "2020-01-01");
    expect(entryOf(ID).expiresAt).toBe("2020-01-01T00:00:00.000Z");
    expect(await getDeviceConnectors(ID)).toEqual([]);
    expect(await getDeviceAccessLevelFrom(ID, kvView)).toBe("read");
    await setDeviceExpiry(ID, null);
    expect(entryOf(ID).expiresAt).toBeUndefined();
    expect(await getDeviceAccessLevelFrom(ID, kvView)).toBe("assist");
    await setDeviceExpiry(ID, "2099-06-01T10:00:00Z");
    expect(await getDeviceAccessLevelFrom(ID, kvView)).toBe("assist");
  });
});

describe("AGT-05 — a key that opens the dashboard cannot become an unattended assistant", () => {
  it("AGT-05 — setting assist is refused for an admin token id, with guidance", async () => {
    // No ADMIN_AUTH_TOKEN: the MCP token also opens the dashboard.
    envVars.MCP_AUTH_TOKEN = TOKEN;
    store.set(`devices:${ID}`, JSON.stringify({ label: "Main", createdAt: "2026-01-01" }));
    const err = await setDeviceAccessLevel(ID, "assist").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdminTokenAssistError);
    expect((err as Error).message).toMatch(/separate ADMIN_AUTH_TOKEN/);
    expect(accessLevelOf(entryOf(ID))).toBe("full");
    // The other levels are still settable.
    await setDeviceAccessLevel(ID, "memory");
    expect(entryOf(ID).access).toBe("memory");
  });

  it("AGT-05 — with a separate admin token, a device key may be set to assist", async () => {
    envVars.MCP_AUTH_TOKEN = TOKEN;
    envVars.ADMIN_AUTH_TOKEN = "d".repeat(64);
    store.set(`devices:${ID}`, JSON.stringify({ label: "Agent", createdAt: "2026-01-01" }));
    await setDeviceAccessLevel(ID, "assist");
    expect(entryOf(ID).access).toBe("assist");
    // …but never the admin token itself.
    await expect(setDeviceAccessLevel(tokenId("d".repeat(64)), "assist")).rejects.toBeInstanceOf(
      AdminTokenAssistError
    );
  });

  it("AGT-05 — a NEW managed assist device is accepted even while MCP tokens open the dashboard: it never opens it", async () => {
    envVars.MCP_AUTH_TOKEN = TOKEN;
    const created = await createManagedDevice({ label: "CoS", access: "assist" });
    expect(entryOf(created.tokenId).access).toBe("assist");
    expect(envVars.MCP_AUTH_TOKEN).toBe(TOKEN);
  });
});

// Lot A3 made `assist` selectable on the consent page (ASSIST_LEVEL_SELECTABLE):
// this block used to assert that a new client asking for it got "read".
describe("AGT-01 — assist through the OAuth consent", () => {
  it("AGT-01 — a new OAuth client asking for assist gets it (selectable since lot A3)", async () => {
    await createOAuthDevice({
      id: "0f0f0f0f",
      label: "Agent",
      clientId: "kc_new",
      clientName: "Agent",
      connectors: null,
      skillTags: null,
      profile: null,
      access: "assist",
    });
    expect(entryOf("0f0f0f0f").access).toBe("assist");
  });

  it("AGT-01 — a device that already is assist keeps it on re-consent", async () => {
    seed("0a0b0c0d", {
      oauth: { clientId: "kc_x", clientName: "Agent" },
      suspendedAt: undefined,
    });
    await applyOAuthConsent({
      fallbackId: "0e0e0e0e",
      label: "Agent",
      clientId: "kc_x",
      clientName: "Agent",
      skillTags: null,
      profile: null,
      access: "assist",
    });
    expect(entryOf("0a0b0c0d").access).toBe("assist");
  });
});

describe("A-01 — managed keys listed in MCP_AUTH_TOKEN move to their KV entry", () => {
  const MAIN_KEY = "f".repeat(64);
  const ENV_MANAGED = `${MANAGED_TOKEN_PREFIX}${"9".repeat(64)}`;
  const ENV_ID = tokenId(ENV_MANAGED);
  const rootKv = {
    kind: "filesystem" as const,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => void store.set(k, v),
    delete: async (k: string) => void store.delete(k),
    list: async () => [...store.keys()],
    compareAndSet: async (k: string, expected: string, v: string) => {
      if (store.get(k) !== expected) return false;
      store.set(k, v);
      return true;
    },
  };

  beforeEach(() => {
    __resetEnvManagedMigrationForTests();
    envVars.MCP_AUTH_TOKEN = `${MAIN_KEY},${ENV_MANAGED}`;
  });

  it("writes the key hash into the entry once; the key then resolves from KV alone", async () => {
    store.set(
      `devices:${ENV_ID}`,
      JSON.stringify({
        label: "Old laptop",
        createdAt: "2026-10-01",
        managed: true,
        access: "memory",
      })
    );
    expect(await resolveManagedKvToken(ENV_MANAGED, rootKv)).toBeNull();
    expect(await migrateEnvManagedKeys(rootKv)).toBe(1);
    expect(entryOf(ENV_ID)).toMatchObject({ label: "Old laptop", access: "memory", managed: true });
    expect(entryOf(ENV_ID).tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await resolveManagedKvToken(ENV_MANAGED, rootKv)).toBe(ENV_ID);
    // Idempotent, even after a restart of the process.
    __resetEnvManagedMigrationForTests();
    expect(await migrateEnvManagedKeys(rootKv)).toBe(0);
    // Never touches the env list, nor the main key.
    expect(envVars.MCP_AUTH_TOKEN).toBe(`${MAIN_KEY},${ENV_MANAGED}`);
    expect(store.has(`devices:${tokenId(MAIN_KEY)}`)).toBe(false);
  });

  it("leaves a revoked key revoked and creates nothing for a key without an entry", async () => {
    expect(await migrateEnvManagedKeys(rootKv)).toBe(0);
    expect(store.has(`devices:${ENV_ID}`)).toBe(false);
    __resetEnvManagedMigrationForTests();
    store.set(
      `devices:${ENV_ID}`,
      JSON.stringify({ label: "Gone", createdAt: "2026-10-01", revokedAt: "2026-11-01" })
    );
    expect(await migrateEnvManagedKeys(rootKv)).toBe(0);
    expect(entryOf(ENV_ID).tokenHash).toBeUndefined();
    expect(await resolveManagedKvToken(ENV_MANAGED, rootKv)).toBeNull();
  });

  it("D-05 — an update never undoes a revocation written meanwhile", async () => {
    envVars.MCP_AUTH_TOKEN = `${MAIN_KEY},${TOKEN}`;
    store.set(`devices:${ID}`, JSON.stringify({ label: "Agent", createdAt: "2026-10-01" }));
    // The revocation lands between the rename's read and its write: the
    // context store has no compareAndSet here, so the writer re-reads.
    let revokedOnce = false;
    dropOnRead = null;
    const realGet = store.get.bind(store);
    const spy = vi.spyOn(store, "get").mockImplementation((k: string) => {
      const v = realGet(k);
      if (!revokedOnce && k === `devices:${ID}`) {
        revokedOnce = true;
        store.set(k, JSON.stringify({ label: "Agent", createdAt: "2026-10-01", revokedAt: "now" }));
      }
      return v;
    });
    try {
      await setDeviceLabel(ID, "Renamed");
    } finally {
      spy.mockRestore();
    }
    expect(entryOf(ID)).toMatchObject({ label: "Renamed", revokedAt: "now" });
  });
});
