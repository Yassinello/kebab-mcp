/**
 * PRF-09 / PRF-07 (profiles spec §6.3, §4.1) — the admin profile API and
 * the device action `set-profile-id`:
 *   - GET list (with clients), POST create, GET / PATCH / DELETE one,
 *     the permission grid, the diff of a draft;
 *   - writes and `set-profile-id` need the browser session: a key in an
 *     Authorization header is refused (403) and nothing changes;
 *   - the old setting actions on a bound client answer 409 uses_profile.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();
let envVars: Record<string, string> = {};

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

vi.mock("@/core/first-run", async (orig) => ({
  ...(await orig<typeof import("@/core/first-run")>()),
  getBootstrapAuthToken: () => null,
  isClaimer: async () => false,
  rehydrateBootstrapAsync: async () => undefined,
}));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "System/context.md", displayName: "Ana" }),
}));

import { GET as LIST, POST as CREATE } from "../../app/api/admin/profiles/route";
import { GET as READ, PATCH, DELETE } from "../../app/api/admin/profiles/[id]/route";
import { GET as GRID } from "../../app/api/admin/profiles/[id]/permissions/route";
import { POST as DIFF } from "../../app/api/admin/profiles/[id]/diff/route";
import { GET as PREVIEW } from "../../app/api/admin/profiles/[id]/preview/route";
import { GET as DEVICES, POST as DEVICE_ACTION } from "../../app/api/admin/devices/route";
import { tokenId } from "@/core/auth";
import { saveProfile } from "@/core/profiles";

const ADMIN = "admin-token-for-profile-tests";
const ORIGIN = "https://kebab.test";
const MAIN = "a".repeat(64);
const OTHER = "b".repeat(64);
const MAIN_ID = tokenId(MAIN);
const OTHER_ID = tokenId(OTHER);

function headers(opts: { bearer?: boolean } = {}): Record<string, string> {
  return opts.bearer
    ? { "content-type": "application/json", host: "kebab.test", authorization: `Bearer ${ADMIN}` }
    : {
        "content-type": "application/json",
        host: "kebab.test",
        cookie: `kebab_admin_token=${ADMIN}`,
        "sec-fetch-site": "same-origin",
        origin: ORIGIN,
      };
}

type Handler = (req: Request, ctx?: unknown) => Promise<Response>;

function call(
  handler: Handler,
  method: string,
  path: string,
  body?: unknown,
  opts: { bearer?: boolean; id?: string } = {}
): Promise<Response> {
  const req = new Request(`${ORIGIN}${path}`, {
    method,
    headers: headers(opts),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return handler(req, { params: Promise.resolve({ id: opts.id ?? "" }) });
}

function entry(id: string): Record<string, unknown> {
  return JSON.parse(mem.map.get(`devices:${id}`) ?? "null") as Record<string, unknown>;
}

beforeEach(() => {
  mem.reset();
  envVars = {
    ADMIN_AUTH_TOKEN: ADMIN,
    KEBAB_PUBLIC_URL: ORIGIN,
    MCP_AUTH_TOKEN: `${MAIN},${OTHER}`,
  };
  mem.map.set(
    `devices:${OTHER_ID}`,
    JSON.stringify({ label: "Bot", createdAt: "2026-11-01T00:00:00.000Z", access: "read" })
  );
});

async function create(body: Record<string, unknown>) {
  const res = await call(CREATE, "POST", "/api/admin/profiles", body);
  expect(res.status).toBe(201);
  return ((await res.json()) as { profile: { id: string } }).profile;
}

describe("PRF-09 — /api/admin/profiles", () => {
  it("GET lists the profiles with their clients, after the migration", async () => {
    const res = await call(LIST, "GET", "/api/admin/profiles");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      profiles: { id: string; mode: string; custom: boolean; clients: { id: string }[] }[];
      approvalMode: string;
      defaultProfileId: string;
    };
    expect(body.approvalMode).toBe("link");
    expect(body.defaultProfileId).toBe("default");
    const def = body.profiles.find((p) => p.id === "default")!;
    expect(def).toMatchObject({
      name: "Chief of Staff",
      role: null,
      mode: "full",
      custom: false,
      summary: "As its mode",
    });
    expect(def.clients).toEqual([
      {
        id: MAIN_ID,
        // No label of its own: named "Main key" (review).
        label: "Main key",
        clientName: null,
        kind: "token",
        lastSeenAt: null,
        suspended: false,
        mainKey: true,
      },
    ]);
    const migrated = body.profiles.find((p) => p.id.startsWith("m-"))!;
    expect(migrated).toMatchObject({ mode: "read", origin: "migration", name: "Read only" });
    expect(migrated.clients.map((c) => c.id)).toEqual([OTHER_ID]);
  });

  it("Review — a new Asks first profile is not Custom; the summary counts what changes", async () => {
    await create({ name: "Captain", mode: "assist" });
    const captain = await create({ name: "Tuned", mode: "full" });
    const patch = await call(
      PATCH,
      "PATCH",
      `/api/admin/profiles/${captain.id}`,
      {
        rules: { vault_write: "approval", vault_delete: "blocked" },
        groupRules: { "google:write": "approval" },
        connectors: ["vault", "google"],
      },
      { id: captain.id }
    );
    expect(patch.status).toBe(200);
    const body = (await (await call(LIST, "GET", "/api/admin/profiles")).json()) as {
      profiles: { id: string; custom: boolean; summary: string }[];
    };
    const byId = new Map(body.profiles.map((p) => [p.id, p]));
    expect(byId.get("captain")).toMatchObject({ custom: false, summary: "As its mode" });
    expect(byId.get("tuned")).toMatchObject({
      custom: true,
      summary: "Asks before 1 tool, 1 group · 1 blocked · Only 2 apps",
    });
  });

  it("POST creates (201); 400 with the field on a bad value; 403 with a key in a header", async () => {
    const p = await create({ name: "Captain", mode: "assist", role: "chief of staff" });
    expect(p).toMatchObject({ id: "captain", mode: "assist", role: "chief of staff" });
    const bad = await call(CREATE, "POST", "/api/admin/profiles", { name: "", mode: "read" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_profile", field: "name" });
    const bearer = await call(
      CREATE,
      "POST",
      "/api/admin/profiles",
      { name: "Sneaky", mode: "full" },
      { bearer: true }
    );
    expect(bearer.status).toBe(403);
    expect(await bearer.json()).toMatchObject({ error: "browser_session_required" });
    expect(mem.map.has("brainprofile:sneaky")).toBe(false);
  });

  it("GET one, PATCH (validated, mirrored), DELETE (in use → 409, default → 409, else 204)", async () => {
    await saveProfile("work", "# Work");
    const p = await create({ name: "Notes", mode: "memory" });
    const read = await call(READ, "GET", `/api/admin/profiles/${p.id}`, undefined, { id: p.id });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      profile: { id: p.id },
      clients: [],
      contextDocs: [],
    });

    // Bind a client, then edit the profile: its entry mirrors it.
    const bind = await call(DEVICE_ACTION, "POST", "/api/admin/devices", {
      action: "set-profile-id",
      id: OTHER_ID,
      profileId: p.id,
    });
    expect(bind.status).toBe(200);
    const patch = await call(
      PATCH,
      "PATCH",
      `/api/admin/profiles/${p.id}`,
      { connectors: ["vault"], contextDocs: ["work"], id: "ignored" },
      { id: p.id }
    );
    expect(patch.status).toBe(200);
    expect(entry(OTHER_ID)).toMatchObject({
      profileId: p.id,
      access: "memory",
      connectors: ["vault"],
      profile: "work",
    });
    const got = (await (
      await call(READ, "GET", `/api/admin/profiles/${p.id}`, undefined, { id: p.id })
    ).json()) as { clients: { id: string }[]; contextDocs: unknown };
    expect(got.clients.map((c) => c.id)).toEqual([OTHER_ID]);
    expect(got.contextDocs).toEqual([{ name: "work", exists: true }]);

    const badPatch = await call(
      PATCH,
      "PATCH",
      `/api/admin/profiles/${p.id}`,
      { approvalTtlSeconds: 1 },
      { id: p.id }
    );
    expect(badPatch.status).toBe(400);
    const bearerPatch = await call(
      PATCH,
      "PATCH",
      `/api/admin/profiles/${p.id}`,
      { mode: "full" },
      { id: p.id, bearer: true }
    );
    expect(bearerPatch.status).toBe(403);

    const inUse = await call(DELETE, "DELETE", `/api/admin/profiles/${p.id}`, undefined, {
      id: p.id,
    });
    expect(inUse.status).toBe(409);
    expect(await inUse.json()).toMatchObject({
      error: "profile_in_use",
      clients: [{ id: OTHER_ID }],
    });
    const def = await call(DELETE, "DELETE", "/api/admin/profiles/default", undefined, {
      id: "default",
    });
    expect(def.status).toBe(409);
    expect(await def.json()).toMatchObject({ error: "default_profile" });
    const free = await create({ name: "Free", mode: "read" });
    const bearerDel = await call(DELETE, "DELETE", `/api/admin/profiles/${free.id}`, undefined, {
      id: free.id,
      bearer: true,
    });
    expect(bearerDel.status).toBe(403);
    const ok = await call(DELETE, "DELETE", `/api/admin/profiles/${free.id}`, undefined, {
      id: free.id,
    });
    expect(ok.status).toBe(204);
    const missing = await call(READ, "GET", "/api/admin/profiles/ghost", undefined, {
      id: "ghost",
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: "not_found", message: expect.any(String) });
  });

  it("the permission grid: every connector, tagged Your brain / Connectors / Doggybrain, with read and write groups", async () => {
    const p = await create({ name: "Reader", mode: "read", connectors: ["vault"] });
    const res = await call(GRID, "GET", `/api/admin/profiles/${p.id}/permissions`, undefined, {
      id: p.id,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      approvalMode: string;
      groups: {
        id: string;
        label: string;
        enabled: boolean;
        accountsSupported: boolean;
        category: string;
        section?: string;
        alwaysOn: boolean;
        read: { name: string; state: string; description: string }[];
        write: { name: string; state: string }[];
      }[];
    };
    expect(body.approvalMode).toBe("link");
    const connectors = body.groups;
    // No "brain" pseudo-group any more: each tool sits in its own connector.
    expect(connectors.some((g) => g.id === "brain")).toBe(false);
    const names = connectors.flatMap((g) => [...g.read, ...g.write].map((t) => t.name));
    expect(new Set(names).size).toBe(names.length);
    const byId = new Map(connectors.map((g) => [g.id, g]));
    // The sidebar's groups (registry `category`).
    expect(byId.get("context")).toMatchObject({ category: "brain", alwaysOn: true });
    expect(byId.get("vault")).toMatchObject({
      category: "brain",
      section: "Memory",
      label: "Notes",
      alwaysOn: false,
    });
    expect(byId.get("memory")).toMatchObject({ category: "brain", section: "Memory" });
    expect(byId.get("skills")?.category ?? "brain").toBe("brain");
    expect(byId.get("house")).toMatchObject({ category: "doggybrain", alwaysOn: true });
    expect(byId.get("admin")).toMatchObject({ category: "doggybrain", alwaysOn: false });
    expect(byId.get("google")).toMatchObject({ category: "connector", alwaysOn: false });
    expect(byId.get("slack")?.category).toBe("connector");
    // A Read only profile: the brain's write tools are blocked.
    for (const n of ["my_context_update", "memory_remember", "vault_write"]) {
      const row = connectors.flatMap((g) => g.write).find((t) => t.name === n);
      expect(row?.state, n).toBe("blocked");
    }
    // Review: plain-English titles, never the raw name.
    const titles = new Map(
      [...body.groups.flatMap((g) => [...g.read, ...g.write])].map((t) => [
        t.name,
        (t as { title?: string }).title,
      ])
    );
    expect(titles.get("my_context_update")).toBe("Update About you");
    expect(titles.get("vault_write")).toBe("Write a note");
    expect(titles.get("vault_append")).toBe("Append to a note");
    expect(titles.get("vault_move")).toBe("Move a note");
    expect(titles.get("save_article")).toBe("Save a web article");
    for (const [name, title] of titles) expect(title, name).not.toBe(name);
    // The context connector is "About you" in the grid.
    expect(body.groups.find((g) => g.id === "context")).toMatchObject({ label: "About you" });
    const vault = connectors.find((c) => c.id === "vault")!;
    expect(vault.enabled).toBe(true);
    expect(vault.read.find((t) => t.name === "vault_read")).toMatchObject({
      state: "allow",
      rule: null,
      locked: false,
      ownApproval: false,
    });
    expect(vault.write.find((t) => t.name === "vault_delete")?.state).toBe("blocked");
    // The brain's write tools sit in their own connector.
    expect(vault.write.some((t) => t.name === "vault_write")).toBe(true);
    const google = connectors.find((c) => c.id === "google")!;
    expect(google).toMatchObject({ enabled: false, accountsSupported: true });
    expect(vault.read.every((t) => !/\.\s\S/.test(t.description))).toBe(true);
  });

  it("the permission grid shows each group's rule (readRule / writeRule), applied to its tools", async () => {
    const p = await create({ name: "Groups", mode: "full" });
    const patch = await call(
      PATCH,
      "PATCH",
      `/api/admin/profiles/${p.id}`,
      { groupRules: { "vault:write": "blocked", "vault:read": "approval" } },
      { id: p.id }
    );
    expect(patch.status).toBe(200);
    const bad = await call(
      PATCH,
      "PATCH",
      `/api/admin/profiles/${p.id}`,
      { groupRules: { "vault:all": "blocked" } },
      { id: p.id }
    );
    expect(bad.status).toBe(400);
    const res = await call(GRID, "GET", `/api/admin/profiles/${p.id}/permissions`, undefined, {
      id: p.id,
    });
    const body = (await res.json()) as {
      groups: {
        id: string;
        readRule: string | null;
        writeRule: string | null;
        read: { name: string; state: string; rule: string | null }[];
        write: { name: string; state: string; rule: string | null }[];
      }[];
    };
    const vault = body.groups.find((g) => g.id === "vault")!;
    expect(vault).toMatchObject({ readRule: "approval", writeRule: "blocked" });
    expect(vault.write.find((t) => t.name === "vault_delete")).toMatchObject({
      state: "blocked",
      rule: null,
    });
    expect(vault.read.find((t) => t.name === "vault_read")).toMatchObject({
      state: "approval",
      rule: null,
    });
    const google = body.groups.find((g) => g.id === "google")!;
    expect(google).toMatchObject({ readRule: null, writeRule: null });
  });

  it("the diff lists, per client, the tools that change state", async () => {
    const p = await create({ name: "Reader", mode: "read" });
    await call(DEVICE_ACTION, "POST", "/api/admin/devices", {
      action: "set-profile-id",
      id: OTHER_ID,
      profileId: p.id,
    });
    const res = await call(
      DIFF,
      "POST",
      `/api/admin/profiles/${p.id}/diff`,
      { patch: { mode: "full" } },
      { id: p.id }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      clients: { client: { id: string }; changes: { tool: string; from: string; to: string }[] }[];
    };
    expect(body.clients).toHaveLength(1);
    expect(body.clients[0]!.client.id).toBe(OTHER_ID);
    expect(body.clients[0]!.changes).toContainEqual({
      tool: "vault_delete",
      from: "blocked",
      to: "allow",
    });
    // Nothing written.
    expect(entry(OTHER_ID)).toMatchObject({ access: "read" });
    const bad = await call(
      DIFF,
      "POST",
      `/api/admin/profiles/${p.id}/diff`,
      { patch: 3 },
      {
        id: p.id,
      }
    );
    expect(bad.status).toBe(400);
  });
});

describe("§6.2 — preview of what a profile sends", () => {
  it("returns the role line and the my_context output of the saved profile", async () => {
    await saveProfile("captain-brief", "Short answers. Ask before booking.");
    const p = await create({ name: "Captain", mode: "full", role: "chief of staff" });
    const patched = await call(
      PATCH,
      "PATCH",
      `/api/admin/profiles/${p.id}`,
      { contextDocs: ["captain-brief"] },
      { id: p.id }
    );
    expect(patched.status).toBe(200);
    const res = await call(PREVIEW, "GET", `/api/admin/profiles/${p.id}/preview`, undefined, {
      id: p.id,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roleLine: string | null; context: string };
    expect(body.roleLine).toBe('You work as Ana\'s chief of staff. Ana calls this role "Captain".');
    expect(body.context).toContain("Short answers. Ask before booking.");
  });

  it("answers 404 for an unknown profile", async () => {
    const res = await call(PREVIEW, "GET", "/api/admin/profiles/nope/preview", undefined, {
      id: "nope",
    });
    expect(res.status).toBe(404);
  });
});

describe("PRF-07 / PRF-09 — device actions", () => {
  it("set-profile-id needs the browser session (403 with a key in a header)", async () => {
    const p = await create({ name: "Full", mode: "full" });
    const before = entry(OTHER_ID).profileId; // set by the migration
    const res = await call(
      DEVICE_ACTION,
      "POST",
      "/api/admin/devices",
      { action: "set-profile-id", id: OTHER_ID, profileId: p.id },
      { bearer: true }
    );
    expect(res.status).toBe(403);
    expect(entry(OTHER_ID).profileId).toBe(before);
    const unknown = await call(DEVICE_ACTION, "POST", "/api/admin/devices", {
      action: "set-profile-id",
      id: OTHER_ID,
      profileId: "ghost",
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: "not_found" });
    const noClient = await call(DEVICE_ACTION, "POST", "/api/admin/devices", {
      action: "set-profile-id",
      id: "deadbeef",
      profileId: p.id,
    });
    expect(noClient.status).toBe(404);
  });

  it("old setting actions on a bound client answer 409 uses_profile", async () => {
    await call(DEVICES, "GET", "/api/admin/devices"); // migration binds OTHER_ID
    expect(entry(OTHER_ID).profileId).toMatch(/^m-/);
    for (const body of [
      { action: "set-access", tokenId: OTHER_ID, access: "full" },
      { action: "set-tools", tokenId: OTHER_ID, tools: null },
      { action: "set-connectors", tokenId: OTHER_ID, connectors: null },
      { action: "set-skill-tags", tokenId: OTHER_ID, skillTags: null },
      { action: "set-profile", tokenId: OTHER_ID, profile: null },
      { action: "set-profiles", tokenId: OTHER_ID, profiles: null },
      { action: "set-vault-zones", tokenId: OTHER_ID, vaultWrite: null },
    ]) {
      const res = await call(DEVICE_ACTION, "POST", "/api/admin/devices", body);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        error: "uses_profile",
        profileId: entry(OTHER_ID).profileId,
        message: expect.stringMatching(/uses the profile/),
      });
    }
    expect(entry(OTHER_ID)).toMatchObject({ access: "read" });
    // Identity and life cycle stay on the client.
    const rename = await call(DEVICE_ACTION, "POST", "/api/admin/devices", {
      action: "rename",
      tokenId: OTHER_ID,
      label: "Railway bot",
    });
    expect(rename.status).toBe(200);
  });

  it("GET devices rows carry profileId", async () => {
    const res = await call(DEVICES, "GET", "/api/admin/devices");
    const body = (await res.json()) as { devices: { tokenId: string; profileId: string | null }[] };
    expect(body.devices.find((d) => d.tokenId === MAIN_ID)?.profileId).toBe("default");
    expect(body.devices.find((d) => d.tokenId === OTHER_ID)?.profileId).toMatch(/^m-/);
  });
});
