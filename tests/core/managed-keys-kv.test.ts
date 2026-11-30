/**
 * Managed keys live in KV only (2026-11 fix).
 *
 * Bug 1 — on an instance installed through /welcome (no ADMIN_AUTH_TOKEN, no
 * MCP_AUTH_TOKEN: the main key is the bootstrap token in KV), creating a
 * device key wrote MCP_AUTH_TOKEN (`.env` locally): in production the
 * dashboard then answered 503 ("needs its own key"), every device key also
 * opened the dashboard, and two creations at once rewrote the list from the
 * same snapshot, losing one key.
 *
 * Bug 2 — on the same instance an Asks first client could not be created at
 * all: createManagedDevice refused `assist` whenever "MCP tokens open the
 * dashboard", although the new key is not the admin key. AGT-05 only
 * forbids an admin-capable key on an Asks first profile.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();
let envVars: Record<string, string> = {};
let envWrites = 0;
const BOOT = "b".repeat(64);
let bootstrap: string | null = BOOT;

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

// An env store that yields before it writes, like the `.env` / Vercel ones.
vi.mock("@/core/env-store", () => ({
  getEnvStore: () => ({
    kind: "filesystem" as const,
    read: async () => ({ ...envVars }),
    write: async (vars: Record<string, string>) => {
      envWrites++;
      await new Promise((r) => setTimeout(r, 5));
      Object.assign(envVars, vars);
      return { written: Object.keys(vars).length };
    },
    delete: async (key: string) => {
      const had = key in envVars;
      delete envVars[key];
      return { deleted: had };
    },
  }),
}));

vi.mock("@/core/first-run", () => ({
  getBootstrapAuthToken: () => bootstrap,
  isClaimer: async () => false,
}));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "System/context.md", displayName: "Ana" }),
}));

import {
  createManagedDevice,
  isKvManagedDevice,
  listDevices,
  resolveManagedKvToken,
  revokeKvManagedDevice,
  rotateDeviceToken,
} from "@/core/devices";
import { adminTokenIds, isAdminTokenId } from "@/core/admin-token-use";
import { checkAdminAuth, tokenId } from "@/core/auth";
import { bindDeviceToProfile, createBrainProfile, updateBrainProfile } from "@/core/brain-profiles";
import { authStep } from "@/core/pipeline/auth-step";
import type { PipelineContext } from "@/core/pipeline/types";

beforeEach(() => {
  mem.reset();
  envVars = { NODE_ENV: "production" };
  envWrites = 0;
  bootstrap = BOOT;
});

/** Run the MCP auth step on a bearer token; returns the status and the resolved token id. */
async function mcpAuth(
  token: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; tokenId: string | null; tenantId?: string | null }> {
  const request = new Request("https://brain.example/api/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, ...headers },
  });
  const ctx = { request, tokenId: null, tenantId: null } as unknown as PipelineContext;
  const res = await authStep("mcp")(ctx, async () => new Response("ok"));
  const out = { status: res.status, tokenId: ctx.tokenId ?? null };
  return headers["x-mymcp-tenant"] ? { ...out, tenantId: ctx.tenantId ?? null } : out;
}

describe("Bug 1 — a managed key never touches MCP_AUTH_TOKEN or the admin token", () => {
  it("creating a key on a /welcome install writes nothing to the env, the admin key stays the main key", async () => {
    const created = await createManagedDevice({ label: "Cursor", access: "full" });
    expect(envWrites).toBe(0);
    expect(envVars.MCP_AUTH_TOKEN).toBeUndefined();
    expect([...(await adminTokenIds())]).toEqual([tokenId(BOOT)]);
    expect(await isAdminTokenId(created.tokenId)).toBe(false);
    // The dashboard still opens with the main key (no 503), and not with the device key.
    const dash = (t: string) =>
      checkAdminAuth(
        new Request("https://brain.example/api/admin/devices", {
          headers: { authorization: `Bearer ${t}` },
        })
      );
    expect(await dash(BOOT)).toBeNull();
    expect((await dash(created.token))?.status).toBe(401);
  });

  it("the key's entry holds its full hash, never the raw key", async () => {
    const created = await createManagedDevice({ label: "Cursor", access: "full" });
    const raw = mem.map.get(`devices:${created.tokenId}`)!;
    expect(raw).not.toContain(created.token);
    expect(JSON.parse(raw)).toMatchObject({ managed: true, access: "full" });
    expect(JSON.parse(raw).tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("two creations at once both survive, and are both listed", async () => {
    const made = await Promise.all(
      ["One", "Two", "Three", "Four"].map((label) => createManagedDevice({ label, access: "full" }))
    );
    const ids = (await listDevices()).map((d) => d.tokenId);
    for (const m of made) expect(ids).toContain(m.tokenId);
    for (const m of made) expect(await resolveManagedKvToken(m.token)).toBe(m.tokenId);
  });

  it("the transport accepts the key by its hash, and only that key", async () => {
    const created = await createManagedDevice({ label: "Cursor", access: "full" });
    expect(await mcpAuth(created.token)).toEqual({ status: 200, tokenId: created.tokenId });
    // Same id prefix is not enough: a forged key with another value is refused.
    expect(await resolveManagedKvToken(`kbm_${"0".repeat(64)}`)).toBeNull();
    expect((await mcpAuth(`kbm_${"0".repeat(64)}`)).status).toBe(401);
    // A tenant header is carried to the standing check (which refuses managed keys there).
    expect((await mcpAuth(created.token, { "x-mymcp-tenant": "acme" })).tenantId).toBe("acme");
  });

  it("revoking and rotating stay in KV", async () => {
    const a = await createManagedDevice({ label: "A", access: "memory" });
    const b = await createManagedDevice({ label: "B", access: "memory" });
    const rotated = await rotateDeviceToken(a.tokenId);
    expect(await resolveManagedKvToken(a.token)).toBeNull();
    expect(await resolveManagedKvToken(rotated.newToken)).toBe(rotated.newTokenId);
    expect(JSON.parse(mem.map.get(`devices:${rotated.newTokenId}`)!)).toMatchObject({
      label: "A",
      access: "memory",
      managed: true,
    });
    expect(await revokeKvManagedDevice(b.tokenId)).toMatchObject({ kvDeleted: true });
    expect(await isKvManagedDevice(b.tokenId)).toBe(false);
    expect((await mcpAuth(b.token)).status).toBe(401);
    expect(envWrites).toBe(0);
    const labels = (await listDevices()).map((d) => d.label);
    expect(labels).toEqual(["A"]);
  });

  it("an install with MCP_AUTH_TOKEN keeps its list untouched", async () => {
    envVars = { MCP_AUTH_TOKEN: "c".repeat(64), ADMIN_AUTH_TOKEN: "d".repeat(64) };
    bootstrap = null;
    const created = await createManagedDevice({ label: "Cursor", access: "full" });
    expect(envVars.MCP_AUTH_TOKEN).toBe("c".repeat(64));
    expect(await mcpAuth(created.token)).toEqual({ status: 200, tokenId: created.tokenId });
    expect((await mcpAuth("c".repeat(64))).status).toBe(200);
  });
});

describe("Bug 2 — Asks first clients on a /welcome install (main key = admin key)", () => {
  it("a new Asks first profile with no client, and a NEW key bound to it, are accepted", async () => {
    const profile = await createBrainProfile({ name: "Captain", mode: "assist" });
    await updateBrainProfile(profile.id, { vaultWrite: ["Agents/Captain/"] });
    const created = await createManagedDevice({ label: "Captain", access: "assist" });
    await bindDeviceToProfile(created.tokenId, profile.id);
    expect(JSON.parse(mem.map.get(`devices:${created.tokenId}`)!)).toMatchObject({
      profileId: profile.id,
      access: "assist",
    });
  });

  it("the main key still cannot be bound to an Asks first profile", async () => {
    const profile = await createBrainProfile({ name: "Captain", mode: "assist" });
    await expect(bindDeviceToProfile(tokenId(BOOT), profile.id)).rejects.toMatchObject({
      code: "admin_token_assist",
    });
  });

  it("default cannot switch to Asks first while the main key uses it", async () => {
    await expect(updateBrainProfile("default", { mode: "assist" })).rejects.toMatchObject({
      code: "admin_token_assist",
    });
  });
});
