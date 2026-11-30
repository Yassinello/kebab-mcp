/**
 * AGT-01 / AGT-04 / AGT-05 / AGT-06a — the admin device API and the invite
 * claim, for the settings added by lot A:
 *   - `assist` is refused while ASSIST_LEVEL_SELECTABLE is off, and (once it
 *     is on) always for a key that opens the dashboard;
 *   - set-tools, suspend, resume, set-expiry;
 *   - an invite carries the level of the device it creates (default
 *     "memory"); the device is managed; a failed entry write fails the claim
 *     and activates no token.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const kvStore = new Map<string, string>();
let envVars: Record<string, string> = {};
let failDeviceWrites = false;

const flags = vi.hoisted(() => ({ assistSelectable: false }));

vi.mock("@/core/access-levels", async (orig) => {
  const actual = await orig<typeof import("@/core/access-levels")>();
  return {
    ...actual,
    // Lot A3 flips the constant; the tests below exercise both positions.
    isSelectableAccessLevel: (v: unknown) =>
      actual.isAccessLevel(v) && (v !== "assist" || flags.assistSelectable),
  };
});

vi.mock("@/core/request-context", async (orig) => {
  const kv = {
    kind: "filesystem" as const,
    get: async (k: string) => kvStore.get(k) ?? null,
    set: async (k: string, v: string) => {
      if (failDeviceWrites && k.startsWith("devices:") && !k.startsWith("devices:invite:")) {
        throw new Error("kv unavailable");
      }
      kvStore.set(k, v);
    },
    delete: async (k: string) => {
      kvStore.delete(k);
    },
    list: async (prefix?: string) =>
      Array.from(kvStore.keys()).filter((k) => (prefix ? k.startsWith(prefix) : true)),
    scan: async (_cursor: string, opts?: { match?: string }) => {
      const match = opts?.match ?? "*";
      const prefix = match.endsWith("*") ? match.slice(0, -1) : match;
      return { cursor: "0", keys: Array.from(kvStore.keys()).filter((k) => k.startsWith(prefix)) };
    },
    setIfNotExists: async (k: string, v: string) => {
      if (failDeviceWrites && k.startsWith("devices:") && !k.startsWith("devices:invite:")) {
        throw new Error("kv unavailable");
      }
      if (kvStore.has(k)) return { ok: false as const, existing: kvStore.get(k) ?? "" };
      kvStore.set(k, v);
      return { ok: true as const };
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

vi.mock("@/core/auth", async () => {
  const actual = await vi.importActual<typeof import("@/core/auth")>("@/core/auth");
  return { ...actual, checkAdminAuth: async () => null, checkCsrf: () => null };
});

vi.mock("@/core/signing-secret", async () => {
  const actual =
    await vi.importActual<typeof import("@/core/signing-secret")>("@/core/signing-secret");
  return { ...actual, getSigningSecret: async () => "0".repeat(64) };
});

vi.mock("@/core/first-run", async (orig) => ({
  ...(await orig<typeof import("@/core/first-run")>()),
  getBootstrapAuthToken: () => null,
  rehydrateBootstrapAsync: async () => undefined,
}));

import { GET, POST } from "../../app/api/admin/devices/route";
import { POST as CLAIM } from "../../app/api/welcome/device-claim/route";
import { mintDeviceInvite, verifyDeviceInvite } from "@/core/device-invite";
import { tokenId, parseTokens } from "@/core/auth";

const TOKEN_A = "a".repeat(64);
const ID_A = tokenId(TOKEN_A);
const ADMIN = "d".repeat(64);

function post(body: unknown): Promise<Response> {
  return POST(
    new Request("http://localhost/api/admin/devices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

function claim(token: string): Promise<Response> {
  return CLAIM(
    new Request("http://localhost/api/welcome/device-claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    })
  );
}

function entry(id: string): Record<string, unknown> {
  return JSON.parse(kvStore.get(`devices:${id}`) ?? "null") as Record<string, unknown>;
}

function claimToken(url: string): string {
  return new URL(url, "http://x").searchParams.get("token")!;
}

beforeEach(() => {
  kvStore.clear();
  envVars = { MCP_AUTH_TOKEN: TOKEN_A, ADMIN_AUTH_TOKEN: ADMIN };
  failDeviceWrites = false;
  flags.assistSelectable = false;
  kvStore.set(
    `devices:${ID_A}`,
    JSON.stringify({ label: "Agent", createdAt: "2026-11-01T00:00:00.000Z", access: "memory" })
  );
});

describe("AGT-01 — set-access and the assist level", () => {
  it("AGT-01 — the admin API refuses assist while the level is not selectable", async () => {
    const res = await post({ action: "set-access", tokenId: ID_A, access: "assist" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "assist_not_available" });
    expect(entry(ID_A).access).toBe("memory");
    // The three historical levels are unchanged.
    for (const access of ["read", "full", "memory"]) {
      expect((await post({ action: "set-access", tokenId: ID_A, access })).status).toBe(200);
      expect(entry(ID_A).access).toBe(access);
    }
  });

  // Lot A3 turned the constant on (the approval gate, budgets and audit
  // exist): this test used to assert it was off.
  it("AGT-01 — the real constant is on since lot A3", async () => {
    const actual =
      await vi.importActual<typeof import("@/core/access-levels")>("@/core/access-levels");
    expect(actual.ASSIST_LEVEL_SELECTABLE).toBe(true);
    expect(actual.isSelectableAccessLevel("assist")).toBe(true);
    expect(actual.isAccessLevel("assist")).toBe(true);
    expect(actual.accessLevelOptions().map((o) => o.value)).toEqual([
      "read",
      "memory",
      "assist",
      "full",
    ]);
    // Every level can be picked, the current one included.
    expect(actual.accessLevelOptions("assist")).toEqual([
      { value: "read", label: "Read only", disabled: false },
      { value: "memory", label: "Notes only", disabled: false },
      { value: "assist", label: "Asks first", disabled: false },
      { value: "full", label: "Acts directly", disabled: false },
    ]);
    expect(actual.mostRestrictiveAccess(["full", "assist"])).toBe("assist");
    expect(actual.mostRestrictiveAccess(["assist", "memory"])).toBe("memory");
  });

  it("AGT-05 — once selectable, assist is accepted for a device key but refused for a key that opens the dashboard", async () => {
    flags.assistSelectable = true;
    expect((await post({ action: "set-access", tokenId: ID_A, access: "assist" })).status).toBe(
      200
    );
    expect(entry(ID_A).access).toBe("assist");

    // No separate admin token: the MCP token is the admin key.
    delete envVars.ADMIN_AUTH_TOKEN;
    await post({ action: "set-access", tokenId: ID_A, access: "memory" });
    const res = await post({ action: "set-access", tokenId: ID_A, access: "assist" });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("admin_token_assist");
    expect(body.message).toMatch(/separate ADMIN_AUTH_TOKEN/);
    expect(entry(ID_A).access).toBe("memory");
  });
});

describe("AGT-04 — set-tools", () => {
  it("AGT-04 — pins a tool list, keeps the other settings, and clears it with null", async () => {
    const res = await post({
      action: "set-tools",
      tokenId: ID_A,
      tools: ["gmail_inbox", "gmail_draft"],
    });
    expect(res.status).toBe(200);
    expect(entry(ID_A)).toMatchObject({
      label: "Agent",
      access: "memory",
      tools: ["gmail_inbox", "gmail_draft"],
    });
    const rows = (await (await GET(new Request("http://localhost/api/admin/devices"))).json()) as {
      devices: { tokenId: string; tools: string[] | null }[];
    };
    expect(rows.devices.find((d) => d.tokenId === ID_A)?.tools).toEqual([
      "gmail_inbox",
      "gmail_draft",
    ]);
    expect((await post({ action: "set-tools", tokenId: ID_A, tools: null })).status).toBe(200);
    expect(entry(ID_A).tools).toBeUndefined();
  });

  it("AGT-04 — rejects a malformed list and an unknown device", async () => {
    expect((await post({ action: "set-tools", tokenId: ID_A, tools: "all" })).status).toBe(400);
    expect((await post({ action: "set-tools", tokenId: ID_A, tools: [""] })).status).toBe(400);
    expect((await post({ action: "set-tools", tokenId: "deadbeef", tools: [] })).status).toBe(404);
    expect((await post({ action: "set-tools", tools: [] })).status).toBe(400);
  });
});

describe("AGT-06a — suspend, resume, set-expiry", () => {
  it("AGT-06a — suspend then resume from the dashboard API leaves the settings identical", async () => {
    await post({ action: "set-tools", tokenId: ID_A, tools: ["gmail_inbox"] });
    const before = entry(ID_A);
    const res = await post({ action: "suspend", tokenId: ID_A });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, suspended: true });
    expect(entry(ID_A).suspendedAt).toMatch(/^\d{4}-/);
    const rows = (await (await GET(new Request("http://localhost/api/admin/devices"))).json()) as {
      devices: { tokenId: string; suspendedAt: string | null }[];
    };
    expect(rows.devices.find((d) => d.tokenId === ID_A)?.suspendedAt).toBeTruthy();

    expect((await post({ action: "resume", tokenId: ID_A })).status).toBe(200);
    expect(entry(ID_A)).toEqual(before);
  });

  it("AGT-06a — set-expiry stores an ISO date, clears on null, rejects a non-date", async () => {
    expect(
      (await post({ action: "set-expiry", tokenId: ID_A, expiresAt: "2027-01-01" })).status
    ).toBe(200);
    expect(entry(ID_A).expiresAt).toBe("2027-01-01T00:00:00.000Z");
    expect((await post({ action: "set-expiry", tokenId: ID_A, expiresAt: null })).status).toBe(200);
    expect(entry(ID_A).expiresAt).toBeUndefined();
    expect((await post({ action: "set-expiry", tokenId: ID_A, expiresAt: "soon" })).status).toBe(
      400
    );
    expect((await post({ action: "set-expiry", tokenId: ID_A, expiresAt: 5 })).status).toBe(400);
  });

  it("AGT-06a — unknown devices are a 404", async () => {
    for (const action of ["suspend", "resume"]) {
      expect((await post({ action, tokenId: "deadbeef" })).status).toBe(404);
    }
    expect(
      (await post({ action: "set-expiry", tokenId: "deadbeef", expiresAt: null })).status
    ).toBe(404);
  });
});

describe("AGT-04 — invites and the devices they create", () => {
  it("AGT-04 — an invite carries the chosen level; the default is memory", async () => {
    const def = (await (await post({ action: "invite", label: "Laptop" })).json()) as {
      url: string;
      access: string;
    };
    expect(def.access).toBe("memory");
    const verified = await verifyDeviceInvite(claimToken(def.url));
    expect(verified.ok && verified.payload.access).toBe("memory");

    const read = (await (
      await post({ action: "invite", label: "Reader", access: "read" })
    ).json()) as { url: string };
    const v2 = await verifyDeviceInvite(claimToken(read.url));
    expect(v2.ok && v2.payload.access).toBe("read");
  });

  it("AGT-04 — an invite cannot ask for assist (not selectable) or an unknown level", async () => {
    expect((await post({ action: "invite", label: "Agent", access: "assist" })).status).toBe(400);
    expect((await post({ action: "invite", label: "Agent", access: "root" })).status).toBe(400);
  });

  it.each(["read", "memory", "full"] as const)(
    "AGT-04 — the claimed device is managed and gets the invite's level (%s)",
    async (access) => {
      const inv = (await (await post({ action: "invite", label: "Laptop", access })).json()) as {
        url: string;
      };
      const res = await claim(claimToken(inv.url));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { token: string; tokenId: string; access: string };
      expect(body.token).toMatch(/^kbm_[a-f0-9]{64}$/);
      expect(body.access).toBe(access);
      expect(entry(body.tokenId)).toMatchObject({ label: "Laptop", access, managed: true });
      expect(entry(body.tokenId).deviceId).toMatch(/^dev_/);
      // The key lives in KV only: MCP_AUTH_TOKEN is never rewritten.
      expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN_A]);
    }
  );

  it("AGT-04 — an invite minted before levels existed creates a memory device", async () => {
    const { url } = await mintDeviceInvite({ tenantId: null, label: "Old invite" });
    const body = (await (await claim(claimToken(url))).json()) as { tokenId: string };
    expect(entry(body.tokenId)).toMatchObject({ access: "memory", managed: true });
  });

  it("AGT-04 — the level is covered by the signature: a tampered invite is refused", async () => {
    const { url } = await mintDeviceInvite({ tenantId: null, label: "Laptop", access: "read" });
    const [payload, sig] = claimToken(url).split(".") as [string, string];
    const json = Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString();
    const forged = Buffer.from(json.replace('"access":"read"', '"access":"full"'))
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(forged).not.toBe(payload);
    expect((await claim(`${forged}.${sig}`)).status).toBe(401);
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN_A]);
  });

  it("AGT-04 — KV write failure ⇒ the claim fails and no token is activated", async () => {
    const inv = (await (await post({ action: "invite", label: "Laptop" })).json()) as {
      url: string;
    };
    failDeviceWrites = true;
    const res = await claim(claimToken(inv.url));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "device_create_failed" });
    expect(envVars.MCP_AUTH_TOKEN).toBe(TOKEN_A);
    expect([...kvStore.keys()].filter((k) => /^devices:[0-9a-f]{8}$/.test(k))).toEqual([
      `devices:${ID_A}`,
    ]);
  });

  it("AGT-05 — an assist invite is accepted at claim even while MCP tokens open the dashboard: the new key never opens it", async () => {
    flags.assistSelectable = true;
    const inv = (await (
      await post({ action: "invite", label: "CoS", access: "assist" })
    ).json()) as { url: string };
    delete envVars.ADMIN_AUTH_TOKEN;
    const res = await claim(claimToken(inv.url));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tokenId: string };
    expect(entry(body.tokenId)).toMatchObject({ access: "assist", managed: true });
    expect(envVars.MCP_AUTH_TOKEN).toBe(TOKEN_A);
  });

  it("AGT-04 — an assist invite, once selectable and with a separate admin key, creates an assist device", async () => {
    flags.assistSelectable = true;
    const inv = (await (
      await post({ action: "invite", label: "CoS", access: "assist" })
    ).json()) as { url: string };
    const body = (await (await claim(claimToken(inv.url))).json()) as { tokenId: string };
    expect(entry(body.tokenId)).toMatchObject({ access: "assist", managed: true });
  });
});
