/**
 * AGT-03 — dynamic tools (API connections, Custom Tools).
 *
 *  - a NEW non-GET API tool is stored `destructive: true`; stored tools are
 *    never rewritten; the inconsistent ones are reported to the editor;
 *  - the effect an `assist` device sees is derived each time the manifest is
 *    built from the store: GET = read + egress, anything else = open; a
 *    Custom Tool is open when it is destructive or one of its steps is.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const packs: {
  manifest: { id: string; tools: unknown[]; refresh?: (() => Promise<void>) | undefined };
}[] = [];

vi.mock("@/core/registry", async (orig) => ({
  ...(await orig<typeof import("@/core/registry")>()),
  getEnabledPacksLazy: async () => packs.map((p) => ({ ...p, enabled: true, reason: "active" })),
}));

import {
  createApiConnection,
  createApiTool,
  isInconsistentApiTool,
  listApiTools,
  primeApiToolsCache,
  updateApiTool,
  _resetApiToolsCacheForTests,
} from "@/connectors/api/store";
import { apiConnectionsConnector, buildApiToolDefinition } from "@/connectors/api/manifest";
import {
  buildCustomToolDefinition,
  customToolsConnector,
  _resetCustomToolStepFactsForTests,
} from "@/connectors/custom-tools/manifest";
import { _resetCustomToolsCacheForTests } from "@/connectors/custom-tools/store";
import type { CustomTool } from "@/connectors/custom-tools/types";
import { assistClassOf, isToolAllowedForAccess, type ToolGateContext } from "@/core/tool-access";
import { getKVStore, resetKVStoreCache } from "@/core/kv-store";

const AT = "2026-11-01T00:00:00.000Z";
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function gate(access: ToolGateContext["access"], tools: string[] | null = null): ToolGateContext {
  return { access, tools: tools ? new Set(tools) : null, approvalMode: "link" };
}

let tmp: string;
const prevKv = process.env["MYMCP_KV_PATH"];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-dyn-"));
  process.env["MYMCP_KV_PATH"] = path.join(tmp, "kv.json");
  resetKVStoreCache();
  _resetApiToolsCacheForTests();
  _resetCustomToolsCacheForTests();
  _resetCustomToolStepFactsForTests();
  packs.length = 0;
});

afterEach(async () => {
  if (prevKv === undefined) delete process.env["MYMCP_KV_PATH"];
  else process.env["MYMCP_KV_PATH"] = prevKv;
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true });
});

async function connection(): Promise<string> {
  const c = await createApiConnection({
    name: "C",
    baseUrl: "https://api.example.com",
    auth: { type: "none" },
  });
  return c.id;
}

describe("AGT-03 — API tools in the store", () => {
  it.each(METHODS)(
    "AGT-03 — a new %s tool is stored destructive unless it is a GET",
    async (method) => {
      const connectionId = await connection();
      const implicit = await createApiTool({
        connectionId,
        name: "implicit",
        method,
        pathTemplate: "/x",
      });
      const explicit = await createApiTool({
        connectionId,
        name: "explicit",
        method,
        pathTemplate: "/x",
        destructive: false,
      });
      expect(implicit.destructive).toBe(method !== "GET");
      expect(explicit.destructive).toBe(method !== "GET");
      expect(isInconsistentApiTool(implicit)).toBe(false);
    }
  );

  it("AGT-03 — a GET tool may still be declared destructive by its author", async () => {
    const connectionId = await connection();
    const t = await createApiTool({
      connectionId,
      name: "get_that_writes",
      method: "GET",
      pathTemplate: "/trigger",
      destructive: true,
    });
    expect(t.destructive).toBe(true);
  });

  it("AGT-03 — stored tools are not rewritten, and the inconsistent ones are reported", async () => {
    const connectionId = await connection();
    const row = (name: string, method: string, destructive: boolean) => ({
      id: `tool_${name}`,
      connectionId,
      name,
      description: "",
      method,
      pathTemplate: "/x",
      arguments: [],
      queryTemplate: {},
      bodyTemplate: "",
      readOrWrite: "read",
      destructive,
      timeoutMs: 30000,
      createdAt: AT,
      updatedAt: AT,
    });
    const stored = [
      row("old_post", "POST", false),
      row("old_delete", "DELETE", false),
      row("ok_post", "POST", true),
      row("ok_get", "GET", false),
    ];
    await getKVStore().set("api:tools", JSON.stringify(stored));

    // Reading, priming and building the manifest leave the store untouched.
    await primeApiToolsCache();
    void apiConnectionsConnector.tools;
    const tools = await listApiTools();
    expect(JSON.parse((await getKVStore().get("api:tools"))!)).toEqual(stored);
    expect(tools.filter(isInconsistentApiTool).map((t) => t.name)).toEqual([
      "old_post",
      "old_delete",
    ]);

    // The owner fixes one in the editor: an update keeps what it is given.
    const fixed = await updateApiTool("tool_old_post", { destructive: true });
    expect(fixed?.destructive).toBe(true);
    expect((await listApiTools()).filter(isInconsistentApiTool).map((t) => t.name)).toEqual([
      "old_delete",
    ]);
  });
});

describe("AGT-03 — the effect of an API tool, derived when the manifest is built", () => {
  const tool = (method: (typeof METHODS)[number], destructive: boolean) =>
    buildApiToolDefinition({
      id: "t",
      connectionId: "c",
      name: `api_${method.toLowerCase()}`,
      description: "",
      method,
      pathTemplate: "/x",
      arguments: [],
      queryTemplate: {},
      bodyTemplate: "",
      readOrWrite: "read",
      destructive,
      timeoutMs: 30000,
      createdAt: AT,
      updatedAt: AT,
    });

  it.each([true, false])("AGT-03 — GET is a read with egress (stored destructive: %s)", (flag) => {
    const def = tool("GET", flag);
    expect(def.destructive).toBe(flag);
    expect(assistClassOf(def)).toEqual({ effect: null, egress: true });
    expect(isToolAllowedForAccess(def, gate("assist"))).toBe(false);
    expect(isToolAllowedForAccess(def, gate("assist", ["api_get"]))).toBe(true);
  });

  it.each(
    METHODS.filter((m) => m !== "GET").flatMap((m) => [[m, true] as const, [m, false] as const])
  )(
    "AGT-03 — %s is open (stored destructive: %s), refused for assist even when listed",
    (method, flag) => {
      const def = tool(method, flag);
      expect(def.destructive).toBe(flag);
      expect(assistClassOf(def).effect).toBe("open");
      expect(isToolAllowedForAccess(def, gate("assist"))).toBe(false);
      expect(isToolAllowedForAccess(def, gate("assist", [def.name]))).toBe(false);
      // Unchanged for the historical levels: the stored flag decides.
      expect(isToolAllowedForAccess(def, gate("read"))).toBe(!flag);
      expect(isToolAllowedForAccess(def, gate("memory"))).toBe(!flag);
      expect(isToolAllowedForAccess(def, gate("full"))).toBe(true);
    }
  );
});

describe("AGT-03 — the effect of a Custom Tool, derived when the manifest is built", () => {
  const custom = (id: string, destructive: boolean, steps: CustomTool["steps"]): CustomTool => ({
    id,
    description: id,
    destructive,
    inputs: [],
    steps,
    createdAt: AT,
    updatedAt: AT,
  });
  const step = (toolName: string): CustomTool["steps"][number] => ({
    kind: "tool",
    toolName,
    args: {},
  });
  const transform: CustomTool["steps"][number] = {
    kind: "transform",
    template: "x",
    saveAs: "out",
  };

  async function withStore(tools: CustomTool[]): Promise<void> {
    await getKVStore().set("custom-tools:all", JSON.stringify(tools));
    await customToolsConnector.refresh!();
  }

  beforeEach(() => {
    packs.push({
      manifest: {
        id: "vault",
        tools: [
          { name: "v_read", destructive: false },
          { name: "v_fetch", destructive: false, egress: true },
          { name: "v_write", destructive: true, effect: "memory", memoryWrite: true },
          { name: "v_delete", destructive: true, effect: "open" },
        ],
      },
    });
    packs.push({ manifest: apiConnectionsConnector });
    packs.push({ manifest: customToolsConnector });
  });

  it("AGT-03 — only reads (or transforms) ⇒ a read with egress", async () => {
    await withStore([]);
    for (const steps of [
      [transform],
      [step("v_read")],
      [step("v_read"), step("v_fetch"), transform],
    ]) {
      const def = buildCustomToolDefinition(custom("ct", false, steps));
      expect(def.dynamicEffect).toBe("read");
      expect(assistClassOf(def)).toEqual({ effect: null, egress: true });
      expect(isToolAllowedForAccess(def, gate("assist"))).toBe(false);
      expect(isToolAllowedForAccess(def, gate("assist", ["ct"]))).toBe(true);
    }
  });

  it("AGT-03 — a Custom Tool with a destructive step is open, whatever its stored flag", async () => {
    await withStore([]);
    for (const write of ["v_write", "v_delete"]) {
      const def = buildCustomToolDefinition(custom("ct", false, [step("v_read"), step(write)]));
      expect(def.destructive).toBe(false);
      expect(def.dynamicEffect).toBe("open");
      expect(isToolAllowedForAccess(def, gate("assist", ["ct"]))).toBe(false);
      // The historical levels keep reading the stored flag.
      expect(isToolAllowedForAccess(def, gate("read"))).toBe(true);
    }
  });

  it("AGT-03 — a destructive Custom Tool is open even with read-only steps", async () => {
    await withStore([]);
    const def = buildCustomToolDefinition(custom("ct", true, [step("v_read")]));
    expect(def.dynamicEffect).toBe("open");
    expect(def.egress).toBeUndefined();
  });

  it("AGT-03 — a step that calls a non-GET API tool stored as non-destructive makes it open", async () => {
    const connectionId = await connection();
    await getKVStore().set(
      "api:tools",
      JSON.stringify([
        {
          id: "tool_1",
          connectionId,
          name: "legacy_post",
          description: "",
          method: "POST",
          pathTemplate: "/x",
          arguments: [],
          queryTemplate: {},
          bodyTemplate: "",
          readOrWrite: "read",
          destructive: false,
          timeoutMs: 30000,
          createdAt: AT,
          updatedAt: AT,
        },
      ])
    );
    // The Custom Tools refresh primes the API tools itself (cold start).
    await withStore([]);
    const def = buildCustomToolDefinition(custom("ct", false, [step("legacy_post")]));
    expect(def.dynamicEffect).toBe("open");
  });

  it("AGT-03 — nested Custom Tools are followed; a cycle or an unknown tool is open", async () => {
    const leafWrite = custom("leaf_write", false, [step("v_delete")]);
    const leafRead = custom("leaf_read", false, [step("v_read")]);
    const a = custom("loop_a", false, [step("loop_b")]);
    const b = custom("loop_b", false, [step("loop_a")]);
    await withStore([leafWrite, leafRead, a, b]);
    expect(buildCustomToolDefinition(custom("top", false, [step("leaf_read")])).dynamicEffect).toBe(
      "read"
    );
    expect(
      buildCustomToolDefinition(custom("top", false, [step("leaf_write")])).dynamicEffect
    ).toBe("open");
    expect(buildCustomToolDefinition(a).dynamicEffect).toBe("open");
    expect(
      buildCustomToolDefinition(custom("top", false, [step("no_such_tool")])).dynamicEffect
    ).toBe("open");
  });

  it("AGT-03 — before the first refresh nothing is known: a tool step is open (fail closed)", () => {
    expect(buildCustomToolDefinition(custom("ct", false, [step("v_read")])).dynamicEffect).toBe(
      "open"
    );
    // A transform-only tool needs no classification.
    expect(buildCustomToolDefinition(custom("ct", false, [transform])).dynamicEffect).toBe("read");
  });

  it("AGT-03 — the manifest's tools carry the derived effect, and the store is not rewritten", async () => {
    const stored = [
      custom("ct_read", false, [step("v_read")]),
      custom("ct_write", false, [step("v_write")]),
    ];
    await withStore(stored);
    const byName = Object.fromEntries(
      customToolsConnector.tools.map((t) => [t.name, t.dynamicEffect])
    );
    expect(byName).toEqual({ ct_read: "read", ct_write: "open" });
    expect(JSON.parse((await getKVStore().get("custom-tools:all"))!)).toEqual(stored);
  });
});
