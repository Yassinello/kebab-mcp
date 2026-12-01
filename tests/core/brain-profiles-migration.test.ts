/**
 * PRF-08 (profiles spec §5) — the equality test of the migration.
 *
 * On a sample KV, for every key and every tool of the registry: the gate's
 * decision, whether the call needs approval, the output of my_context, the
 * skills listed, the readable and writable folders and the budgets are the
 * same before and after the migration; two passes give the same state.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();
let envVars: Record<string, string> = {};

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => mem.kv,
  getTenantKVStore: (t: string | null) =>
    t === null
      ? mem.kv
      : new (class {
          get = (k: string) => mem.kv.get(`tenant:${t}:${k}`);
          set = (k: string, v: string) => mem.kv.set(`tenant:${t}:${k}`, v);
        })(),
}));

let tenant: string | null = null;
vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => mem.kv,
  getCurrentTenantId: () => tenant,
}));

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (key: string) => envVars[key],
}));

vi.mock("@/core/env-store", () => ({
  getEnvStore: () => ({ write: async () => undefined }),
}));

vi.mock("@/core/first-run", () => ({
  getBootstrapAuthToken: () => null,
  isClaimer: async () => false,
}));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "System/context.md", displayName: "Ana" }),
}));

vi.mock("@/connectors/vault/lib/select", () => ({
  getVaultBackend: () => ({
    read: async (path: string) => ({ content: `# About me (vault ${path})`, sha: "1" }),
  }),
}));

import { runBrainProfilesMigration } from "@/core/brain-profiles-migration";
import {
  BRAIN_PROFILES_MAX,
  listBrainProfiles,
  registryTools,
  synthesizedDefaultProfile,
  updateBrainProfile,
  type BrainProfile,
  type RegistryTool,
} from "@/core/brain-profiles";
import {
  isConnectorAllowed,
  isSkillVisible,
  resolveCallerMeta,
  resolveTokenAccess,
  resolveTokenSkillScope,
  resolveTokenStanding,
  runWithCallerMeta,
} from "@/core/token-scope";
import { toolGateContext } from "@/core/tool-gate-context";
import { decideToolAccess, needsTransportApproval } from "@/core/tool-access";
import { handleMyContext } from "@/connectors/context/tools/my-context";
import { saveProfile, KV_CONTEXT_MODE } from "@/core/profiles";
import { CHIEF_OF_STAFF_PRESET, presetDeviceSettings } from "@/core/device-presets";
import { tokenId } from "@/core/auth";

const AT = "2026-11-01T00:00:00.000Z";
const MAIN = "f".repeat(64);
const MAIN_ID = tokenId(MAIN);

/** Sample skills (tags) whose visibility is compared. */
const SKILL_TAGS = [["perso"], ["work"], ["perso", "work"], []];

interface Case {
  id: string;
  entry?: Record<string, unknown> | string;
  managed?: boolean;
  twin?: boolean;
}

const hex = (n: number) => n.toString(16).padStart(8, "0");

function put(id: string, e: Record<string, unknown> | string): void {
  mem.map.set(
    `devices:${id}`,
    typeof e === "string" ? e : JSON.stringify({ label: `Client ${id}`, createdAt: AT, ...e })
  );
}

let tools: RegistryTool[] = [];

/** What a key gets, in every respect the spec lists. */
async function observe(c: Case): Promise<unknown> {
  const opts = { managed: c.managed === true };
  const [standing, access, scope, meta] = await Promise.all([
    resolveTokenStanding(c.id, opts),
    resolveTokenAccess(c.id, opts),
    resolveTokenSkillScope(c.id),
    resolveCallerMeta(c.id, opts),
  ]);
  const connectors =
    access.kind === "scoped"
      ? access.connectors
      : access.kind === "full"
        ? null
        : new Set<string>();
  const gate = { ...toolGateContext(meta, { transport: true }), rules: meta.rules ?? undefined };
  const decisions = tools.map(({ tool, connectorId }) => {
    if (!isConnectorAllowed(connectors, connectorId)) return `${tool.name}:out`;
    const d = decideToolAccess(tool, gate, connectorId);
    const approval = d.allowed && needsTransportApproval(tool, meta.access);
    return `${tool.name}:${d.allowed ? (approval ? "approval" : "ok") : d.reason}`;
  });
  const context = await runWithCallerMeta(meta, () => handleMyContext());
  return {
    standing,
    access: access.kind === "revoked" ? access : access.kind,
    connectors: connectors ? [...connectors].sort() : null,
    level: meta.access,
    decisions,
    context,
    skills: SKILL_TAGS.map((t) => isSkillVisible(t, scope)),
    vaultRead: meta.vaultRead ?? null,
    vaultWrite: meta.vaultWrite ?? null,
    budgets: meta.budgets ?? null,
    approvalTtlSeconds: meta.approvalTtlSeconds ?? null,
    profiles: [meta.profile, meta.profiles],
  };
}

async function sample(): Promise<Case[]> {
  const cos = await presetDeviceSettings(CHIEF_OF_STAFF_PRESET, "Captain");
  const cases: Case[] = [
    // The main key without an entry, and a static token without one.
    { id: MAIN_ID },
    { id: hex(1) },
    { id: hex(2), entry: {} }, // no restriction
    { id: hex(3), entry: { access: "assist", tools: ["vault_read"], vaultWrite: ["Agents/a/"] } },
    { id: hex(4), entry: { access: "assist", tools: ["vault_read"] } },
    {
      id: hex(5),
      entry: {
        access: "assist",
        oauth: { clientId: "c5", clientName: "Bot" },
        writeAllowed: false,
      },
    },
    { id: hex(6), entry: { oauth: { clientId: "c6", clientName: "Claude" } } }, // OAuth read
    {
      id: hex(7),
      entry: {
        oauth: { clientId: "c7", clientName: "GPT" },
        access: "memory",
        writeAllowed: false,
      },
    },
    { id: hex(8), entry: { access: "read", connectors: ["vault"], skillTags: ["perso"] } },
    { id: hex(9), entry: { access: "read", connectors: ["vault"], skillTags: ["perso"] } }, // twin of 8
    { id: hex(10), entry: { profile: "work" } },
    { id: hex(11), entry: { profiles: ["work", "default"] } },
    { id: hex(12), entry: { profiles: ["a", "b", "c", "d", "e"] } },
    { id: hex(13), entry: { profile: "gone" } },
    { id: hex(14), entry: { profiles: ["gone", "work"], connectors: [] } },
    {
      id: hex(15),
      managed: true,
      entry: {
        access: "assist",
        managed: true,
        deviceId: "dev_cos00001",
        tools: cos.tools,
        vaultWrite: cos.vaultWrite,
        approvalTtlSeconds: cos.approvalTtlSeconds,
        budgets: cos.budgets,
        profiles: ["default", "cos-rules"],
      },
    },
    { id: hex(16), entry: "{not json" }, // unreadable
    {
      id: hex(17),
      managed: true,
      entry: { access: "full", managed: true, deviceId: "dev_man00001" },
    },
    { id: hex(18), entry: { access: "memory", suspendedAt: AT } },
    { id: hex(19), entry: { access: "memory", revokedAt: AT } },
    { id: hex(20), entry: { access: "read" }, twin: true }, // tenant twin
    { id: hex(22), entry: { skillTags: [] } }, // empty ≠ absent
    {
      id: hex(23),
      entry: { access: "full", expiresAt: "2099-01-01T00:00:00Z", budgets: { outbound: 1 } },
    },
  ];
  for (const c of cases) {
    if (c.entry !== undefined) put(c.id, c.entry);
    if (c.twin) {
      mem.map.set(
        `tenant:acme:devices:${c.id}`,
        JSON.stringify({ label: "twin", createdAt: AT, access: "full" })
      );
    }
  }
  return cases;
}

async function observeAll(cases: Case[]): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const c of cases) out.push(await observe(c));
  return out;
}

function kvState(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of [...mem.map].sort(([a], [b]) => a.localeCompare(b))) {
    if (k.includes("migration:lock")) continue;
    // createdAt / updatedAt of new profiles are the only time-dependent parts.
    out[k] = v;
  }
  return out;
}

async function seedDocs(): Promise<void> {
  await saveProfile("default", "# About me");
  for (const n of ["work", "a", "b", "c", "d", "e", "cos-rules"]) await saveProfile(n, `# ${n}`);
}

beforeEach(async () => {
  mem.reset();
  tenant = null;
  envVars = { MCP_AUTH_TOKEN: `${MAIN},${"1".repeat(64)}`, ADMIN_AUTH_TOKEN: "admin" };
  if (tools.length === 0) tools = await registryTools();
});

describe("PRF-08 — the migration widens nothing", () => {
  it("every key: same decisions, context, skills, folders and budgets; two passes, one state", async () => {
    await seedDocs();
    const cases = await sample();
    const before = await observeAll(cases);
    const report = await runBrainProfilesMigration();
    const after = await observeAll(cases);
    for (let i = 0; i < cases.length; i++) {
      expect({ id: cases[i]!.id, ...(after[i] as object) }).toEqual({
        id: cases[i]!.id,
        ...(before[i] as object),
      });
    }
    // What was bound and what was left as it is.
    const bound = (id: string) =>
      (JSON.parse(mem.map.get(`devices:${id}`) ?? "{}") as { profileId?: string }).profileId;
    expect(bound(MAIN_ID)).toBe("default");
    expect(mem.map.has(`devices:${hex(1)}`)).toBe(false); // token without entry: untouched
    expect(bound(hex(2))).toBe("default");
    expect(bound(hex(8))).toBe(bound(hex(9))); // two identical clients, one profile
    expect(bound(hex(8))).toMatch(/^m-[0-9a-f]{8}$/);
    expect(bound(hex(18))).toMatch(/^m-/); // suspended: migrated, still refused
    expect(bound(hex(19))).toBeUndefined(); // revoked
    expect(bound(hex(20))).toBeUndefined(); // tenant twin
    expect(mem.map.get(`devices:${hex(16)}`)).toBe("{not json"); // unreadable
    expect(report.skipped).toEqual(
      expect.arrayContaining([
        { id: hex(16), reason: "unreadable" },
        { id: hex(20), reason: "tenant_twin" },
      ])
    );
    // Only profileId was added.
    const e8 = JSON.parse(mem.map.get(`devices:${hex(8)}`)!) as Record<string, unknown>;
    expect(e8).toEqual({
      label: `Client ${hex(8)}`,
      createdAt: AT,
      access: "read",
      connectors: ["vault"],
      skillTags: ["perso"],
      profileId: bound(hex(8)),
    });
    // Profile names: the mode label when only the mode is set, else the first client.
    const profiles = await listBrainProfiles();
    const byId = new Map(profiles.map((p) => [p.id, p]));
    expect(byId.get(bound(hex(18))!)?.name).toBe("Notes only");
    expect(byId.get(bound(hex(8))!)?.name).toBe(`Client ${hex(8)}`);
    expect(byId.get(bound(hex(8))!)).toMatchObject({ origin: "migration", rules: {} });

    // Deterministic and re-runnable: a second pass changes nothing.
    const state = kvState();
    const second = await runBrainProfilesMigration();
    expect(second.bound).toEqual([]);
    expect(kvState()).toEqual(state);
    expect(await observeAll(cases)).toEqual(before);
  });

  it("About you in vault mode: my_context is unchanged", async () => {
    await seedDocs();
    mem.map.set(KV_CONTEXT_MODE, "vault");
    const cases = await sample();
    const before = await observeAll(cases);
    await runBrainProfilesMigration();
    expect(await observeAll(cases)).toEqual(before);
  });

  it(`beyond ${BRAIN_PROFILES_MAX} profiles, the other entries stay as they are`, async () => {
    const cases: Case[] = [];
    for (let i = 0; i < BRAIN_PROFILES_MAX + 5; i++) {
      const id = hex(0x100 + i);
      put(id, { access: "read", skillTags: [`t${i}`] });
      cases.push({ id });
    }
    const before = await observeAll(cases);
    const report = await runBrainProfilesMigration();
    expect(await observeAll(cases)).toEqual(before);
    expect((await listBrainProfiles()).length).toBe(BRAIN_PROFILES_MAX);
    expect(report.skipped.filter((s) => s.reason === "over_cap")).toHaveLength(6);
  });

  it("the main key with settings follows rule 2; a profile edited since is not reused", async () => {
    put(MAIN_ID, { access: "read" });
    put(hex(2), { access: "read" });
    const cases = [{ id: MAIN_ID }, { id: hex(2) }, { id: hex(3) }];
    await runBrainProfilesMigration();
    const pid = (JSON.parse(mem.map.get(`devices:${MAIN_ID}`)!) as { profileId: string }).profileId;
    expect(pid).toMatch(/^m-/);
    // The owner widens that profile; a new client with the same fingerprint is not bound to it.
    await updateBrainProfile(pid, { mode: "full" });
    put(hex(3), { access: "read" });
    const before = await observe(cases[2]!);
    await runBrainProfilesMigration();
    expect(JSON.parse(mem.map.get(`devices:${hex(3)}`)!)).not.toHaveProperty("profileId");
    expect(await observe(cases[2]!)).toEqual(before);
  });

  it("rollback then update again: the profile applies, legacy edits never widen it", async () => {
    await seedDocs();
    put(hex(2), { access: "read", connectors: ["vault"] });
    const c = { id: hex(2) };
    const before = await observe(c);
    await runBrainProfilesMigration();
    const pid = (JSON.parse(mem.map.get(`devices:${hex(2)}`)!) as { profileId: string }).profileId;
    // A profile write mirrors its values on the legacy fields (§4.5).
    await updateBrainProfile(pid, { rules: { vault_delete: "blocked" } });
    const mirrored = JSON.parse(mem.map.get(`devices:${hex(2)}`)!) as Record<string, unknown>;
    expect(mirrored).toMatchObject({ access: "read", connectors: ["vault"], profileId: pid });
    expect(mirrored.tools as string[]).not.toContain("vault_delete");
    // The previous version ignores profileId and reads the mirror: never more.
    const { profileId: _p, ...legacy } = mirrored;
    put(hex(4), legacy);
    const old = (await observe({ id: hex(4) })) as { decisions: string[] };
    const now = (await observe(c)) as { decisions: string[] };
    old.decisions.forEach((d, i) => {
      if (d.endsWith(":ok")) expect(now.decisions[i]).toBe(d);
    });
    // It edits the legacy fields; the new version, back, keeps the profile.
    const { connectors: _c, ...wider } = mirrored;
    put(hex(2), { ...wider, access: "full" });
    await runBrainProfilesMigration();
    const back = (await observe(c)) as { decisions: string[]; level: string };
    expect(back.level).toBe("read");
    expect(back.decisions).toEqual(now.decisions);
    expect((before as { level: string }).level).toBe("read");
  });
});

describe("PRF-08 — AGT-05 and concurrent writers (security review)", () => {
  /** Store `default` as the owner left it (written as is, past the store's own checks). */
  function storeDefault(over: Partial<BrainProfile>): void {
    mem.map.set(
      "brainprofile:default",
      JSON.stringify({ ...synthesizedDefaultProfile(), origin: "owner", ...over })
    );
  }

  /** The MCP keys also open the dashboard: no ADMIN_AUTH_TOKEN (dev / fallback). */
  function mcpKeysOpenDashboard(): void {
    delete envVars.ADMIN_AUTH_TOKEN;
  }

  it("AGT-05 — the main key without an entry is not bound to an Asks first default", async () => {
    mcpKeysOpenDashboard();
    storeDefault({ mode: "assist" });
    const report = await runBrainProfilesMigration();
    expect(mem.map.has(`devices:${MAIN_ID}`)).toBe(false);
    expect(report.bound).not.toContain(MAIN_ID);
    expect(report.skipped).toContainEqual({ id: MAIN_ID, reason: "not_representable" });
    // Still served as today: no entry = full, never Asks first.
    expect((await resolveCallerMeta(MAIN_ID)).access).toBe("full");
  });

  it("AGT-05 — the main key with an empty entry is not bound to an Asks first default", async () => {
    mcpKeysOpenDashboard();
    storeDefault({ mode: "assist" });
    put(MAIN_ID, {});
    const report = await runBrainProfilesMigration();
    expect(JSON.parse(mem.map.get(`devices:${MAIN_ID}`)!)).not.toHaveProperty("profileId");
    expect(report.skipped).toContainEqual({ id: MAIN_ID, reason: "not_representable" });
    expect((await resolveCallerMeta(MAIN_ID)).access).toBe("full");
  });

  it("AGT-05 / A-01 — only the main key opens the dashboard: a second MCP key may be Asks first", async () => {
    mcpKeysOpenDashboard();
    const second = tokenId("1".repeat(64)); // the second MCP_AUTH_TOKEN key
    put(second, { access: "assist", tools: ["vault_read"] });
    const report = await runBrainProfilesMigration();
    // A device key never opens the dashboard (A-01), so it is no dashboard key.
    expect(report.skipped).not.toContainEqual({ id: second, reason: "not_representable" });
    expect(JSON.parse(mem.map.get(`devices:${second}`)!)).toHaveProperty("profileId");
  });

  it("AGT-05 — with a separate dashboard token, the main key is bound to default as before", async () => {
    storeDefault({ mode: "assist" });
    const report = await runBrainProfilesMigration();
    expect(report.bound).toContain(MAIN_ID);
  });

  /**
   * A writer (revoke, suspend) that lands right before the migration's own
   * write — after its last read. `field` is added to the stored entry then.
   */
  async function withWriteLanding(
    id: string,
    field: Record<string, unknown>,
    fn: () => Promise<unknown>
  ): Promise<void> {
    const key = `devices:${id}`;
    const { set, compareAndSet } = mem.kv;
    let landed = false;
    const land = (k: string) => {
      if (landed || k !== key) return;
      landed = true;
      const cur = JSON.parse(mem.map.get(key)!) as Record<string, unknown>;
      mem.map.set(key, JSON.stringify({ ...cur, ...field }));
    };
    mem.kv.set = async (k, v, ttl) => {
      land(k);
      return set(k, v, ttl);
    };
    mem.kv.compareAndSet = async (k, e, v) => {
      land(k);
      return compareAndSet(k, e, v);
    };
    try {
      await fn();
    } finally {
      mem.kv.set = set;
      mem.kv.compareAndSet = compareAndSet;
    }
    expect(landed).toBe(true);
  }

  it("rule 3 — a revoke landing right before the write is never undone", async () => {
    put(hex(2), { access: "read" });
    await withWriteLanding(hex(2), { revokedAt: AT }, () => runBrainProfilesMigration());
    const e = JSON.parse(mem.map.get(`devices:${hex(2)}`)!) as Record<string, unknown>;
    expect(e.revokedAt).toBe(AT);
    expect(e).not.toHaveProperty("profileId");
  });

  it("rule 3 — a suspension landing right before the write is kept; the entry is bound from its fresh value", async () => {
    put(hex(2), { access: "read" });
    await withWriteLanding(hex(2), { suspendedAt: AT }, () => runBrainProfilesMigration());
    const e = JSON.parse(mem.map.get(`devices:${hex(2)}`)!) as Record<string, unknown>;
    expect(e.suspendedAt).toBe(AT);
    expect(e.profileId).toMatch(/^m-/);
    expect(e).toMatchObject({ access: "read", label: `Client ${hex(2)}`, createdAt: AT });
  });

  it("rule 3 — without compare-and-set, a change made meanwhile is re-read, never overwritten", async () => {
    put(hex(2), { access: "read", skillTags: ["perso"] });
    const store = mem.kv as Partial<typeof mem.kv>;
    const cas = mem.kv.compareAndSet;
    delete store.compareAndSet;
    // The owner renames the client while the pass creates its profile.
    const { get } = mem.kv;
    let reads = 0;
    mem.kv.get = async (k) => {
      const v = await get(k);
      if (k === `devices:${hex(2)}` && ++reads === 1) {
        mem.map.set(k, JSON.stringify({ ...JSON.parse(v!), label: "Renamed" }));
      }
      return v;
    };
    try {
      await runBrainProfilesMigration();
    } finally {
      mem.kv.get = get;
      mem.kv.compareAndSet = cas;
    }
    const e = JSON.parse(mem.map.get(`devices:${hex(2)}`)!) as Record<string, unknown>;
    expect(e).toMatchObject({ label: "Renamed", access: "read", skillTags: ["perso"] });
    expect(e.profileId).toMatch(/^m-/);
  });
});
