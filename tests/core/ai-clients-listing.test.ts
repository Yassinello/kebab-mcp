/**
 * AI clients (2026-11) — the AI clients listing (GET /api/admin/devices):
 *   - the main key first: the bootstrap token from /welcome (no
 *     MCP_AUTH_TOKEN; it has no row in listDevices, the route adds it) or
 *     the first legacy MCP_AUTH_TOKEN entry;
 *   - then dedicated keys and OAuth sign-ins, each with the clients
 *     detected on it;
 *   - the "assistant on the main key" signal;
 *   - on a bootstrap instance a new key keeps the bootstrap key working
 *     (it goes first in MCP_AUTH_TOKEN), and the main key rotates in KV.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const kvStore = new Map<string, string>();
let envVars: Record<string, string> = {};

vi.mock("@/core/request-context", () => {
  const kv = {
    kind: "filesystem" as const,
    get: async (k: string) => kvStore.get(k) ?? null,
    set: async (k: string, v: string) => {
      kvStore.set(k, v);
    },
    delete: async (k: string) => {
      kvStore.delete(k);
    },
    list: async (prefix?: string) =>
      Array.from(kvStore.keys()).filter((k) => (prefix ? k.startsWith(prefix) : true)),
    scan: async (cursor: string, opts?: { match?: string; count?: number }) => {
      const match = opts?.match ?? "*";
      const prefix = match.endsWith("*") ? match.slice(0, -1) : match;
      const all = Array.from(kvStore.keys()).filter((k) =>
        match.endsWith("*") ? k.startsWith(prefix) : k === match
      );
      const offset = cursor === "0" ? 0 : parseInt(cursor, 10) || 0;
      const count = opts?.count ?? 100;
      const slice = all.slice(offset, offset + count);
      const nextOffset = offset + count;
      const nextCursor = nextOffset >= all.length ? "0" : String(nextOffset);
      return { cursor: nextCursor, keys: slice };
    },
    setIfNotExists: async (k: string, v: string) => {
      if (kvStore.has(k)) return { ok: false as const, existing: kvStore.get(k) ?? "" };
      kvStore.set(k, v);
      return { ok: true as const };
    },
  };
  return {
    getContextKVStore: () => kv,
    getCurrentTenantId: () => currentTenantId,
    requestContext: { run: <T>(_ctx: unknown, fn: () => T) => fn(), getStore: () => undefined },
    getCredential: (envKey: string) => envVars[envKey] ?? process.env[envKey],
    runWithCredentials: <T>(_creds: Record<string, string>, fn: () => T) => fn(),
  };
});

// The root KV of the audit and of the seen-clients record: the same map.
vi.mock("@/core/kv-store", async () => {
  const actual = await vi.importActual<typeof import("@/core/kv-store")>("@/core/kv-store");
  const rc = await import("@/core/request-context");
  return { ...actual, getKVStore: () => rc.getContextKVStore() };
});

const BOOT = "c".repeat(64);
let bootstrap: string | null = BOOT;
vi.mock("@/core/first-run", async () => ({
  ...(await vi.importActual<typeof import("@/core/first-run")>("@/core/first-run")),
  getBootstrapAuthToken: () => bootstrap,
  rotateBootstrapToken: async () => {
    if (!bootstrap) return null;
    const oldToken = bootstrap;
    bootstrap = "d".repeat(64);
    return { oldToken, newToken: bootstrap };
  },
}));

vi.mock("@/core/config-facade", () => ({
  getConfig: (key: string) => envVars[key],
  getConfigInt: (key: string, fallback: number) => {
    const v = envVars[key];
    const n = v ? parseInt(v, 10) : NaN;
    return Number.isFinite(n) ? n : fallback;
  },
}));

vi.mock("@/core/env-store", () => ({
  getEnvStore: () => ({
    kind: "filesystem" as const,
    read: async () => ({ ...envVars }),
    write: async (vars: Record<string, string>) => {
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

// Bypass admin-auth so we exercise route logic; unauthed tests override
// the config-facade token read below.
let allowAdmin = true;
vi.mock("@/core/auth", async () => {
  const actual = await vi.importActual<typeof import("@/core/auth")>("@/core/auth");
  return {
    ...actual,
    checkAdminAuth: async () => (allowAdmin ? null : new Response("Unauthorized", { status: 401 })),
    checkCsrf: () => null,
  };
});

// Deterministic signing secret so invite mint/verify work.
vi.mock("@/core/signing-secret", async () => {
  const actual =
    await vi.importActual<typeof import("@/core/signing-secret")>("@/core/signing-secret");
  return {
    ...actual,
    getSigningSecret: async () => "0".repeat(64),
  };
});

// ── tenant-scope toggle ────────────────────────────────────────────────
let currentTenantId: string | null = null;

import { GET, POST } from "../../app/api/admin/devices/route";
import { tokenId } from "@/core/auth";

const MANAGED = `kbm_${"e".repeat(64)}`;
const OAUTH_ID = "0a0a0a0a";

function req(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/admin/devices", {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : null,
  });
}

function seen(
  id: string,
  clients: { name: string; kind: string; calls: number; starts?: number[] }[]
): void {
  const now = Date.now();
  kvStore.set(
    `clients:seen:${id}`,
    JSON.stringify({
      v: 1,
      clients: clients.map((c, i) => ({
        ...c,
        firstSeen: now - 86_400_000,
        lastSeen: now - i * 3_600_000,
        starts: c.starts ?? [now - 86_400_000],
      })),
      ua: [],
    })
  );
}

beforeEach(() => {
  kvStore.clear();
  envVars = {};
  allowAdmin = true;
  currentTenantId = null;
  bootstrap = BOOT;
  kvStore.set(
    `devices:${OAUTH_ID}`,
    JSON.stringify({
      label: "ChatGPT",
      createdAt: "2026-11-01T00:00:00.000Z",
      oauth: { clientId: "kc_1", clientName: "ChatGPT" },
      access: "memory",
      writeAllowed: false,
    })
  );
});

type Row = {
  tokenId: string;
  main?: boolean;
  source?: string;
  kind?: string;
  clients: { name: string }[];
};

describe("AI clients listing", () => {
  it("bootstrap instance: the main key first (added by the route), then the OAuth sign-ins", async () => {
    seen(tokenId(BOOT), [
      { name: "Claude Desktop", kind: "app", calls: 12 },
      { name: "ChatGPT", kind: "app", calls: 3 },
    ]);
    seen(OAUTH_ID, [{ name: "ChatGPT", kind: "app", calls: 4 }]);
    const body = (await (await GET(req("GET"))).json()) as {
      devices: Row[];
      main: (Row & { unattended: unknown }) | null;
    };
    expect(body.devices[0]).toMatchObject({
      tokenId: tokenId(BOOT),
      main: true,
      source: "bootstrap",
      access: "full",
    });
    expect(body.devices[0]!.clients.map((c) => c.name)).toEqual(["Claude Desktop", "ChatGPT"]);
    const oauth = body.devices.find((d) => d.tokenId === OAUTH_ID)!;
    expect(oauth).toMatchObject({ kind: "oauth" });
    expect(oauth.main).toBeUndefined();
    expect(oauth.clients.map((c) => c.name)).toEqual(["ChatGPT"]);
    expect(body.main).toMatchObject({ tokenId: tokenId(BOOT), unattended: null });
    // Never a raw token.
    expect(JSON.stringify(body)).not.toContain(BOOT);
  });

  it("env instance: the first legacy MCP_AUTH_TOKEN entry is the main key; device keys follow", async () => {
    bootstrap = null;
    envVars.MCP_AUTH_TOKEN = `${BOOT},${MANAGED}`;
    kvStore.set(
      `devices:${tokenId(MANAGED)}`,
      JSON.stringify({
        label: "Captain",
        createdAt: "2026-11-02T00:00:00.000Z",
        managed: true,
        access: "assist",
        deviceId: "dev_captain",
      })
    );
    seen("dev_captain", [{ name: "Claude Code", kind: "unattended", calls: 40 }]);
    const body = (await (await GET(req("GET"))).json()) as { devices: Row[]; main: Row | null };
    expect(body.main).toMatchObject({ tokenId: tokenId(BOOT), source: "env" });
    expect(body.devices.filter((d) => d.main)).toHaveLength(1);
    const captain = body.devices.find((d) => d.tokenId === tokenId(MANAGED))!;
    expect(captain.clients.map((c) => c.name)).toEqual(["Claude Code"]);
    expect(body.devices.map((d) => d.tokenId)).toContain(OAUTH_ID);
  });

  it("flags an assistant that seems to use the main key", async () => {
    // A script's User-Agent alone is no signal (test clients send it too)…
    seen(tokenId(BOOT), [
      { name: "Claude Desktop", kind: "app", calls: 12 },
      { name: "Python script", kind: "unattended", calls: 30 },
    ]);
    const plain = (await (await GET(req("GET"))).json()) as { main: { unattended: unknown } };
    expect(plain.main.unattended).toBeNull();
    // …a script that starts at the same time on three days is.
    const day = 86_400_000;
    const t = Date.now() - 3 * day;
    seen(tokenId(BOOT), [
      { name: "Claude Desktop", kind: "app", calls: 12 },
      { name: "Python script", kind: "unattended", calls: 30, starts: [t, t + day, t + 2 * day] },
    ]);
    const body = (await (await GET(req("GET"))).json()) as { main: { unattended: unknown } };
    expect(body.main.unattended).toEqual({ client: "Python script", reason: "server" });
  });

  it("a new key on a bootstrap instance lives in KV only: MCP_AUTH_TOKEN stays unset, the main key stays the admin key", async () => {
    const res = await POST(req("POST", { action: "create-key", label: "Claude Code" }));
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    expect(envVars.MCP_AUTH_TOKEN).toBeUndefined();
    const entry = JSON.parse(kvStore.get(`devices:${tokenId(token)}`)!);
    expect(entry).toMatchObject({ label: "Claude Code", access: "full", managed: true });
  });

  it("renames and rotates the bootstrap main key; the old one is refused at once", async () => {
    const oldId = tokenId(BOOT);
    expect(
      (await POST(req("POST", { action: "rename", tokenId: oldId, label: "Owner key" }))).status
    ).toBe(200);
    const res = await POST(req("POST", { action: "rotate", tokenId: oldId }));
    expect(res.status).toBe(200);
    const { newToken, newTokenId } = (await res.json()) as { newToken: string; newTokenId: string };
    expect(newToken).toBe("d".repeat(64));
    expect(newTokenId).toBe(tokenId(newToken));
    expect(JSON.parse(kvStore.get(`devices:${oldId}`)!).revokedAt).toBeTruthy();
    // The new key keeps the name and the stable id (activity, detected clients).
    expect(JSON.parse(kvStore.get(`devices:${newTokenId}`)!)).toMatchObject({
      label: "Owner key",
      deviceId: oldId,
    });
    // MCP_AUTH_TOKEN untouched: the main key lives in KV.
    expect(envVars.MCP_AUTH_TOKEN).toBeUndefined();
  });
});
