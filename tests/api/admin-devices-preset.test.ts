/**
 * COS-01 / AGT-11 — the admin device API for lot A3:
 *   - "preset-settings": what a chief-of-staff device would get, nothing
 *     created;
 *   - "create-preset": a managed `assist` device carrying exactly the
 *     preset's settings (tool list editable before creation), profiles
 *     default + cos-rules (created empty when missing); refused when the
 *     device keys also open the dashboard (AGT-05);
 *   - both take an optional `workFolder` (an assistant that already keeps
 *     its notes elsewhere), under the zone rules; "preset-settings" also
 *     reports an existing top-level folder named like the assistant;
 *   - GET: per device, the last call and today's budget usage (assist).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const kvStore = new Map<string, string>();
let envVars: Record<string, string> = {};

vi.mock("@/core/request-context", async (orig) => {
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
    scan: async (_cursor: string, opts?: { match?: string }) => {
      const match = opts?.match ?? "*";
      const prefix = match.endsWith("*") ? match.slice(0, -1) : match;
      return { cursor: "0", keys: Array.from(kvStore.keys()).filter((k) => k.startsWith(prefix)) };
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
    delete: async () => ({ deleted: false }),
  }),
}));

vi.mock("@/core/auth", async () => {
  const actual = await vi.importActual<typeof import("@/core/auth")>("@/core/auth");
  return { ...actual, checkAdminAuth: async () => null, checkCsrf: () => null };
});

vi.mock("@/core/first-run", async (orig) => ({
  ...(await orig<typeof import("@/core/first-run")>()),
  getBootstrapAuthToken: () => null,
  rehydrateBootstrapAsync: async () => undefined,
}));

import { GET, POST } from "../../app/api/admin/devices/route";
import { parseTokens, tokenId } from "@/core/auth";
import { CHIEF_OF_STAFF_PRESET, materializePresetTools } from "@/core/device-presets";
import { consumeBudget } from "@/core/budgets";
import { writeAuditEvent } from "@/core/audit";
import { resetKVStoreCache } from "@/core/kv-store";
import { kvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import type { ConnectorManifest } from "@/core/types";

const TOKEN_A = "a".repeat(64);
const ID_A = tokenId(TOKEN_A);
const ADMIN = "d".repeat(64);
let expectedTools: string[] = [];
let tmp: string;
const prevKv = process.env["MYMCP_KV_PATH"];

function post(body: unknown): Promise<Response> {
  return POST(
    new Request("http://localhost/api/admin/devices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

function entry(id: string): Record<string, unknown> {
  return JSON.parse(kvStore.get(`devices:${id}`) ?? "null") as Record<string, unknown>;
}

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-preset-"));
  process.env["MYMCP_KV_PATH"] = path.join(tmp, "kv.json");
  resetKVStoreCache();
  const { ALL_CONNECTOR_LOADERS } = await import("@/core/registry");
  const manifests: ConnectorManifest[] = await Promise.all(
    ALL_CONNECTOR_LOADERS.map((e) => e.loader())
  );
  expectedTools = materializePresetTools(CHIEF_OF_STAFF_PRESET, manifests);
}, 60_000);

afterAll(async () => {
  if (prevKv === undefined) delete process.env["MYMCP_KV_PATH"];
  else process.env["MYMCP_KV_PATH"] = prevKv;
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
});

beforeEach(() => {
  kvStore.clear();
  envVars = { MCP_AUTH_TOKEN: TOKEN_A, ADMIN_AUTH_TOKEN: ADMIN };
  kvStore.set(
    `devices:${ID_A}`,
    JSON.stringify({ label: "Laptop", createdAt: "2026-11-01T00:00:00.000Z", access: "memory" })
  );
});

describe("COS-01 — the Chief of staff preset in the admin device API", () => {
  it("COS-01 — preset-settings shows the materialized settings and creates nothing", async () => {
    const res = await post({ action: "preset-settings", label: "Chief of staff" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { settings: Record<string, unknown> };
    expect(body.settings).toMatchObject({
      label: "Chief of staff",
      access: "assist",
      tools: expectedTools,
      vaultWrite: ["Agents/chief-of-staff/"],
      approvalTtlSeconds: 14_400,
      budgets: CHIEF_OF_STAFF_PRESET.budgets,
      profiles: ["default", "cos-rules"],
    });
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN_A]);
  });

  it("COS-01 — the created device carries exactly the preset's settings, managed, with cos-rules created empty", async () => {
    expect(kvStore.has("context:profile:cos-rules")).toBe(false);
    const res = await post({ action: "create-preset", label: "Chief of staff" });
    expect(res.status).toBe(200);
    const { token, tokenId: id, deviceId } = (await res.json()) as Record<string, string>;
    expect(token).toMatch(/^kbm_/);
    // The key lives in KV only: MCP_AUTH_TOKEN is never rewritten.
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN_A]);
    const e = entry(id!);
    expect(e).toMatchObject({
      label: "Chief of staff",
      access: "assist",
      managed: true,
      deviceId,
      tools: expectedTools,
      vaultWrite: ["Agents/chief-of-staff/"],
      approvalTtlSeconds: 14_400,
      budgets: CHIEF_OF_STAFF_PRESET.budgets,
      profiles: ["default", "cos-rules"],
    });
    const cos = JSON.parse(kvStore.get("context:profile:cos-rules") ?? "null") as {
      content: string;
    };
    expect(cos.content).toBe("");
  });

  it("COS-01 — the tool list edited before creation is the one stored; an existing cos-rules is kept", async () => {
    kvStore.set(
      "context:profile:cos-rules",
      JSON.stringify({ content: "My rules", updatedAt: "2026-11-01T00:00:00.000Z" })
    );
    const tools = expectedTools.filter((t) => t !== "gmail_draft" && t !== "notion_create");
    const res = await post({ action: "create-preset", label: "Assistant", tools });
    expect(res.status).toBe(200);
    const { tokenId: id } = (await res.json()) as Record<string, string>;
    expect(entry(id!).tools).toEqual(tools);
    expect(entry(id!).vaultWrite).toEqual(["Agents/assistant/"]);
    expect(JSON.parse(kvStore.get("context:profile:cos-rules")!).content).toBe("My rules");
  });

  it("COS-01 — accepted while the MCP tokens open the dashboard: the new key never opens it (AGT-05)", async () => {
    delete envVars.ADMIN_AUTH_TOKEN;
    const res = await post({ action: "create-preset", label: "Chief of staff" });
    expect(res.status).toBe(200);
    const { tokenId: id } = (await res.json()) as Record<string, string>;
    expect(entry(id!)).toMatchObject({ access: "assist", managed: true });
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN_A]);
  });
});

describe("COS-01 — the work folder of the preset (an assistant that already has a folder)", () => {
  it("preset-settings and create-preset take a workFolder instead of Agents/<name>/", async () => {
    const shown = await post({
      action: "preset-settings",
      label: "Captain",
      workFolder: "Captain",
    });
    expect(shown.status).toBe(200);
    const body = (await shown.json()) as { settings: { vaultWrite: string[]; tools: string[] } };
    expect(body.settings.vaultWrite).toEqual(["Captain/"]);
    expect(body.settings.tools).toEqual(expectedTools);
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN_A]);

    const res = await post({ action: "create-preset", label: "Captain", workFolder: "/Captain//" });
    expect(res.status).toBe(200);
    const { tokenId: id } = (await res.json()) as Record<string, string>;
    expect(entry(id!)).toMatchObject({
      label: "Captain",
      access: "assist",
      tools: expectedTools,
      vaultWrite: ["Captain/"],
      profiles: ["default", "cos-rules"],
    });
  });

  it("rule 7 — never Memory/ nor the folder of the profile note, and nothing is created", async () => {
    for (const workFolder of ["Memory/", "memory", "Memory/captain/", "System/", "system"]) {
      for (const action of ["preset-settings", "create-preset"]) {
        const res = await post({ action, label: "Captain", workFolder });
        expect(res.status, `${action} ${workFolder}`).toBe(409);
        const body = (await res.json()) as { error: string; message: string };
        expect(body.error).toBe("reserved_vault_zone");
        expect(body.message).toMatch(/can never write Memory\/ or the profile note/);
      }
    }
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN_A]);
    expect(kvStore.has("context:profile:cos-rules")).toBe(false);
    expect([...kvStore.keys()].filter((k) => k.startsWith("devices:"))).toEqual([
      `devices:${ID_A}`,
    ]);
  });

  it("a folder that is not a valid zone folder is refused with its reason", async () => {
    for (const workFolder of ["", "../Captain", "Captain/../Memory", "a%2Fb", 42, ["Captain/"]]) {
      for (const action of ["preset-settings", "create-preset"]) {
        const res = await post({ action, label: "Captain", workFolder });
        expect(res.status, `${action} ${JSON.stringify(workFolder)}`).toBe(400);
        expect(((await res.json()) as { error: string }).error).toBe("invalid_work_folder");
      }
    }
    const res = await post({ action: "create-preset", label: "Captain", workFolder: "../x" });
    expect(((await res.json()) as { message: string }).message).toMatch(
      /^Invalid work folder: .*'\.\.' segments/
    );
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([TOKEN_A]);
  });

  it("preset-settings reports a top-level vault folder named like the assistant, whatever the case", async () => {
    await kvVaultBackend.write("Captain/rules.md", "# Rules");
    await kvVaultBackend.write("Memory/people.md", "# People");
    await kvVaultBackend.write("Agents/captain/state.md", "# State");
    const read = async (label: string) =>
      (await (await post({ action: "preset-settings", label })).json()) as {
        existingFolder: string | null;
        settings: { vaultWrite: string[] };
      };
    const found = await read("captain");
    expect(found.existingFolder).toBe("Captain/");
    // Only a suggestion: without `workFolder` the zone stays Agents/<name>/.
    expect(found.settings.vaultWrite).toEqual(["Agents/captain/"]);
    expect((await read("Chief of staff")).existingFolder).toBeNull();
    // A reserved folder is never suggested, and a nested one is not top-level.
    expect((await read("memory")).existingFolder).toBeNull();
    expect((await read("state.md")).existingFolder).toBeNull();
  });

  it("a vault that cannot be listed never blocks the flow", async () => {
    const list = vi.spyOn(kvVaultBackend, "list").mockRejectedValueOnce(new Error("vault down"));
    try {
      const res = await post({ action: "preset-settings", label: "Captain" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        existingFolder: string | null;
        settings: { vaultWrite: string[] };
      };
      expect(list).toHaveBeenCalled();
      expect(body.existingFolder).toBeNull();
      expect(body.settings.vaultWrite).toEqual(["Agents/captain/"]);
    } finally {
      list.mockRestore();
    }
  });
});

describe("AGT-11 — what the Devices tab gets per device", () => {
  it("AGT-11 — an assist device carries its last call and today's budget usage; others none", async () => {
    kvStore.set(
      `devices:${ID_A}`,
      JSON.stringify({
        label: "Cos",
        createdAt: "2026-11-01T00:00:00.000Z",
        access: "assist",
        deviceId: "dev_agt11dev",
        budgets: { outbound: 5 },
      })
    );
    await consumeBudget({ deviceId: "dev_agt11dev", kind: "outbound", limit: 5 });
    await consumeBudget({ deviceId: "dev_agt11dev", kind: "egress", limit: 200 });
    const ev = await writeAuditEvent({
      deviceId: "dev_agt11dev",
      kind: "tool_call",
      tool: "gmail_inbox",
      effect: "read",
      outcome: "executed",
    });
    const res = await GET(new Request("http://localhost/api/admin/devices"));
    const { devices } = (await res.json()) as {
      devices: { tokenId: string; activity: Record<string, unknown> | null }[];
    };
    const row = devices.find((d) => d.tokenId === ID_A)!;
    expect(row.activity).toMatchObject({ lastCallAt: ev.at });
    const budget = row.activity!.budget as { kind: string; used: number; limit: number }[];
    expect(budget).toEqual([
      { kind: "outbound", used: 1, limit: 5 },
      { kind: "proposals", used: 0, limit: 100 },
      { kind: "external", used: 0, limit: 100 },
      { kind: "egress", used: 1, limit: 200 },
      { kind: "vaultWrites", used: 0, limit: 500 },
    ]);

    kvStore.set(
      `devices:${ID_A}`,
      JSON.stringify({ label: "Laptop", createdAt: "2026-11-01T00:00:00.000Z", access: "full" })
    );
    const again = (await (await GET(new Request("http://localhost/api/admin/devices"))).json()) as {
      devices: { tokenId: string; activity: unknown }[];
    };
    expect(again.devices.find((d) => d.tokenId === ID_A)!.activity).toBeNull();
  });

  it("U9 — one last activity per device: the latest audit event, else lastSeenAt", async () => {
    kvStore.set(
      `devices:${ID_A}`,
      JSON.stringify({
        label: "Cos",
        createdAt: "2026-11-01T00:00:00.000Z",
        access: "assist",
        deviceId: "dev_u9device",
      })
    );
    const read = async () =>
      (
        (await (await GET(new Request("http://localhost/api/admin/devices"))).json()) as {
          devices: { tokenId: string; lastSeenAt: string | null; lastActivityAt: string | null }[];
        }
      ).devices.find((d) => d.tokenId === ID_A)!;
    const before = await read();
    expect(before.lastActivityAt).toBe(before.lastSeenAt);
    const ev = await writeAuditEvent({
      deviceId: "dev_u9device",
      kind: "proposal",
      outcome: "created",
      target: "prp_0123456789abcdef fact:Memory/x.md",
    });
    expect((await read()).lastActivityAt).toBe(ev.at);
  });
});
