/**
 * F-2 / priority 9 (2026-11 audit) — in-memory clients and backends are
 * keyed by tenant (and credentials), never shared across tenants on a warm
 * instance: Unipile and Composio SDK clients, the Drive and GitHub storage
 * backends.
 */
import { describe, it, expect, vi } from "vitest";
import { getCurrentTenantId, runWithTenant } from "@/core/request-context";

const CONFIG: Record<string, Record<string, string>> = {
  a: { UNIPILE_DSN: "a.unipile.test:1", UNIPILE_TOKEN: "tok-a", COMPOSIO_API_KEY: "ck-a" },
  b: { UNIPILE_DSN: "b.unipile.test:1", UNIPILE_TOKEN: "tok-b", COMPOSIO_API_KEY: "ck-b" },
};

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (key: string) => CONFIG[getCurrentTenantId() ?? ""]?.[key],
}));

vi.mock("unipile-node-sdk", () => ({
  UnipileClient: class {
    constructor(
      readonly baseUrl: string,
      readonly token: string
    ) {}
  },
}));

vi.mock("@composio/core", () => ({
  Composio: class {
    readonly apiKey: string;
    constructor(opts: { apiKey: string }) {
      this.apiKey = opts.apiKey;
    }
  },
}));

describe("F-2 — no client crosses tenants", () => {
  it("F-2 — Unipile: each tenant gets a client built with its own DSN and token", async () => {
    const { getUnipileClient } = await import("@/connectors/unipile/lib/client");
    const a = (await runWithTenant("a", () => getUnipileClient())) as unknown as {
      token: string;
    };
    const b = (await runWithTenant("b", () => getUnipileClient())) as unknown as {
      token: string;
    };
    expect(a.token).toBe("tok-a");
    expect(b.token).toBe("tok-b");
    expect(await runWithTenant("a", () => getUnipileClient())).toBe(a);
  });

  it("F-2 — Composio: each tenant gets a client built with its own key", async () => {
    const { getComposioClient } = await import("@/connectors/composio/lib/composio-client");
    const a = (await runWithTenant("a", () => getComposioClient())) as unknown as {
      apiKey: string;
    };
    const b = (await runWithTenant("b", () => getComposioClient())) as unknown as {
      apiKey: string;
    };
    expect(a.apiKey).toBe("ck-a");
    expect(b.apiKey).toBe("ck-b");
  });

  it("F-2 — Drive storage: the same folder in two tenants is two backends", async () => {
    const { storageBackend } = await import("@/connectors/vault/lib/select");
    const setting = {
      kind: "drive" as const,
      github: null,
      drive: { account: "default", folderId: "f1", folderName: "Doggybrain" },
      updatedAt: null,
    };
    const a = await runWithTenant("a", () => storageBackend("drive", setting));
    const b = await runWithTenant("b", () => storageBackend("drive", setting));
    expect(a).not.toBe(b);
    expect(await runWithTenant("a", () => storageBackend("drive", setting))).toBe(a);
  });
});
