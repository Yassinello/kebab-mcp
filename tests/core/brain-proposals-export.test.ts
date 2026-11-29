/**
 * PRP-01 (spec §7.6) — the proposal queue and the daily budget counters are
 * left out of the kebab-house.json export and of the KV backup, and a
 * backup import never writes nor deletes them.
 */
import { describe, it, expect } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";
import { isExcludedFromExport } from "@/core/full-export";
import { exportBackup, importBackup } from "@/core/backup";

const QUEUE = {
  "proposals:prp_0123456789abcdef": "{}",
  "proposals:prp_0123456789abcdef:decision": "{}",
  "budget:dev-cos:2026-11-29:proposals": "3",
};

describe("PRP-01 — proposal keys stay out of exports and backups", () => {
  it("PRP-01 — excluded from the kebab-house.json export", () => {
    for (const key of Object.keys(QUEUE)) expect(isExcludedFromExport(key), key).toBe(true);
    expect(isExcludedFromExport("tenant:acme:proposals:prp_0123456789abcdef")).toBe(true);
    expect(isExcludedFromExport("context:profile:work")).toBe(false);
  });

  it("PRP-01 — excluded from the backup, never written nor deleted by an import", async () => {
    const mem = makeMemoryKV();
    for (const [k, v] of Object.entries(QUEUE)) mem.map.set(k, v);
    mem.map.set("context:profile:work", "{}");
    const backup = await exportBackup({ kv: mem.kv as never });
    expect(Object.keys(backup.entries)).toEqual(["context:profile:work"]);

    const target = makeMemoryKV();
    target.map.set("budget:dev-cos:2026-11-29:proposals", "7");
    const r = await importBackup(
      { ...backup, entries: { ...backup.entries, ...QUEUE } },
      { kv: target.kv as never, mode: "replace", includeSecrets: true }
    );
    expect(r.ok).toBe(true);
    expect(target.map.has("proposals:prp_0123456789abcdef")).toBe(false);
    // Not reset, not deleted by the "replace" import.
    expect(target.map.get("budget:dev-cos:2026-11-29:proposals")).toBe("7");
    expect(target.map.has("context:profile:work")).toBe(true);
  });
});
