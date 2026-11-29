/**
 * AI clients (2026-11) — the audit covers every key, not only `assist`
 * devices (src/core/call-audit.ts, src/core/audit.ts):
 *   - a legacy key without a device entry, the bootstrap key, an OAuth
 *     sign-in: one event per call, written after the response, with the
 *     client's name, the duration and an error flag;
 *   - retention: reads 14 days, writes / refusals 90 days (KV TTL);
 *   - caps: at most N events per key and M in all, the oldest pruned first.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { makeMemoryKV, type MemoryKV } from "../helpers/memory-kv";
import type { KVStore } from "@/core/kv-store";
import {
  AUDIT_LONG_RETENTION_SECONDS,
  AUDIT_MAX_PER_DEVICE,
  AUDIT_MAX_TOTAL,
  AUDIT_READ_RETENTION_SECONDS,
  listAuditEvents,
  overCapKeys,
  pruneAuditEvents,
  recordAuditAfterResponse,
  writeAuditEvent,
} from "@/core/audit";
import { auditIdOf } from "@/core/call-audit";
import type { CallerMeta } from "@/core/token-scope";

let mem: MemoryKV;
let kv: KVStore;

beforeEach(() => {
  mem = makeMemoryKV();
  kv = mem.kv as unknown as KVStore;
});

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

const meta = (over: Partial<CallerMeta>): CallerMeta => ({
  tokenId: "b007b007",
  label: null,
  profile: null,
  access: "full",
  writeAllowed: true,
  ...over,
});

describe("events of every key", () => {
  it("the audit id: the device id, else the token id, else `local`", () => {
    expect(auditIdOf(meta({ deviceId: "dev_abc" }))).toBe("dev_abc");
    expect(auditIdOf(meta({}))).toBe("b007b007");
    expect(auditIdOf(null)).toBe("local");
  });

  it("an event after the response carries the client, the duration and the error flag", async () => {
    recordAuditAfterResponse(
      async () => ({
        deviceId: "b007b007",
        kind: "tool_call",
        tool: "gmail_send",
        effect: "outbound",
        outcome: "failed",
        client: "Claude Desktop",
        durationMs: 123.4,
        error: true,
      }),
      kv
    );
    await settle();
    const [ev] = await listAuditEvents({ deviceId: "b007b007", kv });
    expect(ev).toMatchObject({
      client: "Claude Desktop",
      durationMs: 123,
      error: true,
      outcome: "failed",
    });
  });

  it("retention: a read that ran is kept 14 days, a refusal or a write 90 days", async () => {
    const read = await writeAuditEvent(
      {
        deviceId: "a1",
        kind: "tool_call",
        tool: "my_context",
        effect: "read",
        outcome: "executed",
      },
      kv
    );
    const refused = await writeAuditEvent(
      {
        deviceId: "a1",
        kind: "tool_call",
        tool: "my_context",
        effect: "read",
        outcome: "refused",
        error: true,
      },
      kv
    );
    const write = await writeAuditEvent(
      {
        deviceId: "a1",
        kind: "tool_call",
        tool: "vault_write",
        effect: "memory",
        outcome: "executed",
      },
      kv
    );
    expect(mem.ttls.get(`audit:a1:${read.id}`)).toBe(AUDIT_READ_RETENTION_SECONDS);
    expect(mem.ttls.get(`audit:a1:${refused.id}`)).toBe(AUDIT_LONG_RETENTION_SECONDS);
    expect(mem.ttls.get(`audit:a1:${write.id}`)).toBe(AUDIT_LONG_RETENTION_SECONDS);
  });

  it("a client name is one bounded line, never content", async () => {
    const ev = await writeAuditEvent(
      { deviceId: "a1", kind: "tool_call", outcome: "executed", client: `x\n${"y".repeat(100)}` },
      kv
    );
    expect(ev.client).toBe(`x ${"y".repeat(38)}`);
  });
});

describe("caps", () => {
  const key = (dev: string, ms: number, n = 0) =>
    `audit:${dev}:${String(ms).padStart(13, "0")}-${n.toString(16).padStart(8, "0")}`;

  it("defaults keep a busy instance bounded", () => {
    expect(AUDIT_MAX_PER_DEVICE).toBeGreaterThan(0);
    expect(AUDIT_MAX_TOTAL).toBeGreaterThanOrEqual(AUDIT_MAX_PER_DEVICE);
  });

  it("over the per-key cap, then over the total, the oldest go first", () => {
    const keys = [
      ...Array.from({ length: 6 }, (_, i) => key("busy", 1000 + i)),
      ...Array.from({ length: 3 }, (_, i) => key("calm", 2000 + i)),
    ];
    // 4 per key: the 2 oldest of "busy" go; then 6 in all: the oldest of what is left.
    const drop = overCapKeys(keys, 4, 6);
    expect(drop).toEqual([key("busy", 1000), key("busy", 1001), key("busy", 1002)]);
  });

  it("pruneAuditEvents deletes them, and a full listing never returns them", async () => {
    for (let i = 0; i < 5; i++) {
      await kv.set(
        key("busy", Date.now() - 1000 + i, i),
        JSON.stringify({
          id: `${String(Date.now() - 1000 + i).padStart(13, "0")}-${i.toString(16).padStart(8, "0")}`,
          deviceId: "busy",
          at: new Date(Date.now() - 1000 + i).toISOString(),
          kind: "tool_call",
          outcome: "executed",
        })
      );
    }
    expect(await pruneAuditEvents({ kv, perDevice: 3 })).toBe(2);
    expect([...mem.map.keys()].filter((k) => k.startsWith("audit:busy:"))).toHaveLength(3);
    const listed = await listAuditEvents({ kv });
    expect(listed).toHaveLength(3);
  });
});
