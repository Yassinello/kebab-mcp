/**
 * secret-box.ts — the instance's secrets, encrypted at rest (lot S1,
 * 2026-11 audit, "Secrets et données sensibles" §2).
 *
 * Envelope encryption:
 *
 *   - A data key per instance / tenant (256 bits, random), stored in the KV
 *     under `secretbox:datakey` (tenant-scoped like every other key), never
 *     in clear: it is wrapped with AES-256-GCM by the MASTER KEY.
 *   - The master key lives OUTSIDE the KV: the environment variable
 *     `DOGGYBRAIN_MASTER_KEY` (32 random bytes, base64 — or 64 hex chars),
 *     set in the host (Vercel project settings, `.env` of Docker). A leak of
 *     the KV, of a backup or of `data/kv.json` gives only ciphertext.
 *   - Each secret is sealed with the data key, AES-256-GCM, with the secret's
 *     name, the tenant id and the data key id as additional data: a sealed
 *     value cannot be moved to another name, tenant or instance.
 *
 * Stored format of a sealed value (versioned):
 *
 *     dbs1.<kid>.<iv>.<tag>.<ciphertext>      (base64url parts)
 *
 * A value without that prefix is plaintext: written before the master key
 * was set (migration encrypts it in place, credential-store.ts), or by an
 * instance that has no master key at all.
 *
 * States (`SecretBoxState`):
 *   - "off"         no master key, no data key: plaintext, as before S1
 *                   (flagged as a warning in Settings → Health);
 *   - "on"          the master key opens the data key: values are sealed;
 *   - "missing-key" a data key exists but the master key is not set;
 *   - "wrong-key"   the master key does not open the data key;
 *   - "bad-key"     `DOGGYBRAIN_MASTER_KEY` is set but is not 32 bytes.
 * The last three are LOCKED: sealed values read as absent (the connectors
 * that need them say "reconnect needed"), and every write is refused —
 * never a silent fallback to plaintext, never a rewrite of what is there.
 *
 * Pure module apart from the KV handle it is given: no request context.
 */
import { createHmac, randomBytes } from "node:crypto";
import { aesGcmOpen, aesGcmSeal } from "./brain-crypto";
import { getHostConfig } from "./config-facade";
import type { KVStore } from "./kv-store";

/** The host environment variable that holds the master key. */
export const MASTER_KEY_ENV = "DOGGYBRAIN_MASTER_KEY";

/** KV key of the wrapped data key (tenant-relative). */
export const DATA_KEY_KV_KEY = "secretbox:datakey";

const SEALED_PREFIX = "dbs1.";
const SEALED_RE =
  /^dbs1\.([A-Za-z0-9_-]{8,32})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]*)$/;

export type SecretBoxState = "off" | "on" | "missing-key" | "wrong-key" | "bad-key";

export class SecretBoxLockedError extends Error {
  constructor(readonly state: SecretBoxState) {
    super(lockedMessage(state));
    this.name = "SecretBoxLockedError";
  }
}

export function lockedMessage(state: SecretBoxState): string {
  switch (state) {
    case "missing-key":
      return `The saved secrets of this instance are encrypted, but ${MASTER_KEY_ENV} is not set. Put the key back in your host's environment variables and redeploy (Settings → Health → Protect your secrets).`;
    case "wrong-key":
      return `${MASTER_KEY_ENV} does not open the saved secrets of this instance (it changed?). Put the original key back and redeploy, or start over with this key in Settings → Health → Protect your secrets, then reconnect your connectors.`;
    case "bad-key":
      return `${MASTER_KEY_ENV} is set but is not a valid key (32 random bytes, base64). Generate one in Settings → Health → Protect your secrets.`;
    default:
      return "The secret store is not available.";
  }
}

/** True for a value in the sealed format (whatever key sealed it). */
export function isSealedValue(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(SEALED_PREFIX) && SEALED_RE.test(value);
}

const b64u = (b: Buffer) => b.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

/** Parse a master key: 32 bytes as base64 / base64url, or 64 hex chars. */
export function parseMasterKey(raw: string | undefined): Buffer | "invalid" | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, "hex");
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(v)) {
    const buf = Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (buf.length === 32) return buf;
  }
  return "invalid";
}

/**
 * The master key from the host's environment. Read outside the request
 * context so a saved credential can never stand in for it.
 */
export function readMasterKey(): Buffer | "invalid" | null {
  return parseMasterKey(getHostConfig(MASTER_KEY_ENV));
}

/** Short, non-secret identifier of a master key (to tell "wrong key" from "corrupt"). */
function masterKeyId(mk: Buffer): string {
  return createHmac("sha256", mk).update("doggybrain/master-key-id/v1").digest("hex").slice(0, 16);
}

/** A fresh master key, base64 (what the owner pastes in the host). */
export function generateMasterKey(): string {
  return randomBytes(32).toString("base64");
}

interface DataKeyRecord {
  v: 1;
  kid: string;
  mkid: string;
  iv: string;
  tag: string;
  data: string;
  createdAt: string;
}

const wrapAad = (tenantId: string | null, kid: string) =>
  `doggybrain/datakey/v1|${tenantId ?? ""}|${kid}`;
const secretAad = (tenantId: string | null, kid: string, name: string) =>
  `doggybrain/secret/v1|${tenantId ?? ""}|${kid}|${name}`;

function parseRecord(raw: string): DataKeyRecord | null {
  try {
    const r = JSON.parse(raw) as Partial<DataKeyRecord>;
    if (
      r.v === 1 &&
      typeof r.kid === "string" &&
      typeof r.mkid === "string" &&
      typeof r.iv === "string" &&
      typeof r.tag === "string" &&
      typeof r.data === "string"
    ) {
      return r as DataKeyRecord;
    }
  } catch {
    // silent-swallow-ok: a corrupt record is reported as a locked store
  }
  return null;
}

function unwrap(record: DataKeyRecord, mk: Buffer, tenantId: string | null): Buffer | null {
  if (record.mkid !== masterKeyId(mk)) return null;
  try {
    const key = aesGcmOpen(
      mk,
      fromB64u(record.iv),
      fromB64u(record.tag),
      fromB64u(record.data),
      wrapAad(tenantId, record.kid)
    );
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

function newRecord(mk: Buffer, tenantId: string | null): { record: DataKeyRecord; key: Buffer } {
  const key = randomBytes(32);
  const kid = b64u(randomBytes(9));
  const { iv, tag, data } = aesGcmSeal(mk, key, wrapAad(tenantId, kid));
  return {
    key,
    record: {
      v: 1,
      kid,
      mkid: masterKeyId(mk),
      iv: b64u(iv),
      tag: b64u(tag),
      data: b64u(data),
      createdAt: new Date().toISOString(),
    },
  };
}

/**
 * The secret store of one KV namespace (an instance, or a tenant of it).
 * `seal` / `open` are synchronous once loaded, so `getCredential()` can
 * decrypt a value at the moment a connector reads it.
 */
export class SecretBox {
  constructor(
    readonly state: SecretBoxState,
    readonly tenantId: string | null,
    private readonly dataKey: { kid: string; key: Buffer } | null = null
  ) {}

  get locked(): boolean {
    return this.state !== "off" && this.state !== "on";
  }

  /** Seal `plaintext` stored under `name`. Plaintext when "off"; throws when locked. */
  seal(name: string, plaintext: string): string {
    if (this.state === "off") return plaintext;
    if (this.state !== "on" || !this.dataKey) throw new SecretBoxLockedError(this.state);
    const { kid, key } = this.dataKey;
    const { iv, tag, data } = aesGcmSeal(
      key,
      Buffer.from(plaintext, "utf8"),
      secretAad(this.tenantId, kid, name)
    );
    return `${SEALED_PREFIX}${kid}.${b64u(iv)}.${b64u(tag)}.${b64u(data)}`;
  }

  /**
   * The plaintext of a stored value: a plaintext value as is, a sealed one
   * decrypted — or `undefined` when this store cannot open it (locked,
   * another data key, tampered, moved to another name).
   */
  open(name: string, stored: string): string | undefined {
    if (!stored.startsWith(SEALED_PREFIX)) return stored;
    const m = SEALED_RE.exec(stored);
    if (!m || !this.dataKey || this.state !== "on") return undefined;
    const [, kid, iv, tag, data] = m as unknown as [string, string, string, string, string];
    if (kid !== this.dataKey.kid) return undefined;
    try {
      return aesGcmOpen(
        this.dataKey.key,
        fromB64u(iv),
        fromB64u(tag),
        fromB64u(data),
        secretAad(this.tenantId, kid, name)
      ).toString("utf8");
    } catch {
      return undefined;
    }
  }

  /** Whether `stored` cannot be read here (a sealed value this store cannot open). */
  isUnreadable(name: string, stored: string): boolean {
    return isSealedValue(stored) && this.open(name, stored) === undefined;
  }
}

/**
 * Load (and, when the master key is set and none exists yet, create) the
 * data key of `kv`. Never throws for a locked store: the state says why.
 */
export async function loadSecretBox(kv: KVStore, tenantId: string | null): Promise<SecretBox> {
  const mk = readMasterKey();
  const raw = await kv.get(DATA_KEY_KV_KEY);
  if (raw !== null) return openRecord(raw, mk, tenantId);
  if (mk === null) return new SecretBox("off", tenantId);
  if (mk === "invalid") return new SecretBox("bad-key", tenantId);

  // First use of the master key here: create the data key, once. A
  // concurrent creator wins through set-if-absent; we then use its key.
  const { record, key } = newRecord(mk, tenantId);
  const json = JSON.stringify(record);
  let created: { ok: true } | { ok: false; existing: string } | null = null;
  if (typeof kv.setIfNotExists === "function") {
    try {
      created = await kv.setIfNotExists(DATA_KEY_KV_KEY, json);
    } catch (err) {
      // A wrapper whose backend has no SETNX: fall back below.
      if (!/not supported/.test(String(err))) throw err;
    }
  }
  if (created === null) {
    const again = await kv.get(DATA_KEY_KV_KEY);
    if (again !== null) return openRecord(again, mk, tenantId);
    await kv.set(DATA_KEY_KV_KEY, json);
  } else if (!created.ok) {
    return openRecord(created.existing, mk, tenantId);
  }
  return new SecretBox("on", tenantId, { kid: record.kid, key });
}

function openRecord(raw: string, mk: Buffer | "invalid" | null, tenantId: string | null) {
  if (mk === null) return new SecretBox("missing-key", tenantId);
  if (mk === "invalid") return new SecretBox("bad-key", tenantId);
  const record = parseRecord(raw);
  const key = record ? unwrap(record, mk, tenantId) : null;
  if (!record || !key) return new SecretBox("wrong-key", tenantId);
  return new SecretBox("on", tenantId, { kid: record.kid, key });
}

/**
 * Start over with the current master key (the old one is lost): drop the
 * data key so the next load creates a new one. The values sealed with the
 * old key are unreadable for good; the caller removes them. Refused unless
 * a valid master key is set (it never turns encryption off).
 */
export async function resetDataKey(kv: KVStore): Promise<void> {
  const mk = readMasterKey();
  if (mk === null || mk === "invalid") {
    throw new SecretBoxLockedError(mk === null ? "missing-key" : "bad-key");
  }
  await kv.delete(DATA_KEY_KV_KEY);
}
