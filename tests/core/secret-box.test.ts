/**
 * S1 — secret-box.ts: envelope encryption of the saved secrets.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import {
  DATA_KEY_KV_KEY,
  MASTER_KEY_ENV,
  SecretBoxLockedError,
  generateMasterKey,
  isSealedValue,
  loadSecretBox,
  parseMasterKey,
  resetDataKey,
} from "@/core/secret-box";
import type { KVStore } from "@/core/kv-store";

function memoryKv(opts: { atomic?: boolean } = {}): KVStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  const kv: KVStore & { data: Map<string, string> } = {
    kind: "upstash",
    data,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => {
      data.set(k, v);
    },
    delete: async (k) => {
      data.delete(k);
    },
    list: async (p) => [...data.keys()].filter((k) => !p || k.startsWith(p)),
  };
  if (opts.atomic !== false) {
    kv.setIfNotExists = async (k, v) => {
      const existing = data.get(k);
      if (existing !== undefined) return { ok: false, existing };
      data.set(k, v);
      return { ok: true };
    };
  }
  return kv;
}

const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("base64");

describe("secret-box (S1)", () => {
  const saved = process.env[MASTER_KEY_ENV];
  beforeEach(() => {
    delete process.env[MASTER_KEY_ENV];
  });
  afterEach(() => {
    if (saved === undefined) delete process.env[MASTER_KEY_ENV];
    else process.env[MASTER_KEY_ENV] = saved;
  });

  it("parses base64, base64url and hex master keys of 32 bytes only", () => {
    const raw = randomBytes(32);
    expect(parseMasterKey(raw.toString("base64"))).toEqual(raw);
    expect(parseMasterKey(raw.toString("base64url"))).toEqual(raw);
    expect(parseMasterKey(raw.toString("hex"))).toEqual(raw);
    expect(parseMasterKey(undefined)).toBeNull();
    expect(parseMasterKey("  ")).toBeNull();
    expect(parseMasterKey("too-short")).toBe("invalid");
    expect(parseMasterKey(randomBytes(16).toString("base64"))).toBe("invalid");
    expect(parseMasterKey(generateMasterKey())).toHaveLength(32);
  });

  it("without a master key: 'off', plaintext as before, no data key created", async () => {
    const kv = memoryKv();
    const box = await loadSecretBox(kv, null);
    expect(box.state).toBe("off");
    expect(box.seal("cred:X", "ghp_abc")).toBe("ghp_abc");
    expect(box.open("cred:X", "ghp_abc")).toBe("ghp_abc");
    expect(kv.data.has(DATA_KEY_KV_KEY)).toBe(false);
  });

  it("with a master key: a wrapped data key is created once, values are sealed (versioned)", async () => {
    process.env[MASTER_KEY_ENV] = KEY_A;
    const kv = memoryKv();
    const box = await loadSecretBox(kv, null);
    expect(box.state).toBe("on");
    const record = kv.data.get(DATA_KEY_KV_KEY)!;
    expect(record).toBeTruthy();
    // The data key is never stored in clear (nor the master key).
    expect(record).not.toContain(KEY_A);

    const sealed = box.seal("cred:GITHUB_PAT", "ghp_secretvalue");
    expect(sealed.startsWith("dbs1.")).toBe(true);
    expect(isSealedValue(sealed)).toBe(true);
    expect(sealed).not.toContain("ghp_");
    expect(box.open("cred:GITHUB_PAT", sealed)).toBe("ghp_secretvalue");
    // Two seals of the same value differ (random IV).
    expect(box.seal("cred:GITHUB_PAT", "ghp_secretvalue")).not.toBe(sealed);

    // A second load reuses the same data key.
    const again = await loadSecretBox(kv, null);
    expect(kv.data.get(DATA_KEY_KV_KEY)).toBe(record);
    expect(again.open("cred:GITHUB_PAT", sealed)).toBe("ghp_secretvalue");
  });

  it("binds a sealed value to its name and tenant (associated data)", async () => {
    process.env[MASTER_KEY_ENV] = KEY_A;
    const kv = memoryKv();
    const box = await loadSecretBox(kv, null);
    const sealed = box.seal("cred:SLACK_BOT_TOKEN", "xoxb-1");
    expect(box.open("cred:NOTION_API_KEY", sealed)).toBeUndefined();
    // Tampering is detected.
    const parts = sealed.split(".");
    parts[4] = parts[4]!.slice(0, -2) + (parts[4]!.endsWith("AA") ? "BB" : "AA");
    expect(box.open("cred:SLACK_BOT_TOKEN", parts.join("."))).toBeUndefined();

    // Another tenant has its own data key: the value does not open there.
    const tenantKv = memoryKv();
    tenantKv.data.set(DATA_KEY_KV_KEY, kv.data.get(DATA_KEY_KV_KEY)!);
    const other = await loadSecretBox(tenantKv, "acme");
    expect(other.state).toBe("wrong-key"); // wrapped for tenant null, not "acme"
    expect(other.open("cred:SLACK_BOT_TOKEN", sealed)).toBeUndefined();
  });

  it("concurrent first loads agree on one data key (set-if-absent)", async () => {
    process.env[MASTER_KEY_ENV] = KEY_A;
    const kv = memoryKv();
    const [a, b] = await Promise.all([loadSecretBox(kv, null), loadSecretBox(kv, null)]);
    const sealed = a.seal("cred:K", "v");
    expect(b.open("cred:K", sealed)).toBe("v");
  });

  it("works on a KV without set-if-absent", async () => {
    process.env[MASTER_KEY_ENV] = KEY_A;
    const kv = memoryKv({ atomic: false });
    const box = await loadSecretBox(kv, null);
    expect(box.state).toBe("on");
    expect((await loadSecretBox(kv, null)).open("cred:K", box.seal("cred:K", "v"))).toBe("v");
  });

  it("missing / wrong / malformed master key: locked, reads as absent, writes refused", async () => {
    process.env[MASTER_KEY_ENV] = KEY_A;
    const kv = memoryKv();
    const sealed = (await loadSecretBox(kv, null)).seal("cred:K", "sk-live-1");

    delete process.env[MASTER_KEY_ENV];
    const missing = await loadSecretBox(kv, null);
    expect(missing.state).toBe("missing-key");
    expect(missing.locked).toBe(true);
    expect(missing.open("cred:K", sealed)).toBeUndefined();
    expect(missing.isUnreadable("cred:K", sealed)).toBe(true);
    // Never a silent fallback to plaintext.
    expect(() => missing.seal("cred:K", "new")).toThrow(SecretBoxLockedError);
    // Plaintext values (not migrated yet) still read.
    expect(missing.open("cred:OLD", "plain")).toBe("plain");

    process.env[MASTER_KEY_ENV] = KEY_B;
    const wrong = await loadSecretBox(kv, null);
    expect(wrong.state).toBe("wrong-key");
    expect(wrong.open("cred:K", sealed)).toBeUndefined();
    expect(() => wrong.seal("cred:K", "new")).toThrow(SecretBoxLockedError);

    process.env[MASTER_KEY_ENV] = "not-a-key";
    const bad = await loadSecretBox(kv, null);
    expect(bad.state).toBe("bad-key");
    expect(() => bad.seal("cred:K", "new")).toThrow(SecretBoxLockedError);
    // A malformed key on a fresh instance is refused too (no plaintext writes).
    expect((await loadSecretBox(memoryKv(), null)).state).toBe("bad-key");
  });

  it("resetDataKey starts over only with a valid master key", async () => {
    const kv = memoryKv();
    await expect(resetDataKey(kv)).rejects.toBeInstanceOf(SecretBoxLockedError);
    process.env[MASTER_KEY_ENV] = KEY_A;
    await loadSecretBox(kv, null);
    process.env[MASTER_KEY_ENV] = KEY_B;
    expect((await loadSecretBox(kv, null)).state).toBe("wrong-key");
    await resetDataKey(kv);
    expect((await loadSecretBox(kv, null)).state).toBe("on");
  });
});
