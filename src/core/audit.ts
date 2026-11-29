/**
 * AGT-07 (personal brain spec §7.5 rule 4, §7.6) — the audit of a device.
 *
 * One KV key per event, in the ROOT namespace (a tenant header can neither
 * hide nor reset it), on the model of src/connectors/unipile/lib/audit.ts:
 *
 *   audit:<deviceId>:<13-digit ms timestamp>-<8 hex>
 *
 * The device id is the stable `deviceId` of the entry (it survives token
 * rotation, src/core/devices.ts `rotateDeviceToken`), so the trail of a
 * device is continuous across rotations.
 *
 * What an event holds: the tool, its effect, the outcome and a target
 * WITHOUT CONTENT — a vault path, a hostname, a preview or proposal id.
 * Never the arguments, never a message text.
 *
 * Retention: writes, approvals and refusals 90 days; plain reads 14 days.
 * The KV TTL does it on Upstash; reads re-check the age (the filesystem
 * backend ignores TTLs).
 *
 * Writers:
 *   - `writeAuditEvent` — awaited, throws on failure. Used BEFORE a non-read
 *     tool of an `assist` device runs: no trace, no execution (§7.5 rule 1).
 *   - `recordAuditEvent` — best effort, for events whose source cannot wait
 *     (egress hooks, proposal events). The pending writes of a tool call are
 *     awaited by `flushAuditWrites()` at the end of the call.
 */
import { randomBytes } from "node:crypto";
import { getKVStore, kvScanAll, type KVStore } from "./kv-store";
import { toMsg } from "./error-utils";

// console, not getLogger: this module is loaded by the transport, whose tests
// mock @/core/logging.

export const AUDIT_KEY_PREFIX = "audit:";
export const AUDIT_LONG_RETENTION_SECONDS = 90 * 24 * 3600;
export const AUDIT_READ_RETENTION_SECONDS = 14 * 24 * 3600;

/** What happened. */
export type AuditKind = "tool_call" | "approval" | "proposal" | "egress";

/** An effect, or `read` for a tool without one. */
export type AuditEffect = "read" | "memory" | "outbound" | "external" | "open";

export interface AuditEvent {
  /** Key suffix `<ts>-<rand>`. */
  id: string;
  deviceId: string;
  /** ISO date. */
  at: string;
  kind: AuditKind;
  tool?: string;
  effect?: AuditEffect;
  /**
   * tool_call: `started` (written before a non-read tool runs), `executed`,
   * `proposed` (it ran and only created a brain proposal: nothing written,
   * since U5 — older events say `executed`), `failed`, `refused`,
   * `approval_requested`. approval: `created`,
   * `approved`, `rejected`, `consumed`, `expired`, `refused`. proposal:
   * `created`, `decided`, `refused`, `conflict`. egress: `reached`.
   */
  outcome: string;
  /** Content-free target: vault path, hostname, preview / proposal id. */
  target?: string;
  /** Refusal code, decision status… — never content. */
  reason?: string;
}

export type NewAuditEvent = Omit<AuditEvent, "id" | "at"> & { at?: string };

const DEVICE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TARGET_MAX = 200;

/** Whether an event is kept 14 days (a plain read that ran) instead of 90. */
export function isShortRetention(e: Pick<AuditEvent, "kind" | "effect" | "outcome">): boolean {
  return (
    e.kind === "tool_call" &&
    e.effect === "read" &&
    (e.outcome === "executed" || e.outcome === "failed")
  );
}

export function auditRetentionSeconds(e: Pick<AuditEvent, "kind" | "effect" | "outcome">): number {
  return isShortRetention(e) ? AUDIT_READ_RETENTION_SECONDS : AUDIT_LONG_RETENTION_SECONDS;
}

function cleanDeviceId(id: string): string {
  return DEVICE_RE.test(id) ? id : id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "unknown";
}

export function auditKey(deviceId: string, eventId: string): string {
  return `${AUDIT_KEY_PREFIX}${cleanDeviceId(deviceId)}:${eventId}`;
}

function newEventId(now: number): string {
  return `${String(now).padStart(13, "0")}-${randomBytes(4).toString("hex")}`;
}

function clip(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  // One line, bounded: a target is an identifier, never a body of text.
  const one = v.replace(/[\r\n\t]+/g, " ").trim();
  return one ? one.slice(0, TARGET_MAX) : undefined;
}

function build(e: NewAuditEvent, now: number): AuditEvent {
  const at = e.at ?? new Date(now).toISOString();
  const out: AuditEvent = {
    id: newEventId(Date.parse(at) || now),
    deviceId: cleanDeviceId(e.deviceId),
    at,
    kind: e.kind,
    outcome: e.outcome,
  };
  if (e.tool !== undefined) out.tool = e.tool.slice(0, 100);
  if (e.effect !== undefined) out.effect = e.effect;
  const target = clip(e.target);
  if (target !== undefined) out.target = target;
  const reason = clip(e.reason);
  if (reason !== undefined) out.reason = reason;
  return out;
}

function store(kv?: KVStore): KVStore {
  return kv ?? getKVStore();
}

/** Write one event and wait for it. Throws when the store fails. */
export async function writeAuditEvent(e: NewAuditEvent, kv?: KVStore): Promise<AuditEvent> {
  const event = build(e, Date.now());
  await store(kv).set(
    auditKey(event.deviceId, event.id),
    JSON.stringify(event),
    auditRetentionSeconds(event)
  );
  return event;
}

/** Replace an event already written (same key), e.g. `started` → `executed`. */
export async function updateAuditEvent(
  event: AuditEvent,
  patch: Partial<Pick<AuditEvent, "outcome" | "reason" | "target">>,
  kv?: KVStore
): Promise<void> {
  const next: AuditEvent = { ...event };
  if (patch.outcome !== undefined) next.outcome = patch.outcome;
  const reason = clip(patch.reason);
  if (reason !== undefined) next.reason = reason;
  const target = clip(patch.target);
  if (target !== undefined) next.target = target;
  await store(kv).set(
    auditKey(next.deviceId, next.id),
    JSON.stringify(next),
    auditRetentionSeconds(next)
  );
}

const pending = new Set<Promise<void>>();

/** Best-effort write (never throws). Awaited by `flushAuditWrites`. */
export function recordAuditEvent(e: NewAuditEvent, kv?: KVStore): void {
  const p: Promise<void> = writeAuditEvent(e, kv)
    .then(() => undefined)
    .catch((err: unknown) => {
      console.warn(`[Kebab MCP] audit write failed (${e.kind} ${e.outcome}): ${toMsg(err)}`);
    })
    .finally(() => {
      pending.delete(p);
    });
  pending.add(p);
}

/** Wait for the best-effort writes started so far. */
export async function flushAuditWrites(): Promise<void> {
  if (pending.size === 0) return;
  await Promise.allSettled([...pending]);
}

function parseEvent(raw: string | null): AuditEvent | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<AuditEvent>;
    if (typeof v.id !== "string" || typeof v.deviceId !== "string") return null;
    if (typeof v.at !== "string" || typeof v.kind !== "string" || typeof v.outcome !== "string") {
      return null;
    }
    return v as AuditEvent;
  } catch {
    return null;
  }
}

function eventIdOf(key: string): string {
  return key.slice(key.lastIndexOf(":") + 1);
}

export interface ListAuditOptions {
  /** One device only; all devices when absent. */
  deviceId?: string | undefined;
  /** At most this many events, newest first (default 200, max 1000). */
  limit?: number | undefined;
  now?: number | undefined;
  kv?: KVStore | undefined;
}

/**
 * Events, newest first. Applies the retention (an event past it is not
 * returned, and deleted best effort).
 */
export async function listAuditEvents(opts: ListAuditOptions = {}): Promise<AuditEvent[]> {
  const kv = store(opts.kv);
  const now = opts.now ?? Date.now();
  const limit = Math.max(1, Math.min(1000, opts.limit ?? 200));
  const pattern =
    opts.deviceId !== undefined
      ? `${AUDIT_KEY_PREFIX}${cleanDeviceId(opts.deviceId)}:*`
      : `${AUDIT_KEY_PREFIX}*`;
  const keys = (await kvScanAll(kv, pattern))
    .filter((k) => /^\d{13}-[0-9a-f]{8}$/.test(eventIdOf(k)))
    .sort((a, b) => eventIdOf(b).localeCompare(eventIdOf(a)));
  const out: AuditEvent[] = [];
  const stale: string[] = [];
  // Read in pages so a long trail does not cost one round trip per key.
  for (let i = 0; i < keys.length && out.length < limit; i += 100) {
    const page = keys.slice(i, i + 100);
    const raws = kv.mget ? await kv.mget(page) : await Promise.all(page.map((k) => kv.get(k)));
    page.forEach((key, j) => {
      const e = parseEvent(raws[j] ?? null);
      if (!e) return;
      const age = (now - Date.parse(e.at)) / 1000;
      if (age > auditRetentionSeconds(e)) {
        stale.push(key);
        return;
      }
      if (out.length < limit) out.push(e);
    });
  }
  for (const key of stale) {
    try {
      await kv.delete(key);
    } catch {
      // best effort: retried on the next listing
    }
  }
  return out;
}

/**
 * U9 (UX audit 2026-11): the date of the latest audit event of a device,
 * whatever its kind (a call, an approval, a proposal, a web host), or
 * `null` when it has none.
 */
export async function lastAuditEventAt(deviceId: string, kv?: KVStore): Promise<string | null> {
  const events = await listAuditEvents({ deviceId, limit: 1, kv });
  return events[0]?.at ?? null;
}

/** The latest tool call of a device (any outcome), or `null`. */
export async function lastToolCallAt(deviceId: string, kv?: KVStore): Promise<string | null> {
  const events = await listAuditEvents({ deviceId, limit: 50, kv });
  return events.find((e) => e.kind === "tool_call")?.at ?? null;
}

/**
 * The content-free target of a tool call: a vault path, the hostname of a
 * URL, or a preview id. Never any other argument.
 */
export function auditTargetOf(
  toolName: string,
  args: Record<string, unknown> | null | undefined
): string | undefined {
  const a = args ?? {};
  if (typeof a.preview_id === "string") return `preview:${a.preview_id.slice(0, 64)}`;
  if (toolName.startsWith("vault_") || toolName === "save_article") {
    const from = typeof a.from === "string" ? a.from : undefined;
    const to = typeof a.to === "string" ? a.to : undefined;
    if (from && to) return `${from} → ${to}`;
    if (typeof a.path === "string") return a.path;
  }
  for (const k of ["url", "start_url", "href"]) {
    const v = a[k];
    if (typeof v === "string") {
      try {
        return new URL(v).hostname.toLowerCase() || undefined;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
