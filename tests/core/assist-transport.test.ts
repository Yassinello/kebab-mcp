/**
 * AGT-07 / AGT-06b — how the transport runs a tool for an `assist` device
 * (src/core/assist-transport.ts), and the unified budgets
 * (src/core/budgets.ts), on a real filesystem KV.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAssistToolCall } from "@/core/assist-transport";
import { flushAuditWrites, listAuditEvents } from "@/core/audit";
import {
  ASSIST_DEFAULT_BUDGETS,
  budgetKey,
  budgetLimitFor,
  consumeBudget,
  readBudgetUsage,
} from "@/core/budgets";
import { assistCallRefusal } from "@/core/assist-guards";
import { flushKVWrites, getKVStore, resetKVStoreCache } from "@/core/kv-store";
import { runWithTenant } from "@/core/request-context";
import { checkRateLimit } from "@/core/rate-limit";
import { enforceAssistRateLimit } from "@/core/pipeline/rate-limit-step";
import type { CallerMeta } from "@/core/token-scope";
import type { ToolGateContext } from "@/core/tool-access";
import type { ToolResult } from "@/core/types";

let tmp: string;
const prevKv = process.env["MYMCP_KV_PATH"];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-assist-tx-"));
  process.env["MYMCP_KV_PATH"] = path.join(tmp, "kv.json");
  resetKVStoreCache();
});

afterEach(async () => {
  await flushAuditWrites();
  await flushKVWrites();
  vi.restoreAllMocks();
  if (prevKv === undefined) delete process.env["MYMCP_KV_PATH"];
  else process.env["MYMCP_KV_PATH"] = prevKv;
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true });
});

const meta = (over: Partial<CallerMeta> = {}): CallerMeta => ({
  tokenId: "0a1b2c3d",
  label: "Cos",
  profile: null,
  access: "assist",
  writeAllowed: false,
  tools: null,
  deviceId: "dev_cos001",
  ...over,
});

const gate = (over: Partial<ToolGateContext> = {}): ToolGateContext => ({
  access: "assist",
  tools: null,
  approvalMode: "link",
  transportApproval: true,
  ...over,
});

const ok = (text = "done"): ToolResult => ({ content: [{ type: "text", text }] });

describe("AGT-07 — the audit of an assist tool call", () => {
  it("AGT-07 — a non-read tool: the event is written BEFORE it runs, then completed", async () => {
    const order: string[] = [];
    const tool = {
      name: "pb_send",
      destructive: true,
      effect: "outbound" as const,
      approval: "own" as const,
    };
    const r = await runAssistToolCall({
      tool,
      connectorId: "google",
      connectorLabel: "Google",
      params: { to: "bob@example.com", body: "SECRET MESSAGE" },
      meta: meta(),
      gate: gate(),
      writeAudit: async (e) => {
        order.push(`audit:${e.outcome}`);
        const { writeAuditEvent } = await import("@/core/audit");
        return writeAuditEvent(e);
      },
      execute: async () => {
        order.push("run");
        return ok();
      },
    });
    expect(r.executed).toBe(true);
    expect(order).toEqual(["audit:started", "run"]);
    const [ev] = await listAuditEvents({ deviceId: "dev_cos001" });
    expect(ev).toMatchObject({
      kind: "tool_call",
      tool: "pb_send",
      effect: "outbound",
      outcome: "executed",
    });
    // Never the arguments.
    expect(JSON.stringify(ev)).not.toMatch(/SECRET|bob@example/);
  });

  it("U5 — a call that only created a brain proposal is recorded as proposed, with its id", async () => {
    const r = await runAssistToolCall({
      tool: { name: "memory_remember", destructive: true, effect: "memory" as const },
      connectorId: "memory",
      connectorLabel: "Memory",
      params: { subject: "Maria", fact: "SECRET FACT" },
      meta: meta(),
      gate: gate(),
      execute: async () => ({
        content: [{ type: "text", text: "Proposed a new fact" }],
        structuredContent: { written: false, proposal_id: "prp_0123456789abcdef" },
      }),
    });
    expect(r.executed).toBe(true);
    const [ev] = await listAuditEvents({ deviceId: "dev_cos001" });
    expect(ev).toMatchObject({
      kind: "tool_call",
      tool: "memory_remember",
      outcome: "proposed",
      target: "prp_0123456789abcdef",
    });
    expect(JSON.stringify(ev)).not.toMatch(/SECRET/);
  });

  it("AGT-07 — a failed audit write means the tool is not executed", async () => {
    const execute = vi.fn(async () => ok());
    const r = await runAssistToolCall({
      tool: { name: "pb_draft", destructive: true, effect: "external" },
      connectorId: "google",
      connectorLabel: "Google",
      params: {},
      meta: meta({ tools: new Set(["pb_draft"]) }),
      gate: gate({ tools: new Set(["pb_draft"]) }),
      writeAudit: async () => {
        throw new Error("kv down");
      },
      execute,
    });
    expect(r.executed).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]!.text).toMatch(/audit trail .* cannot be written/);
  });

  it("AGT-07 — a plain read runs first and is recorded after (14-day class); a refusal is recorded", async () => {
    await runAssistToolCall({
      tool: { name: "pb_read", destructive: false },
      connectorId: "google",
      connectorLabel: "Google",
      params: { query: "private search words" },
      meta: meta(),
      gate: gate(),
      writeAudit: async () => {
        throw new Error("never awaited for a read");
      },
      execute: async () => ok(),
    });
    const refused = await runAssistToolCall({
      tool: { name: "pb_delete", destructive: true, effect: "open" },
      connectorId: "google",
      connectorLabel: "Google",
      params: {},
      meta: meta(),
      gate: gate(),
      execute: async () => ok(),
    });
    expect(refused.executed).toBe(false);
    const events = await listAuditEvents({ deviceId: "dev_cos001" });
    expect(events.map((e) => [e.tool, e.effect, e.outcome]).sort()).toEqual([
      ["pb_delete", "open", "refused"],
      ["pb_read", "read", "executed"],
    ]);
    expect(JSON.stringify(events)).not.toMatch(/private search words/);
  });
});

describe("AGT-06b — unified budgets", () => {
  it("AGT-06b — ceilings: the device's own, else the assist defaults; none at other levels", () => {
    expect(ASSIST_DEFAULT_BUDGETS).toEqual({
      outbound: 30,
      proposals: 100,
      external: 100,
      egress: 200,
      vaultWrites: 500,
    });
    expect(budgetLimitFor("assist", null, "outbound")).toBe(30);
    expect(budgetLimitFor("assist", { outbound: 3 }, "outbound")).toBe(3);
    expect(budgetLimitFor("assist", { outbound: 3 }, "external")).toBe(100);
    for (const level of ["read", "memory", "full"]) {
      expect(budgetLimitFor(level, { outbound: 3 }, "outbound")).toBeNull();
    }
  });

  it("AGT-06b — the external ceiling refuses with an explicit text; the next UTC day starts again", async () => {
    const m = meta({ budgets: { external: 2 } });
    const tool = { name: "pb_draft", destructive: true, effect: "external" as const };
    expect(await assistCallRefusal(tool, {}, m)).toBeNull();
    expect(await assistCallRefusal(tool, {}, m)).toBeNull();
    const refusal = await assistCallRefusal(tool, {}, m);
    expect(refusal).toMatch(/daily budget of changes to connected apps \(2 per UTC day\)/);
    expect(await getKVStore().get(budgetKey("dev_cos001", "external"))).toBe("3");
    // Another day, another counter.
    // The calls above count on the real clock: the next UTC day from now.
    const tomorrow = Date.now() + 86_400_000;
    expect(
      await consumeBudget({ deviceId: "dev_cos001", kind: "external", limit: 2, now: tomorrow })
    ).toMatchObject({ ok: true, used: 1 });
    // Other levels never count.
    expect(await assistCallRefusal(tool, {}, meta({ access: "full" }))).toBeNull();
  });

  it("AGT-06b — a KV error refuses at assist only", async () => {
    vi.spyOn(getKVStore(), "incr").mockRejectedValue(new Error("kv down"));
    const tool = { name: "pb_draft", destructive: true, effect: "external" as const };
    expect(await assistCallRefusal(tool, {}, meta())).toMatch(/cannot be checked right now/);
    for (const access of ["read", "memory", "full"] as const) {
      expect(await assistCallRefusal(tool, {}, meta({ access }))).toBeNull();
    }
  });

  it("AGT-06b — the tenant header is irrelevant: the counter lives in the root namespace", async () => {
    const tool = { name: "pb_draft", destructive: true, effect: "external" as const };
    await runWithTenant("acme", () => assistCallRefusal(tool, {}, meta()));
    await runWithTenant("other", () => assistCallRefusal(tool, {}, meta()));
    expect(await getKVStore().get(budgetKey("dev_cos001", "external"))).toBe("2");
    expect((await getKVStore().list("tenant:")).filter((k) => k.includes("budget:"))).toEqual([]);
  });

  it("AGT-06b — rotation does not reset: the counter is keyed by the stable deviceId", async () => {
    const tool = { name: "pb_draft", destructive: true, effect: "external" as const };
    await assistCallRefusal(tool, {}, meta({ tokenId: "11111111" }));
    // Same device after rotation: new token id, same deviceId.
    await assistCallRefusal(tool, {}, meta({ tokenId: "22222222" }));
    expect((await readBudgetUsage("dev_cos001")).external).toBe(2);
  });

  it("AGT-06b — today's usage of every kind (Devices tab)", async () => {
    await consumeBudget({ deviceId: "dev_u", kind: "egress", limit: 10 });
    await consumeBudget({ deviceId: "dev_u", kind: "egress", limit: 10 });
    await consumeBudget({ deviceId: "dev_u", kind: "vaultWrites", limit: 10 });
    expect(await readBudgetUsage("dev_u")).toEqual({
      outbound: 0,
      proposals: 0,
      external: 0,
      egress: 2,
      vaultWrites: 1,
    });
  });
});

describe("AGT-06b — the per-request limit of an assist device", () => {
  it("AGT-06b — applies even when the instance rate limit is off; nothing more when it is on", async () => {
    vi.stubEnv("MYMCP_RATE_LIMIT_ENABLED", "false");
    vi.stubEnv("KEBAB_RATE_LIMIT_RPM", "2");
    expect(await enforceAssistRateLimit("aaaa0001")).toBeNull();
    expect(await enforceAssistRateLimit("aaaa0001")).toBeNull();
    const limited = await enforceAssistRateLimit("aaaa0001");
    expect(limited?.status).toBe(429);
    expect(limited?.headers.get("Retry-After")).toMatch(/^\d+$/);
    // When the instance limiter is on, the pipeline step already counted it.
    vi.stubEnv("MYMCP_RATE_LIMIT_ENABLED", "true");
    expect(await enforceAssistRateLimit("aaaa0001")).toBeNull();
  });

  it("AGT-06b — fails closed on a store error (the instance limiter still fails open)", async () => {
    vi.stubEnv("MYMCP_RATE_LIMIT_ENABLED", "false");
    vi.spyOn(getKVStore(), "incr").mockRejectedValue(new Error("kv down"));
    expect((await enforceAssistRateLimit("aaaa0002"))?.status).toBe(429);
    expect((await checkRateLimit("aaaa0002", { scope: "mcp" })).allowed).toBe(true);
  });
});
