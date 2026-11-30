/**
 * AGT-05 (a) and AGT-10 — an unattended agent cannot approve itself or raise
 * its own rights.
 *
 *  AGT-10: `validateConfigChange` refuses, for an `assist` caller, any change
 *  that targets a client or a tool toggle; `assist` is never an accepted
 *  value of a kebab_config proposal; at `assist`, kebab_setup and
 *  skill_template_install are refused (my_context_update only proposes
 *  since lot B, PRP-02).
 *
 *  AGT-05 (a): if a key that opens the dashboard is an `assist` device anyway
 *  (degraded setup), the dashboard session carrying it cannot decide an
 *  approval or a settings proposal.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const kvStore = new Map<string, string>();
let envVars: Record<string, string> = {};

type Level = "read" | "memory" | "assist" | "full";
type Dev = {
  tokenId: string;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  connectors: string[] | null;
  skillTags: string[] | null;
  profile: string | null;
  access: Level;
};
let devices: Dev[] = [];
const disabledTools = new Set<string>();

vi.mock("@/core/request-context", async (orig) => {
  const kv = {
    kind: "filesystem" as const,
    get: async (k: string) => kvStore.get(k) ?? null,
    set: async (k: string, v: string) => void kvStore.set(k, v),
    delete: async (k: string) => void kvStore.delete(k),
    list: async () => [],
    incr: async (k: string) => {
      const n = parseInt(kvStore.get(k) ?? "0", 10) + 1;
      kvStore.set(k, String(n));
      return n;
    },
    setIfNotExists: async (k: string, v: string) => {
      if (kvStore.has(k)) return { ok: false as const, existing: kvStore.get(k)! };
      kvStore.set(k, v);
      return { ok: true as const };
    },
  };
  return {
    ...(await orig<typeof import("@/core/request-context")>()),
    getContextKVStore: () => kv,
    getCurrentTenantId: () => null,
    getRequestOrigin: () => null,
  };
});

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (key: string) => envVars[key],
}));

vi.mock("@/core/signing-secret", async (orig) => ({
  ...(await orig<typeof import("@/core/signing-secret")>()),
  getSigningSecret: async () => "1".repeat(64),
}));

vi.mock("@/core/first-run", () => ({
  getBootstrapAuthToken: () => null,
  isClaimer: async () => false,
  rehydrateBootstrapAsync: async () => undefined,
}));

const instance = { displayName: "Kebab House", timezone: "Europe/Paris", locale: "fr-FR" };
vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ ...instance, contextPath: "System/context.md" }),
  saveInstanceConfig: vi.fn(async (patch: Partial<typeof instance>) => {
    Object.assign(instance, patch);
  }),
}));

vi.mock("@/core/devices", async (orig) => ({
  ...(await orig<typeof import("@/core/devices")>()),
  listDevices: async () => devices.map((d) => ({ ...d })),
  setDeviceAccessLevel: vi.fn(async (id: string, access: Level) => {
    const d = devices.find((x) => x.tokenId === id);
    if (d) d.access = access;
  }),
  setDeviceProfile: vi.fn(async () => undefined),
  setDeviceLabel: vi.fn(async () => undefined),
}));

vi.mock("@/core/profiles", async (orig) => ({
  ...(await orig<typeof import("@/core/profiles")>()),
  listProfiles: async () => [{ name: "default" }, { name: "work" }],
}));

vi.mock("@/core/tool-toggles", () => ({
  getDisabledTools: async () => new Set(disabledTools),
  setToolDisabled: vi.fn(async (name: string, disabled: boolean) => {
    if (disabled) disabledTools.add(name);
    else disabledTools.delete(name);
  }),
}));

vi.mock("@/core/registry", async (orig) => ({
  ...(await orig<typeof import("@/core/registry")>()),
  resolveRegistryAsync: async () => [
    {
      manifest: {
        id: "vault",
        label: "Memory Vault",
        tools: [{ name: "vault_read" }, { name: "vault_delete" }],
      },
      enabled: true,
      reason: "active",
    },
  ],
}));

type Meta = {
  tokenId: string | null;
  label: string | null;
  profile: string | null;
  access: Level;
  writeAllowed: boolean;
};
const caller: { meta: Meta | null } = { meta: null };
vi.mock("@/core/token-scope", async (orig) => ({
  ...(await orig<typeof import("@/core/token-scope")>()),
  getCallerMeta: () => caller.meta,
}));

import { POST } from "../../app/api/approvals/[id]/route";
import { handleKebabConfig, kebabConfigSchema } from "@/connectors/house/tools/config-tool";
import { handleKebabSetup } from "@/connectors/context/tools/setup";
import { contextConnector } from "@/connectors/context/manifest";
import {
  ASSIST_NO_SELF_ELEVATION,
  applyConfigChange,
  validateConfigChange,
  type ProposerScope,
} from "@/core/config-proposals";
import { createPreview, getPreview, signApproval } from "@/core/approvals";
import { isToolAllowedForAccess, type ToolGateContext } from "@/core/tool-access";
import { setDeviceAccessLevel } from "@/core/devices";
import { tokenId } from "@/core/auth";
import { z } from "zod";

const LEVELS: Level[] = ["read", "memory", "assist", "full"];
const ADMIN = "admin-token-for-assist-tests";
const SELF = "aaaa1111";
const OTHER = "bbbb2222";

function meta(access: Level): Meta {
  return { tokenId: SELF, label: "Agent", profile: null, access, writeAllowed: access === "full" };
}

/** The scope kebab_config builds for a caller at a level (no connector scope). */
function scopeOf(access: Level): ProposerScope {
  return { selfId: SELF, restricted: access !== "full", access };
}

function out(r: { content: { type: string; text?: string }[] }) {
  return JSON.parse((r.content[0] as { text: string }).text) as Record<string, unknown>;
}

beforeEach(() => {
  kvStore.clear();
  envVars = { ADMIN_AUTH_TOKEN: ADMIN, KEBAB_PUBLIC_URL: "https://kebab.test" };
  caller.meta = null;
  disabledTools.clear();
  devices = [
    {
      tokenId: SELF,
      label: "Agent",
      createdAt: "2026-11-01",
      lastSeenAt: null,
      connectors: null,
      skillTags: null,
      profile: null,
      access: "read",
    },
    {
      tokenId: OTHER,
      label: "Laptop",
      createdAt: "2026-11-02",
      lastSeenAt: null,
      connectors: null,
      skillTags: null,
      profile: null,
      access: "memory",
    },
  ];
  vi.mocked(setDeviceAccessLevel).mockClear();
});

describe("AGT-10 — validateConfigChange, each action at the four levels", () => {
  /** What each level may propose: [read, memory, assist, full]. */
  type Change = Record<string, unknown>;
  const ACTIONS: [string, (level: Level) => Change, [boolean, boolean, boolean, boolean]][] = [
    [
      "instance settings",
      () => ({ instance: { timezone: "America/New_York" } }),
      [true, true, true, true],
    ],
    [
      "its own access level",
      // A level it does not have yet (a no-op change is refused for everyone).
      (level) => ({ device: { id: SELF, access: level === "full" ? "read" : "full" } }),
      [true, true, false, true],
    ],
    // PRF-07: a client's profile is never proposable, at any level.
    [
      "its own profile",
      () => ({ device: { id: SELF, profile: "work" } }),
      [false, false, false, false],
    ],
    ["its own name", () => ({ device: { id: SELF, label: "Chief" } }), [true, true, false, true]],
    [
      "another client's access",
      () => ({ device: { id: OTHER, access: "full" } }),
      [false, false, false, true],
    ],
    [
      "turning a tool off",
      () => ({ tool: { name: "vault_delete", enabled: false } }),
      [true, true, false, true],
    ],
  ];

  for (const [name, change, expected] of ACTIONS) {
    it.each(LEVELS.map((l, i) => [l, expected[i]] as const))(
      `AGT-10 — ${name} proposed at %s → %s`,
      async (level, ok) => {
        devices[0]!.access = level;
        const v = await validateConfigChange(change(level), scopeOf(level));
        expect(v.ok).toBe(ok);
      }
    );
  }

  it("AGT-10 — an assist caller gets the no-self-elevation refusal for any client or tool change", async () => {
    devices[0]!.access = "assist";
    for (const change of [
      { device: { id: SELF, access: "full" } },
      { device: { id: SELF, access: "read" } },
      { device: { id: SELF, label: "x" } },
      { device: { id: OTHER, profile: "work" } },
      { tool: { name: "vault_delete", enabled: true } },
      { tool: { name: "vault_read", enabled: false } },
    ]) {
      const v = await validateConfigChange(change, scopeOf("assist"));
      expect(v).toEqual({ ok: false, error: ASSIST_NO_SELF_ELEVATION });
    }
  });

  it.each(LEVELS)("AGT-10 — `assist` is never an accepted value, proposed at %s", async (level) => {
    const v = await validateConfigChange(
      { device: { id: OTHER, access: "assist" } },
      { selfId: SELF, restricted: false, access: level }
    );
    expect(v.ok).toBe(false);
    const own = await validateConfigChange(
      { device: { id: SELF, access: "assist" } },
      scopeOf(level)
    );
    expect(own.ok).toBe(false);
  });

  it("AGT-10 — a stored proposal for `assist` is refused when the owner applies it", async () => {
    const r = await applyConfigChange({ device: { id: OTHER, access: "assist" } });
    expect(r.ok).toBe(false);
    expect(setDeviceAccessLevel).not.toHaveBeenCalled();
  });

  it("AGT-10 — the kebab_config schema does not offer assist", () => {
    const device = z.object(kebabConfigSchema).shape.device;
    expect(device.safeParse({ id: SELF, access: "assist" }).success).toBe(false);
    for (const access of ["read", "memory", "full"]) {
      expect(device.safeParse({ id: SELF, access }).success).toBe(true);
    }
  });
});

describe("AGT-10 — kebab_config called by an assist client", () => {
  beforeEach(() => {
    devices[0]!.access = "assist";
    caller.meta = meta("assist");
  });

  it("AGT-10 — propose is refused for a client or a tool, and nothing is stored", async () => {
    for (const args of [
      { device: { id: SELF, access: "full" } },
      { device: { id: OTHER, access: "read" } },
      { tool: { name: "vault_delete", enabled: true } },
    ]) {
      const r = await handleKebabConfig({ action: "propose", ...args } as Parameters<
        typeof handleKebabConfig
      >[0]);
      expect(r.isError).toBe(true);
      expect(out(r).error).toBe(ASSIST_NO_SELF_ELEVATION);
    }
    expect([...kvStore.keys()].filter((k) => k.startsWith("approvals:"))).toEqual([]);
  });

  it("AGT-10 — it still reads the settings, limited to its own client", async () => {
    const r = out(await handleKebabConfig({ action: "get" }));
    expect(r.clients_shown).toBe("this client only");
    expect((r.clients as { id: string; access: string }[]).map((c) => c.id)).toEqual([SELF]);
    expect((r.clients as { access: string }[])[0]!.access).toBe("assist");
  });
});

describe("AGT-10 — kebab_setup, skill_template_install and my_context_update at assist", () => {
  const gate = (access: Level): ToolGateContext => ({ access, tools: null, approvalMode: "link" });
  const toolOf = (name: string) => contextConnector.tools.find((t) => t.name === name)!;

  it.each(LEVELS)("AGT-10 — kebab_setup at %s", async (level) => {
    caller.meta = meta(level);
    const r = await handleKebabSetup({ action: "status" });
    if (level === "assist") {
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toMatch(/its profile is Asks first/);
      // Nothing was written: no onboarding state.
      expect([...kvStore.keys()]).toEqual([]);
    } else {
      expect(r.isError).toBeFalsy();
      expect(r.content[0]!.text).toMatch(/STEP 1\/5/);
    }
  });

  it("AGT-10 — kebab_setup refuses every action at assist", async () => {
    caller.meta = meta("assist");
    for (const action of ["status", "complete", "goto", "reset"] as const) {
      const r = await handleKebabSetup({ action, step: "profile" });
      expect(r.isError, action).toBe(true);
    }
    expect([...kvStore.keys()]).toEqual([]);
  });

  // Lot B (PRP-02) changed my_context_update: at assist it is allowed and
  // only files a profile proposal (see tests/core/brain-proposals-tools.test.ts).
  // skill_template_install stays refused.
  it("PRP-02 — my_context_update passes the gate at assist (it only proposes), not at read", () => {
    const tool = toolOf("my_context_update");
    expect(tool.effect).toBe("memory");
    expect(isToolAllowedForAccess(tool, gate("read"), "context")).toBe(false);
    expect(isToolAllowedForAccess(tool, gate("memory"), "context")).toBe(true);
    expect(isToolAllowedForAccess(tool, gate("assist"), "context")).toBe(true);
    expect(isToolAllowedForAccess(tool, gate("full"), "context")).toBe(true);
  });

  it.each(["skill_template_install"])(
    "AGT-10 — %s is refused by the gate at assist (and at read), allowed at memory and full",
    (name) => {
      const tool = toolOf(name);
      expect(tool.effect).toBe("memory");
      expect(isToolAllowedForAccess(tool, gate("read"), "context")).toBe(false);
      expect(isToolAllowedForAccess(tool, gate("memory"), "context")).toBe(true);
      expect(isToolAllowedForAccess(tool, gate("assist"), "context")).toBe(false);
      expect(isToolAllowedForAccess(tool, gate("full"), "context")).toBe(true);
      // Not even when the owner listed it, or through the core exemption.
      expect(
        isToolAllowedForAccess(
          tool,
          { ...gate("assist"), tools: new Set([name]), exemptConnectors: new Set(["context"]) },
          "context"
        )
      ).toBe(false);
    }
  );
});

describe("AGT-05 — a dashboard session of an assist device cannot decide", () => {
  async function pendingPreview(): Promise<{ id: string; sig: string }> {
    const rec = await createPreview({
      tool: "gmail_send",
      summary: {
        account: "me@example.com",
        recipient: "maria@example.com",
        text: "Hello",
        details: {},
      },
      payload: { to: "maria@example.com" },
    });
    return { id: rec.id, sig: await signApproval(rec.id, null) };
  }

  function decide(id: string, sig: string, cookieToken: string, decision = "approve") {
    const req = new Request(`https://kebab.test/api/approvals/${id}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "kebab.test",
        cookie: `kebab_admin_token=${cookieToken}`,
        "sec-fetch-site": "same-origin",
        origin: "https://kebab.test",
      },
      body: JSON.stringify({ decision, sig, tenant: null }),
    });
    return POST(req, { params: Promise.resolve({ id }) });
  }

  it("AGT-05 — the decision is refused in the degraded case, and the preview stays pending", async () => {
    // Degraded: the admin key itself carries an `assist` device entry.
    kvStore.set(
      `devices:${tokenId(ADMIN)}`,
      JSON.stringify({ label: "Agent", createdAt: "2026-11-01", access: "assist" })
    );
    const { id, sig } = await pendingPreview();
    for (const decision of ["approve", "reject"]) {
      const res = await decide(id, sig, ADMIN, decision);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, error: "assist_session" });
    }
    expect((await getPreview(id))?.status).toBe("pending");
  });

  it("AGT-05 — a settings proposal is refused the same way", async () => {
    kvStore.set(
      `devices:${tokenId(ADMIN)}`,
      JSON.stringify({ label: "Agent", createdAt: "2026-11-01", access: "assist" })
    );
    caller.meta = meta("full");
    devices[0]!.access = "full";
    const proposed = out(
      await handleKebabConfig({ action: "propose", device: { id: OTHER, access: "full" } })
    );
    const url = new URL(proposed.confirmation_url as string);
    const id = url.pathname.split("/").pop()!;
    const res = await decide(id, url.searchParams.get("sig")!, ADMIN);
    expect(res.status).toBe(403);
    expect(setDeviceAccessLevel).not.toHaveBeenCalled();
  });

  it.each(["read", "memory", "full"])(
    "AGT-05 — an admin key whose device is %s still decides (unchanged)",
    async (access) => {
      kvStore.set(
        `devices:${tokenId(ADMIN)}`,
        JSON.stringify({ label: "Main", createdAt: "2026-11-01", access })
      );
      const { id, sig } = await pendingPreview();
      const res = await decide(id, sig, ADMIN);
      expect(res.status).toBe(200);
      expect((await getPreview(id))?.status).toBe("approved");
    }
  );

  it("AGT-05 — an admin key without a device entry still decides (unchanged)", async () => {
    const { id, sig } = await pendingPreview();
    const res = await decide(id, sig, ADMIN);
    expect(res.status).toBe(200);
  });
});
