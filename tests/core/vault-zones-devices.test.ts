/**
 * AGT-08 — vault zones at configuration time (src/core/devices.ts): an
 * `assist` device can never get `Memory/` or the profile note in its write
 * zone, whichever setter is used; folders are normalised; other levels are
 * not restricted.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const store = new Map<string, string>();
let envVars: Record<string, string> = {};
let contextPath = "System/context.md";

vi.mock("@/core/request-context", async (orig) => {
  const kv = {
    kind: "filesystem" as const,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => {
      store.set(k, v);
    },
    delete: async (k: string) => {
      store.delete(k);
    },
    list: async (prefix?: string) =>
      Array.from(store.keys()).filter((k) => (prefix ? k.startsWith(prefix) : true)),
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

vi.mock("@/core/config", async (orig) => ({
  ...(await orig<typeof import("@/core/config")>()),
  getInstanceConfigAsync: async () => ({
    displayName: "x",
    timezone: "UTC",
    locale: "en",
    contextPath,
  }),
}));

vi.mock("@/core/env-store", () => ({
  getEnvStore: () => ({
    kind: "filesystem" as const,
    read: async () => ({ ...envVars }),
    write: async (vars: Record<string, string>) => {
      envVars = { ...envVars, ...vars };
      return { written: Object.keys(vars).length };
    },
    delete: async () => ({ deleted: false }),
  }),
}));

vi.mock("@/core/first-run", () => ({ getBootstrapAuthToken: () => null }));

import {
  createManagedDevice,
  ReservedVaultZoneError,
  setDeviceAccessLevel,
  setDeviceVaultZones,
} from "@/core/devices";
import { tokenId } from "@/core/auth";

const TOKEN = "zone-suite-device-token";
const ID = tokenId(TOKEN);

function entry(): Record<string, unknown> {
  return JSON.parse(store.get(`devices:${ID}`) ?? "{}") as Record<string, unknown>;
}

beforeEach(() => {
  store.clear();
  contextPath = "System/context.md";
  envVars = { MCP_AUTH_TOKEN: TOKEN, ADMIN_AUTH_TOKEN: "zone-suite-admin-token" };
});

async function seed(e: Record<string, unknown>): Promise<void> {
  store.set(`devices:${ID}`, JSON.stringify({ label: "Agent", createdAt: "2026-11-01", ...e }));
}

describe("AGT-08 — setDeviceVaultZones", () => {
  it("AGT-08 — stores normalised folders (NFC, slashes, trailing slash) and clears with null", async () => {
    await seed({ access: "memory" });
    await setDeviceVaultZones(ID, {
      vaultWrite: ["/Agents//cos", "Agents/cos/", "Agents/café"],
      vaultRead: ["Projects"],
    });
    expect(entry().vaultWrite).toEqual(["Agents/cos/", "Agents/café/"]);
    expect(entry().vaultRead).toEqual(["Projects/"]);
    await setDeviceVaultZones(ID, { vaultRead: null });
    expect(entry().vaultRead).toBeUndefined();
    expect(entry().vaultWrite).toEqual(["Agents/cos/"].concat("Agents/café/"));
  });

  it("AGT-08 — refuses `..`, `.`, %-escapes and the vault root", async () => {
    await seed({ access: "memory" });
    for (const bad of ["Agents/../Memory/", "./x/", "Agents%2F/", "/", ""]) {
      await expect(setDeviceVaultZones(ID, { vaultWrite: [bad] }), bad).rejects.toThrow(
        /Invalid vault write folders/
      );
    }
    expect(entry().vaultWrite).toBeUndefined();
  });

  it("AGT-08 — assist: Memory/ and the profile path are refused in the write zone", async () => {
    await seed({ access: "assist" });
    for (const bad of [["Memory/"], ["memory/sub/"], ["System/"], ["Agents/cos/", "Memory/x/"]]) {
      await expect(setDeviceVaultZones(ID, { vaultWrite: bad }), bad.join()).rejects.toBeInstanceOf(
        ReservedVaultZoneError
      );
    }
    contextPath = "Me/profile.md";
    await expect(setDeviceVaultZones(ID, { vaultWrite: ["Me/"] })).rejects.toBeInstanceOf(
      ReservedVaultZoneError
    );
    // System/ is fine once the profile lives elsewhere; read folders are never reserved.
    await setDeviceVaultZones(ID, { vaultWrite: ["System/"], vaultRead: ["Memory/"] });
    expect(entry().vaultWrite).toEqual(["System/"]);
  });

  it("AGT-08 — other levels may write Memory/ (unchanged behaviour)", async () => {
    await seed({ access: "memory" });
    await setDeviceVaultZones(ID, { vaultWrite: ["Memory/"] });
    expect(entry().vaultWrite).toEqual(["Memory/"]);
  });

  it("AGT-08 — switching to assist is refused while the write zone holds Memory/", async () => {
    await seed({ access: "memory", vaultWrite: ["Memory/"] });
    await expect(setDeviceAccessLevel(ID, "assist")).rejects.toBeInstanceOf(ReservedVaultZoneError);
    expect(entry().access).toBe("memory");
    await seed({ access: "memory", vaultWrite: ["Agents/cos/"] });
    await setDeviceAccessLevel(ID, "assist");
    expect(entry().access).toBe("assist");
  });

  it("AGT-08 — a managed assist device is not created with Memory/ or the profile in its zone", async () => {
    for (const vaultWrite of [["Memory/"], ["System/"]]) {
      await expect(
        createManagedDevice({ label: "Agent", access: "assist", vaultWrite })
      ).rejects.toBeInstanceOf(ReservedVaultZoneError);
    }
    const created = await createManagedDevice({
      label: "Agent",
      access: "assist",
      vaultWrite: ["Agents/agent/"],
    });
    expect(created.deviceId).toMatch(/^dev_/);
  });
});
