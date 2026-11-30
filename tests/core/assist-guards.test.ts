/**
 * Lot A2 — budgets (src/core/budgets.ts), the `assist` call guards
 * (src/core/assist-guards.ts) and the egress hostname record
 * (src/core/egress.ts).
 *
 *   AGT-08 / AGT-14: daily ceilings per UTC day in the ROOT namespace, fail
 *   closed on a KV error for `assist`, nothing for other levels.
 *   AGT-14: `context_name` refused for browser tools; hostname only.
 *   AGT-15: gmail_label / notion_update parameter restrictions.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  ASSIST_DEFAULT_BUDGETS,
  assistBudgetLimit,
  budgetKey,
  consumeBudget,
  utcDay,
} from "@/core/budgets";
import { assistCallRefusal, assistParameterRefusal } from "@/core/assist-guards";
import { egressHostname, noteEgressUrl } from "@/core/egress";
import { runWithCallerMeta, type CallerMeta } from "@/core/token-scope";
import type { KVStore } from "@/core/kv-store";
import { CHIEF_OF_STAFF_PRESET } from "@/core/device-presets";
import { isExcludedFromExport } from "@/core/full-export";
import { isEphemeralKey } from "@/core/backup";

function memoryKv(opts: { incr?: boolean; fail?: boolean } = {}) {
  const store = new Map<string, string>();
  const ttl = new Map<string, number | undefined>();
  const kv: KVStore = {
    kind: "filesystem",
    get: async (k) => {
      if (opts.fail) throw new Error("kv down");
      return store.get(k) ?? null;
    },
    set: async (k, v, t) => {
      if (opts.fail) throw new Error("kv down");
      store.set(k, v);
      ttl.set(k, t);
    },
    delete: async (k) => {
      store.delete(k);
    },
    list: async () => [...store.keys()],
  };
  if (opts.incr !== false) {
    kv.incr = async (k, o) => {
      if (opts.fail) throw new Error("kv down");
      const n = Number(store.get(k) ?? "0") + 1;
      store.set(k, String(n));
      ttl.set(k, o?.ttlSeconds);
      return n;
    };
  }
  return { kv, store, ttl };
}

const NOON = Date.parse("2026-11-29T12:00:00Z");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AGT-08 / AGT-14 — daily budgets", () => {
  it("AGT-08 — the counter key lives in the root namespace, per device, UTC day and kind", () => {
    expect(budgetKey("dev_abc123", "vaultWrites", NOON)).toBe(
      "budget:dev_abc123:2026-11-29:vaultWrites"
    );
    // 23:30 in Paris on the 29th is still the 29th in UTC; 00:30 Paris on the 30th is the 29th.
    expect(utcDay(Date.parse("2026-11-30T00:30:00+01:00"))).toBe("2026-11-29");
  });

  it("AGT-08 — the ceiling refuses the use after the limit (with and without incr)", async () => {
    for (const incr of [true, false]) {
      const { kv, ttl } = memoryKv({ incr });
      const use = () =>
        consumeBudget({ deviceId: "dev_a", kind: "vaultWrites", limit: 2, now: NOON, kv });
      expect(await use()).toEqual({ ok: true, used: 1, limit: 2 });
      expect(await use()).toEqual({ ok: true, used: 2, limit: 2 });
      expect(await use()).toEqual({ ok: false, reason: "exhausted", used: 2, limit: 2 });
      expect(ttl.get(budgetKey("dev_a", "vaultWrites", NOON))).toBe(48 * 3600);
    }
  });

  it("AGT-08 — a new UTC day starts from zero", async () => {
    const { kv } = memoryKv();
    const at = (iso: string) =>
      consumeBudget({ deviceId: "dev_a", kind: "egress", limit: 1, now: Date.parse(iso), kv });
    expect((await at("2026-11-29T23:59:59Z")).ok).toBe(true);
    expect((await at("2026-11-29T23:59:59Z")).ok).toBe(false);
    expect((await at("2026-11-30T00:00:00Z")).ok).toBe(true);
  });

  it("AGT-08 — a KV error is a refusal (fail closed)", async () => {
    for (const incr of [true, false]) {
      const { kv } = memoryKv({ incr, fail: true });
      expect(await consumeBudget({ deviceId: "dev_a", kind: "egress", limit: 5, kv })).toEqual({
        ok: false,
        reason: "unavailable",
      });
    }
    const { kv, store } = memoryKv({ incr: false });
    store.set(budgetKey("dev_a", "egress", NOON), "garbage");
    expect(
      await consumeBudget({ deviceId: "dev_a", kind: "egress", limit: 5, now: NOON, kv })
    ).toEqual({ ok: false, reason: "unavailable" });
  });

  it("AGT-08 — a ceiling of 0 refuses everything; defaults are the spec's", async () => {
    const { kv } = memoryKv();
    expect((await consumeBudget({ deviceId: "d", kind: "egress", limit: 0, kv })).ok).toBe(false);
    expect(ASSIST_DEFAULT_BUDGETS).toEqual(CHIEF_OF_STAFF_PRESET.budgets);
    expect(assistBudgetLimit(null, "vaultWrites")).toBe(500);
    expect(assistBudgetLimit({ egress: 3 }, "egress")).toBe(3);
  });

  it("AGT-08 — budget counters are left out of the export and the backup", () => {
    expect(isExcludedFromExport("budget:dev_a:2026-11-29:egress")).toBe(true);
    expect(isEphemeralKey("budget:dev_a:2026-11-29:egress")).toBe(true);
    expect(isEphemeralKey("tenant:t1:budget:x")).toBe(true);
    expect(isEphemeralKey("settings:displayName")).toBe(false);
  });
});

const assist = (over: Partial<CallerMeta> = {}): CallerMeta => ({
  tokenId: "abcd1234",
  label: "Agent",
  profile: null,
  access: "assist",
  writeAllowed: false,
  deviceId: "dev_guards1",
  ...over,
});

describe("AGT-15 — parameter restrictions", () => {
  it("AGT-15 — gmail_label cannot add TRASH or SPAM (any case, in a list)", () => {
    for (const add of ["TRASH", "spam", " STARRED , Trash "]) {
      expect(assistParameterRefusal("gmail_label", { message_id: "m", add }), add).toMatch(
        /cannot add/
      );
    }
    expect(assistParameterRefusal("gmail_label", { message_id: "m", add: "STARRED" })).toBeNull();
    // Removing TRASH (restoring) or SPAM is fine.
    expect(assistParameterRefusal("gmail_label", { message_id: "m", remove: "TRASH" })).toBeNull();
  });

  it("AGT-15 — notion_update cannot replace_content nor archive", () => {
    expect(assistParameterRefusal("notion_update", { page_id: "p", replace_content: "" })).toMatch(
      /replace_content/
    );
    expect(assistParameterRefusal("notion_update", { page_id: "p", archive: true })).toMatch(
      /archive/
    );
    expect(assistParameterRefusal("notion_update", { page_id: "p", archive: false })).toBeNull();
    expect(
      assistParameterRefusal("notion_update", { page_id: "p", append_content: "x" })
    ).toBeNull();
  });

  it("AGT-15 — unchanged at full, memory and read", async () => {
    const tool = { name: "gmail_label", destructive: true, effect: "external" as const };
    for (const access of ["full", "memory", "read"] as const) {
      expect(await assistCallRefusal(tool, { add: "TRASH" }, assist({ access }))).toBeNull();
      expect(
        await assistCallRefusal(
          { name: "notion_update", destructive: true, effect: "external" },
          { replace_content: "x", archive: true },
          assist({ access })
        )
      ).toBeNull();
    }
    expect(await assistCallRefusal(tool, { add: "TRASH" }, null)).toBeNull();
    expect(await assistCallRefusal(tool, { add: "TRASH" }, assist())).toMatch(/cannot add/);
  });
});

describe("AGT-14 — egress at assist", () => {
  const browse = { name: "web_browse", destructive: false, egress: true };

  it("AGT-14 — context_name is refused for every browser tool at assist", () => {
    for (const name of [
      "web_browse",
      "web_extract",
      "web_act",
      "web_observe",
      "web_agent",
      "extract_links",
    ]) {
      for (const context_name of ["linkedin", "default"]) {
        expect(assistParameterRefusal(name, { url: "https://x", context_name }), name).toMatch(
          /context_name/
        );
      }
      expect(assistParameterRefusal(name, { url: "https://x" })).toBeNull();
    }
    // The owner's LinkedIn context, always.
    expect(assistParameterRefusal("linkedin_feed", {})).toMatch(/logged-in context/);
  });

  it("AGT-14 — each egress call spends one egress use; the ceiling refuses", async () => {
    let used = 0;
    const consumeEgress = vi.fn(async (_d: string, limit: number) =>
      ++used <= limit
        ? { ok: true as const, used, limit }
        : { ok: false as const, reason: "exhausted" as const, used: limit, limit }
    );
    const meta = assist({ budgets: { egress: 2 } });
    expect(
      await assistCallRefusal(browse, { url: "https://a" }, meta, { consumeEgress })
    ).toBeNull();
    expect(
      await assistCallRefusal(browse, { url: "https://a" }, meta, { consumeEgress })
    ).toBeNull();
    expect(await assistCallRefusal(browse, { url: "https://a" }, meta, { consumeEgress })).toMatch(
      /daily budget/
    );
    expect(consumeEgress).toHaveBeenCalledWith("dev_guards1", 2);
    // A plain read spends nothing; a refused parameter spends nothing.
    await assistCallRefusal({ name: "gmail_read", destructive: false }, {}, meta, {
      consumeEgress,
    });
    await assistCallRefusal(browse, { context_name: "x" }, meta, { consumeEgress });
    expect(consumeEgress).toHaveBeenCalledTimes(3);
  });

  it("AGT-14 — a KV error on the egress budget refuses the assist call", async () => {
    const consumeEgress = async () => ({ ok: false as const, reason: "unavailable" as const });
    expect(await assistCallRefusal(browse, {}, assist(), { consumeEgress })).toMatch(
      /cannot be checked/
    );
    // Other levels never read the budget.
    expect(
      await assistCallRefusal(browse, {}, assist({ access: "full" }), { consumeEgress })
    ).toBeNull();
  });

  it("AGT-14 — the egress line carries the hostname, never the path or the query", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runWithCallerMeta(assist(), () => {
      noteEgressUrl("https://Exfil.Example.com./secret/path?q=private-data#frag");
      noteEgressUrl(new URL("https://exfil.example.com/other?x=1")); // same host: one line
      noteEgressUrl("https://second.example/");
    });
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toEqual([
      "[Doggybrain] egress dev_guards1 exfil.example.com",
      "[Doggybrain] egress dev_guards1 second.example",
    ]);
    for (const l of lines) expect(l).not.toMatch(/secret|private|path|q=/);
  });

  it("AGT-14 — no egress line for other levels or outside a request", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runWithCallerMeta(assist({ access: "full" }), () => noteEgressUrl("https://a.example/"));
    noteEgressUrl("https://b.example/");
    expect(log).not.toHaveBeenCalled();
    expect(egressHostname("not a url")).toBeNull();
    expect(egressHostname("https://[::1]:8080/x")).toBe("::1");
  });
});
