/**
 * Daily budgets of a device (personal brain spec §7.4, §7.6).
 *
 * One counter per device, per UTC day and per kind, in the ROOT namespace
 * (`budget:<deviceId>:<YYYY-MM-DD>:<kind>`, 48 h TTL): changing the tenant
 * header never resets it, and rotating the token neither (the key uses the
 * stable `deviceId`).
 *
 * Lot A2 enforces two kinds for `assist` devices: `vaultWrites` (AGT-08, in
 * the scoped vault backend) and `egress` (AGT-14, per egress tool call).
 * Lot A3 (AGT-06b) extends this module to the other kinds and levels; the
 * helpers below are written for that: `consumeBudget` knows nothing about
 * levels, `assistBudgetLimit` holds the `assist` defaults.
 *
 * Fail closed (§7.5 rule 1): a KV error or an unreadable counter is a
 * refusal, never a free pass.
 */
import { getKVStore, type KVStore } from "./kv-store";
import type { DeviceBudgets } from "./devices";

export type BudgetKind = keyof Required<DeviceBudgets>;

/** Ceilings of an `assist` device without its own (spec §7.4). */
export const ASSIST_DEFAULT_BUDGETS: Readonly<Required<DeviceBudgets>> = {
  outbound: 30,
  proposals: 100,
  external: 100,
  egress: 200,
  vaultWrites: 500,
};

/** Key prefix of the counters (excluded from exports and backups). */
export const BUDGET_KEY_PREFIX = "budget:";

/** A counter lives 48 hours: the UTC day, plus margin for any clock skew. */
const BUDGET_TTL_SECONDS = 48 * 3600;

/** UTC day of a moment, `YYYY-MM-DD`. */
export function utcDay(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function budgetKey(deviceId: string, kind: BudgetKind, now: number = Date.now()): string {
  return `${BUDGET_KEY_PREFIX}${deviceId}:${utcDay(now)}:${kind}`;
}

/** The ceiling of one kind for an `assist` device: its own, else the default. */
export function assistBudgetLimit(budgets: DeviceBudgets | null | undefined, kind: BudgetKind) {
  return budgets?.[kind] ?? ASSIST_DEFAULT_BUDGETS[kind];
}

export type BudgetOutcome =
  | { ok: true; used: number; limit: number }
  | { ok: false; reason: "exhausted"; used: number; limit: number }
  | { ok: false; reason: "unavailable" };

export interface ConsumeBudgetInput {
  deviceId: string;
  kind: BudgetKind;
  limit: number;
  /** Clock, for tests. */
  now?: number | undefined;
  /** Store, for tests. Default: the ROOT namespace. */
  kv?: KVStore | undefined;
}

/**
 * Count one use against today's ceiling. The use is counted before the
 * action runs; a refused use is not counted (the counter is given back when
 * the store allows it, best effort). A ceiling of 0 refuses everything.
 */
export async function consumeBudget(input: ConsumeBudgetInput): Promise<BudgetOutcome> {
  const { deviceId, kind, limit } = input;
  if (limit <= 0) return { ok: false, reason: "exhausted", used: 0, limit };
  let kv: KVStore;
  let used: number;
  const key = budgetKey(deviceId, kind, input.now);
  try {
    kv = input.kv ?? getKVStore();
    if (typeof kv.incr === "function") {
      used = await kv.incr(key, { ttlSeconds: BUDGET_TTL_SECONDS });
    } else {
      const raw = await kv.get(key);
      const current = raw === null ? 0 : Number(raw);
      if (!Number.isSafeInteger(current) || current < 0)
        return { ok: false, reason: "unavailable" };
      used = current + 1;
      await kv.set(key, String(used), BUDGET_TTL_SECONDS);
    }
  } catch {
    // silent-swallow-ok: fail closed — the caller refuses the action.
    return { ok: false, reason: "unavailable" };
  }
  if (!Number.isSafeInteger(used) || used < 1) return { ok: false, reason: "unavailable" };
  if (used > limit) return { ok: false, reason: "exhausted", used: used - 1, limit };
  return { ok: true, used, limit };
}

const KIND_LABEL: Record<BudgetKind, string> = {
  outbound: "messages to other people",
  proposals: "proposals",
  external: "changes to connected apps",
  egress: "calls that load a URL or spend a paid quota",
  vaultWrites: "vault writes",
};

/** What a device is told when a budget refuses an action. */
export function budgetRefusalText(kind: BudgetKind, outcome: BudgetOutcome): string {
  if (outcome.ok) return "";
  if (outcome.reason === "unavailable") {
    return `The daily budget of ${KIND_LABEL[kind]} of this unattended assistant cannot be checked right now (storage unavailable), so the call was refused. Try again later.`;
  }
  return `This unattended assistant reached its daily budget of ${KIND_LABEL[kind]} (${outcome.limit} per UTC day). It resets at midnight UTC; the owner can raise it in Kebab House → Devices.`;
}
