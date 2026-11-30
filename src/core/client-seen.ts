/**
 * Which AI clients use a key — recorded from the MCP requests themselves,
 * without the owner creating anything.
 *
 * Per key (the device id when the key has one, else its 8-hex token id),
 * one small record in the ROOT KV namespace (a tenant header can neither
 * hide nor reset it):
 *
 *   clients:seen:<keyId> → {
 *     v: 1,
 *     clients: [{ name, kind, firstSeen, lastSeen, calls, starts[] }]  (≤ 8, least recent dropped)
 *     ua:      [{ h, name, kind, at }]                                  (≤ 8, least recent dropped)
 *   }  TTL 90 days, refreshed on every write.
 *
 * - `calls` counts tool calls (approximate: concurrent lambdas may each
 *   miss the other's increment, and a lambda frozen before its next flush
 *   drops its last few). `starts` keeps the start times of the last
 *   sessions (a call after 30 min of silence), for the "runs on a
 *   schedule" signal.
 * - `ua`: the transport is stateless. A 2025 client sends its name once,
 *   on `initialize`; its later calls only carry the User-Agent. The name
 *   is remembered for that key and User-Agent (hashed) so the later calls
 *   are attributed to it — here and in each lambda's memory.
 *
 * Writes happen after the response (src/core/after-response.ts), at most
 * once a minute per key and lambda unless something new was seen. Names
 * come from src/core/client-names.ts.
 */
import { createHash } from "node:crypto";
import { getKVStore, type KVStore } from "./kv-store";
import { runAfterResponse } from "./after-response";
import { clientFromInfoName, clientFromUserAgent, type ClientKind } from "./client-names";

export const SEEN_KEY_PREFIX = "clients:seen:";
export const SEEN_TTL_SECONDS = 90 * 24 * 3600;
export const SEEN_MAX_CLIENTS = 8;
export const SEEN_MAX_UA = 8;
const SEEN_MAX_STARTS = 12;
/** A call after this much silence starts a new session. */
const SESSION_GAP_MS = 30 * 60_000;
/** At most one write per key and lambda in this window, unless something new. */
const FLUSH_EVERY_MS = 60_000;
const UNKNOWN_CLIENT = "Unknown client";

export interface SeenClient {
  name: string;
  kind: ClientKind;
  /** Epoch ms. */
  firstSeen: number;
  lastSeen: number;
  /** Tool calls (approximate). */
  calls: number;
  /** Start of the last sessions, epoch ms, oldest first. */
  starts: number[];
}

interface SeenUa {
  /** 12-hex hash of the User-Agent. */
  h: string;
  name: string;
  kind: ClientKind;
  at: number;
}

export interface SeenRecord {
  v: 1;
  clients: SeenClient[];
  ua: SeenUa[];
}

/** What the current request says about its client. Attached to CallerMeta. */
export interface CallerClient {
  /** Name the request declares (clientInfo) or one remembered for its User-Agent. */
  name: string | null;
  kind: ClientKind;
  /** The name comes from the request's clientInfo, not from a guess. */
  declared: boolean;
  /** Fallback from the User-Agent header. */
  uaName: string | null;
  uaKind: ClientKind;
  uaHash: string | null;
}

const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

function seenKey(keyId: string): string {
  return `${SEEN_KEY_PREFIX}${keyId}`;
}

function uaHashOf(ua: string): string {
  return createHash("sha256").update(ua).digest("hex").slice(0, 12);
}

function isKind(v: unknown): v is ClientKind {
  return v === "app" || v === "cli" || v === "unattended" || v === "unknown";
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Parse a stored record; anything malformed is dropped, never thrown. */
export function parseSeenRecord(raw: string | null): SeenRecord {
  const out: SeenRecord = { v: 1, clients: [], ua: [] };
  if (!raw) return out;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return out;
  }
  const o = (v ?? {}) as { clients?: unknown; ua?: unknown };
  if (Array.isArray(o.clients)) {
    for (const c of o.clients as Record<string, unknown>[]) {
      if (!c || typeof c.name !== "string" || !c.name) continue;
      out.clients.push({
        name: c.name.slice(0, 40),
        kind: isKind(c.kind) ? c.kind : "unknown",
        firstSeen: num(c.firstSeen),
        lastSeen: num(c.lastSeen),
        calls: Math.max(0, Math.floor(num(c.calls))),
        starts: Array.isArray(c.starts)
          ? (c.starts as unknown[]).map(num).filter((n) => n > 0)
          : [],
      });
    }
  }
  if (Array.isArray(o.ua)) {
    for (const u of o.ua as Record<string, unknown>[]) {
      if (!u || typeof u.h !== "string" || typeof u.name !== "string") continue;
      out.ua.push({
        h: u.h.slice(0, 12),
        name: u.name.slice(0, 40),
        kind: isKind(u.kind) ? u.kind : "unknown",
        at: num(u.at),
      });
    }
  }
  return out;
}

// ── per-lambda memory ────────────────────────────────────────────────

/** keyId:uaHash → the name remembered for that User-Agent (bounded). */
const uaMemory = new Map<string, { name: string; kind: ClientKind }>();
const UA_MEMORY_MAX = 500;

function rememberUa(keyId: string, h: string, name: string, kind: ClientKind): void {
  const k = `${keyId}:${h}`;
  uaMemory.delete(k);
  uaMemory.set(k, { name, kind });
  while (uaMemory.size > UA_MEMORY_MAX) {
    const oldest = uaMemory.keys().next().value;
    if (oldest === undefined) break;
    uaMemory.delete(oldest);
  }
}

interface PendingClient {
  kind: ClientKind;
  calls: number;
  first: number;
  last: number;
}

interface Pending {
  clients: Map<string, PendingClient>;
  ua: Map<string, SeenUa>;
  lastFlushAt: number;
  /** Names already written from this lambda (a new one is flushed at once). */
  known: Set<string>;
  /** Names whose tool calls were already written (the first call is flushed at once). */
  called: Set<string>;
}

const pendingByKey = new Map<string, Pending>();

/** Test-only: forget the per-lambda memory. */
export function __resetClientSeenForTests(): void {
  uaMemory.clear();
  pendingByKey.clear();
}

// ── reading the request ──────────────────────────────────────────────

type JsonRpc = { method?: unknown; params?: Record<string, unknown> };

function messagesOf(body: unknown): JsonRpc[] {
  const list = Array.isArray(body) ? body : body !== undefined && body !== null ? [body] : [];
  return list.filter((m): m is JsonRpc => typeof m === "object" && m !== null);
}

/** clientInfo.name of an `initialize` (2025) or of a `_meta` envelope (2026). */
function declaredName(body: unknown): string | null {
  for (const m of messagesOf(body)) {
    const params = m.params;
    if (!params || typeof params !== "object") continue;
    if (m.method === "initialize") {
      const info = params.clientInfo as { name?: unknown } | undefined;
      if (info && typeof info.name === "string" && info.name.trim()) return info.name;
    }
    const meta = params._meta as Record<string, unknown> | undefined;
    const info = meta?.["io.modelcontextprotocol/clientInfo"] as { name?: unknown } | undefined;
    if (info && typeof info.name === "string" && info.name.trim()) return info.name;
  }
  return null;
}

/** Number of `tools/call` messages in a JSON-RPC body. */
export function toolCallCount(body: unknown): number {
  return messagesOf(body).filter((m) => m.method === "tools/call").length;
}

/**
 * Identify the client of one MCP request. Synchronous: the request's own
 * clientInfo, else a name this lambda remembers for its User-Agent, else
 * the User-Agent itself (`name` null: see `resolveClientName`).
 */
export function identifyRequestClient(
  keyId: string | null,
  headers: Headers,
  body: unknown
): CallerClient {
  const uaRaw = headers.get("user-agent") ?? "";
  const ua = clientFromUserAgent(uaRaw);
  const uaHash = uaRaw.trim() ? uaHashOf(uaRaw.trim()) : null;
  const base = {
    uaName: ua?.name ?? null,
    uaKind: ua?.kind ?? ("unknown" as ClientKind),
    uaHash,
  };
  const declared = clientFromInfoName(declaredName(body));
  if (declared) {
    // The User-Agent may say more about how it runs (Claude Code headless,
    // an unknown client from a server library).
    let kind = declared.kind;
    if (ua?.kind === "unattended" && (ua.name === declared.name || declared.kind === "unknown")) {
      kind = "unattended";
    }
    if (keyId && uaHash) rememberUa(keyId, uaHash, declared.name, kind);
    return { name: declared.name, kind, declared: true, ...base };
  }
  const remembered = keyId && uaHash ? uaMemory.get(`${keyId}:${uaHash}`) : undefined;
  if (remembered) {
    return { name: remembered.name, kind: remembered.kind, declared: false, ...base };
  }
  return { name: null, kind: base.uaKind, declared: false, ...base };
}

/**
 * The name to show for a request's client: what it declared, else what
 * this key's record remembers for its User-Agent, else the User-Agent's
 * own name, else "Unknown client". Reads KV only when it must.
 */
export async function resolveClientName(
  keyId: string | null,
  client: CallerClient | null | undefined,
  kv?: KVStore
): Promise<{ name: string; kind: ClientKind }> {
  if (!client) return { name: UNKNOWN_CLIENT, kind: "unknown" };
  if (client.name) return { name: client.name, kind: client.kind };
  if (keyId && client.uaHash && KEY_RE.test(keyId)) {
    try {
      const rec = parseSeenRecord(await (kv ?? getKVStore()).get(seenKey(keyId)));
      const hit = rec.ua.find((u) => u.h === client.uaHash);
      if (hit) {
        rememberUa(keyId, hit.h, hit.name, hit.kind);
        return { name: hit.name, kind: hit.kind };
      }
    } catch {
      // the User-Agent's name below
    }
  }
  return client.uaName
    ? { name: client.uaName, kind: client.uaKind }
    : { name: UNKNOWN_CLIENT, kind: "unknown" };
}

// ── recording ────────────────────────────────────────────────────────

/** Merge what one lambda saw into the stored record. Pure (exported for tests). */
export function mergeSeen(
  rec: SeenRecord,
  clients: ReadonlyMap<string, PendingClient>,
  ua: ReadonlyMap<string, SeenUa>
): SeenRecord {
  const next: SeenRecord = { v: 1, clients: rec.clients.map((c) => ({ ...c })), ua: [...rec.ua] };
  for (const [name, p] of clients) {
    let c = next.clients.find((x) => x.name === name);
    if (!c) {
      c = { name, kind: p.kind, firstSeen: p.first, lastSeen: p.last, calls: 0, starts: [p.first] };
      next.clients.push(c);
    } else {
      if (p.first - c.lastSeen > SESSION_GAP_MS) c.starts.push(p.first);
      c.firstSeen = Math.min(c.firstSeen || p.first, p.first);
      c.lastSeen = Math.max(c.lastSeen, p.last);
      // A stronger signal wins: unattended over cli/unknown, app over unknown.
      if (p.kind === "unattended" || c.kind === "unknown") c.kind = p.kind;
    }
    c.calls += p.calls;
    c.starts = c.starts.slice(-SEEN_MAX_STARTS);
  }
  next.clients.sort((a, b) => b.lastSeen - a.lastSeen);
  next.clients = next.clients.slice(0, SEEN_MAX_CLIENTS);
  for (const u of ua.values()) {
    next.ua = next.ua.filter((x) => x.h !== u.h);
    next.ua.push(u);
  }
  next.ua.sort((a, b) => b.at - a.at);
  next.ua = next.ua.slice(0, SEEN_MAX_UA);
  return next;
}

async function flush(
  keyId: string,
  clients: Map<string, PendingClient>,
  ua: Map<string, SeenUa>,
  kv?: KVStore
): Promise<void> {
  const store = kv ?? getKVStore();
  const rec = parseSeenRecord(await store.get(seenKey(keyId)));
  await store.set(seenKey(keyId), JSON.stringify(mergeSeen(rec, clients, ua)), SEEN_TTL_SECONDS);
}

export interface NoteClientInput {
  keyId: string | null | undefined;
  client: CallerClient | null | undefined;
  /** Tool calls carried by this request. */
  toolCalls: number;
  now?: number | undefined;
  kv?: KVStore | undefined;
}

/**
 * Remember, after the response, that this key's client made a request.
 * Never throws, never delays the response.
 */
export function noteClientRequest(input: NoteClientInput): void {
  const { keyId, client } = input;
  if (!keyId || !client || !KEY_RE.test(keyId)) return;
  const now = input.now ?? Date.now();
  let pending = pendingByKey.get(keyId);
  if (!pending) {
    pending = {
      clients: new Map(),
      ua: new Map(),
      lastFlushAt: 0,
      known: new Set(),
      called: new Set(),
    };
    pendingByKey.set(keyId, pending);
  }
  const p = pending;
  // fire-and-forget OK: runAfterResponse extends the lambda until the write lands and logs failures
  runAfterResponse(async () => {
    const { name, kind } = await resolveClientName(keyId, client, input.kv);
    const cur = p.clients.get(name);
    if (cur) {
      cur.calls += input.toolCalls;
      cur.last = Math.max(cur.last, now);
      if (kind === "unattended") cur.kind = kind;
    } else {
      p.clients.set(name, { kind, calls: input.toolCalls, first: now, last: now });
    }
    let fresh = !p.known.has(name) || (input.toolCalls > 0 && !p.called.has(name));
    if (client.declared && client.uaHash) {
      const known = p.ua.get(client.uaHash);
      if (!known || known.name !== name) fresh = true;
      p.ua.set(client.uaHash, { h: client.uaHash, name, kind, at: now });
    }
    if (!fresh && now - p.lastFlushAt < FLUSH_EVERY_MS) return;
    const clients = new Map(p.clients);
    const ua = new Map(p.ua);
    p.clients.clear();
    p.ua.clear();
    p.lastFlushAt = now;
    for (const [n, c] of clients) {
      p.known.add(n);
      if (c.calls > 0) p.called.add(n);
    }
    await flush(keyId, clients, ua, input.kv);
  }, "clients.seen");
}

// ── reading ──────────────────────────────────────────────────────────

/** The clients seen on one key, most recent first. */
export async function readSeenClients(keyId: string, kv?: KVStore): Promise<SeenClient[]> {
  if (!KEY_RE.test(keyId)) return [];
  const rec = parseSeenRecord(await (kv ?? getKVStore()).get(seenKey(keyId)));
  return rec.clients.sort((a, b) => b.lastSeen - a.lastSeen);
}

const DAY_MS = 86_400_000;

/** Same time of day (±3 min) on at least 3 different days, or the same minute of the hour 4 times. */
function looksScheduled(starts: readonly number[]): boolean {
  if (starts.length < 3) return false;
  const minuteOfDay = (t: number) => Math.floor((t % DAY_MS) / 60_000);
  const near = (a: number, b: number, span: number, tol: number) => {
    const d = Math.abs(a - b) % span;
    return Math.min(d, span - d) <= tol;
  };
  for (const s of starts) {
    const days = new Set(
      starts
        .filter((t) => near(minuteOfDay(t), minuteOfDay(s), 1440, 3))
        .map((t) => Math.floor(t / DAY_MS))
    );
    if (days.size >= 3) return true;
  }
  if (starts.length >= 4) {
    const m = (t: number) => Math.floor(t / 60_000) % 60;
    for (const s of starts) {
      const same = starts.filter((t) => near(m(t), m(s), 60, 1));
      const hours = new Set(same.map((t) => Math.floor(t / 3_600_000)));
      if (same.length >= 4 && hours.size >= 4) return true;
    }
  }
  return false;
}

export interface UnattendedSignal {
  client: string;
  /**
   * `declared`: the client says it is an agent runtime that runs headless;
   * `server`: a script's User-Agent that starts at fixed times; `schedule`:
   * another client that starts at fixed times.
   */
  reason: "declared" | "server" | "schedule";
}

/**
 * Whether one of these clients looks like an assistant that runs without
 * its owner — only when the signal is clear. Chat apps and editors never do.
 */
export function unattendedSignal(clients: readonly SeenClient[]): UnattendedSignal | null {
  for (const c of clients) {
    if (c.kind === "app") continue;
    // A script-like User-Agent alone (node, undici, curl, python-httpx…) is
    // what test clients and the owner's own scripts send too: it only
    // counts with a schedule. A declared agent runtime (Claude Agent SDK,
    // Claude Code headless) counts after a few calls.
    const script = /script|program|^curl$/i.test(c.name);
    if (c.kind === "unattended" && !script && c.calls >= 3) {
      return { client: c.name, reason: "declared" };
    }
    if (looksScheduled(c.starts)) {
      return { client: c.name, reason: script && c.kind === "unattended" ? "server" : "schedule" };
    }
  }
  return null;
}
