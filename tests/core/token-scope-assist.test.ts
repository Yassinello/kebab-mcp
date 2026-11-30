/**
 * AGT-04 / AGT-06a — token resolution (src/core/token-scope.ts): refusal
 * reasons, the standing check run by the MCP auth step, and the caller
 * metadata the access gate reads (level, tool list, stable device id).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const rootKV = new Map<string, string>();
const tenantKV = new Map<string, string>();
let currentTenant: string | null = null;
let kvDown = false;

function mapStore(m: Map<string, string>) {
  return {
    get: async (k: string) => {
      if (kvDown) throw new Error("kv down");
      return m.get(k) ?? null;
    },
    set: async (k: string, v: string) => {
      m.set(k, v);
    },
  };
}

vi.mock("@/core/kv-store", () => ({
  getKVStore: () => mapStore(rootKV),
  getTenantKVStore: (t: string | null) => mapStore(t === null ? rootKV : tenantKV),
  kvScanAll: async () => [],
}));

vi.mock("@/core/request-context", () => ({
  getCurrentTenantId: () => currentTenant,
  getContextKVStore: () => mapStore(currentTenant === null ? rootKV : tenantKV),
}));

import {
  CallerMetaUnavailableError,
  getScopeExemptConnectorIds,
  resolveCallerMeta,
  resolveTokenAccess,
  resolveTokenStanding,
} from "@/core/token-scope";
import { toolGateContext } from "@/core/tool-gate-context";

const ID = "abcd1234";
const AT = "2026-11-01T00:00:00.000Z";

function put(kv: Map<string, string>, entry: Record<string, unknown> | string): void {
  kv.set(
    `devices:${ID}`,
    typeof entry === "string" ? entry : JSON.stringify({ label: "Agent", createdAt: AT, ...entry })
  );
}

beforeEach(() => {
  rootKV.clear();
  tenantKV.clear();
  currentTenant = null;
  kvDown = false;
});

describe("AGT-06a — resolveTokenAccess says why a device is refused", () => {
  it("AGT-06a — suspended, expired and revoked entries are refused with their reason", async () => {
    put(rootKV, { suspendedAt: AT });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "revoked", reason: "suspended" });
    put(rootKV, { expiresAt: "2020-01-01T00:00:00Z" });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "revoked", reason: "expired" });
    put(rootKV, { revokedAt: AT });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "revoked", reason: "revoked" });
    put(rootKV, { expiresAt: "2099-01-01T00:00:00Z" });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "full" });
  });

  it("AGT-04 — a managed token needs a readable entry; a legacy one does not", async () => {
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "full" });
    expect(await resolveTokenAccess(ID, { managed: false })).toEqual({ kind: "full" });
    expect(await resolveTokenAccess(ID, { managed: true })).toEqual({
      kind: "revoked",
      reason: "missing_entry",
    });
    put(rootKV, "{corrupt");
    expect(await resolveTokenAccess(ID, { managed: true })).toEqual({
      kind: "revoked",
      reason: "missing_entry",
    });
    // Legacy + corrupt: closed to the scope-exempt core connectors, as before.
    const legacy = await resolveTokenAccess(ID);
    expect(legacy.kind).toBe("scoped");
    put(rootKV, { managed: true, access: "memory" });
    expect(await resolveTokenAccess(ID, { managed: true })).toEqual({ kind: "full" });
  });

  it("AGT-06a — a suspension in the tenant namespace refuses too", async () => {
    currentTenant = "acme";
    put(rootKV, {});
    put(tenantKV, { suspendedAt: AT });
    expect(await resolveTokenAccess(ID)).toEqual({ kind: "revoked", reason: "suspended" });
  });
});

describe("AGT-04 — resolveTokenStanding (run by the MCP auth step)", () => {
  it("AGT-04 — no token id (loopback) and legacy tokens without an entry are served", async () => {
    expect(await resolveTokenStanding(null)).toEqual({ ok: true });
    expect(await resolveTokenStanding(ID)).toEqual({ ok: true });
    currentTenant = "acme";
    expect(await resolveTokenStanding(ID)).toEqual({ ok: true });
  });

  it("AGT-06a — refused devices get 401 with a message of their own", async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ suspendedAt: AT }, /suspended/],
      [{ expiresAt: "2020-01-01T00:00:00Z" }, /expired/],
      [{ revokedAt: AT }, /revoked or rotated/],
    ];
    for (const [entry, message] of cases) {
      put(rootKV, entry);
      const s = await resolveTokenStanding(ID);
      expect(s).toMatchObject({ ok: false, status: 401 });
      expect(s.ok === false && s.message).toMatch(message);
    }
    rootKV.clear();
    const gone = await resolveTokenStanding(ID, { managed: true });
    expect(gone).toMatchObject({ ok: false, status: 401 });
    expect(gone.ok === false && gone.message).toMatch(/no settings on this instance/);
  });

  it("AGT-04 — assist or managed + tenant header ⇒ 403; without the header ⇒ served", async () => {
    const rootOnly: [Record<string, unknown>, boolean][] = [
      [{ access: "assist" }, false],
      [{ access: "memory", managed: true }, false],
      [{ access: "memory", managed: true }, true],
      [{ access: "full" }, true],
    ];
    for (const [entry, managed] of rootOnly) {
      put(rootKV, entry);
      currentTenant = null;
      expect(await resolveTokenStanding(ID, { managed })).toEqual({ ok: true });
      currentTenant = "acme";
      const s = await resolveTokenStanding(ID, { managed });
      expect(s).toMatchObject({ ok: false, status: 403 });
      expect(s.ok === false && s.message).toMatch(/tenant header/);
    }
  });

  it("AGT-04 — legacy read / memory / full entries keep their tenant header", async () => {
    currentTenant = "acme";
    for (const access of ["read", "memory", "full"]) {
      put(rootKV, { access });
      expect(await resolveTokenStanding(ID)).toEqual({ ok: true });
    }
    // An entry in the tenant namespace that says assist is refused as well.
    put(tenantKV, { access: "assist" });
    expect(await resolveTokenStanding(ID)).toMatchObject({ ok: false, status: 403 });
  });

  it("AGT-04 — a KV error is not swallowed (the auth step fails closed on it)", async () => {
    kvDown = true;
    await expect(resolveTokenStanding(ID)).rejects.toThrow(/kv down/);
  });
});

describe("AGT-04 — resolveCallerMeta feeds the access gate", () => {
  it("AGT-04 — a legacy token without an entry: full, no tool list", async () => {
    const meta = await resolveCallerMeta(ID);
    expect(meta).toMatchObject({
      tokenId: ID,
      access: "full",
      writeAllowed: true,
      tools: null,
      deviceId: ID,
      managed: false,
    });
    expect(toolGateContext(meta)).toMatchObject({ access: "full", tools: null });
  });

  it("AGT-04 — the tool list, the stable device id and the level come from the entry", async () => {
    put(rootKV, {
      access: "assist",
      managed: true,
      deviceId: "dev_0123456789abcdef",
      tools: ["gmail_inbox", "gmail_draft"],
    });
    const meta = await resolveCallerMeta(ID, { managed: true });
    expect(meta.access).toBe("assist");
    expect(meta.writeAllowed).toBe(false);
    expect(meta.managed).toBe(true);
    expect(meta.deviceId).toBe("dev_0123456789abcdef");
    expect([...meta.tools!]).toEqual(["gmail_inbox", "gmail_draft"]);
    expect([...meta.toolListExempt!].sort()).toEqual(getScopeExemptConnectorIds().sort());
    expect(meta.toolListExempt!.has("admin")).toBe(false);
    const gate = toolGateContext(meta);
    expect(gate.access).toBe("assist");
    expect(gate.tools).toBe(meta.tools);
    expect(gate.exemptConnectors).toBe(meta.toolListExempt);
  });

  it("AGT-04 — root and tenant lists intersect; the most restrictive level wins", async () => {
    currentTenant = "acme";
    put(rootKV, { access: "full", tools: ["a", "b", "c"] });
    put(tenantKV, { access: "memory", tools: ["b", "c", "d"] });
    const meta = await resolveCallerMeta(ID);
    expect(meta.access).toBe("memory");
    expect([...meta.tools!]).toEqual(["b", "c"]);
    // A list in one namespace only still applies.
    put(tenantKV, { access: "full" });
    expect([...(await resolveCallerMeta(ID)).tools!]).toEqual(["a", "b", "c"]);
    // An empty list is a lock, not "no list".
    put(rootKV, { access: "full", tools: [] });
    const locked = await resolveCallerMeta(ID);
    expect(locked.tools).not.toBeNull();
    expect(locked.tools!.size).toBe(0);
  });

  it("AGT-04 — refused, corrupt or missing-managed entries resolve to read (fail closed)", async () => {
    put(rootKV, { access: "full", suspendedAt: AT });
    expect((await resolveCallerMeta(ID)).access).toBe("read");
    put(rootKV, { access: "full", tools: "everything" });
    expect((await resolveCallerMeta(ID)).access).toBe("read");
    rootKV.clear();
    expect((await resolveCallerMeta(ID, { managed: true })).access).toBe("read");
    // A KV error is no partial answer: the request is refused (503).
    kvDown = true;
    await expect(resolveCallerMeta(ID)).rejects.toBeInstanceOf(CallerMetaUnavailableError);
  });

  it("AGT-01 — an approval mode that cannot be determined is the restrictive one", async () => {
    put(rootKV, { access: "assist" });
    const meta = await resolveCallerMeta(ID);
    // config-facade needs the real request context, which this file mocks
    // away: reading KEBAB_APPROVAL_MODE throws, and the gate context falls
    // back to "confirm" (an assist device then sends nothing).
    expect(toolGateContext(meta).approvalMode).toBe("confirm");
    expect(toolGateContext(null)).toMatchObject({ access: "full", tools: null });
  });
});
