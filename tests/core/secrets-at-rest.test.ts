/**
 * S1 — secrets encrypted at rest: regression test + migration + locked store.
 *
 * A test instance (filesystem KV in a temp dir, as on Docker) is seeded
 * through the NORMAL save paths (Connectors page, Memory screens,
 * multi-account), then the raw KV file is dumped: with a master key set, no
 * known token pattern may appear in clear.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { flushKVWrites, getKVStore, resetKVStoreCache } from "@/core/kv-store";
import { clearStorageModeCache } from "@/core/storage-mode";
import {
  encryptPlaintextCredentials,
  getHydratedCredentialSnapshot,
  getSecretStoreStatus,
  hydrateCredentialsFromKV,
  isSavedCredentialLocked,
  resetHydrationFlag,
  resetSecretStore,
  saveCredentialsToKV,
} from "@/core/credential-store";
import { saveOwnerCredentials } from "@/core/credential-save";
import { saveDashboardCredentials } from "@/connectors/vault/lib/search/credentials";
import { listAccounts, saveAccount } from "@/core/connector-accounts";
import { getCredential, runWithCredentials } from "@/core/request-context";
import { getConfig } from "@/core/config-facade";
import { MASTER_KEY_ENV } from "@/core/secret-box";
import { snapshotInstance } from "@/core/brain-file";
import type { KVStore } from "@/core/kv-store";

/** Distinctive token values: each carries the canary "S1CANARY". */
const TOKENS = {
  GITHUB_PAT: "ghp_S1CANARYgithubpat000000000000000000",
  SLACK_BOT_TOKEN: "xoxb-S1CANARY-111111111-slackbot",
  GOOGLE_CLIENT_SECRET: "GOCSPX-S1CANARYgoogleclientsecret",
  GOOGLE_REFRESH_TOKEN: "1//S1CANARYgooglerefreshtoken",
  OPENROUTER_API_KEY: "sk-or-v1-S1CANARYopenrouter0000",
  NOTION_API_KEY: "ntn_S1CANARYnotionkey000000",
  LINEAR_API_KEY: "lin_api_S1CANARYlinear0000000",
  MEDIUM_SID: "S1CANARY-medium-session-cookie",
} as const;
const MEMORY_TOKENS = { OPENAI_API_KEY: "sk-proj-S1CANARYopenai0000000" };
const ACCOUNT_TOKENS = {
  slack: { SLACK_BOT_TOKEN: "xoxb-S1CANARY-222222222-acme" },
  google: {
    GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "GOCSPX-S1CANARYaccount",
    GOOGLE_REFRESH_TOKEN: "ya29.S1CANARYaccesslike",
  },
};

/** Token prefixes that must never be stored in clear. */
const TOKEN_PATTERNS = [
  /^ghp_/,
  /^github_pat_/,
  /^xox[abpsr]-/,
  /^ya29\./,
  /^1\/\//,
  /^sk-/,
  /^GOCSPX-/,
  /^ntn_/,
  /^secret_/,
  /^lin_api_/,
];

let tmpDir: string;
let kvFile: string;
const ORIGINAL_ENV = { ...process.env };

async function rawKvText(): Promise<string> {
  await flushKVWrites();
  return fs.readFile(kvFile, "utf8").catch(() => "");
}

/** Every string stored in the KV file (values, and strings inside JSON values). */
function storedStrings(text: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      out.push(v);
      try {
        walk(JSON.parse(v));
      } catch {
        /* not JSON */
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(JSON.parse(text || "{}"));
  return out;
}

/** The secrets found in clear in the dump (canary or a known token prefix). */
function secretsInClear(text: string): string[] {
  const found = new Set<string>();
  if (text.includes("S1CANARY")) found.add("S1CANARY");
  for (const s of storedStrings(text)) {
    if (s.startsWith("dbs1.")) continue;
    for (const re of TOKEN_PATTERNS) if (re.test(s)) found.add(s);
  }
  return [...found];
}

async function seedThroughSavePaths(): Promise<void> {
  const saved = await saveOwnerCredentials({ ...TOKENS, GITHUB_REPO: "owner/vault" });
  expect(saved.ok).toBe(true);
  const memory = await saveDashboardCredentials(MEMORY_TOKENS);
  expect(memory.ok).toBe(true);
  await saveAccount("slack", "Acme", ACCOUNT_TOKENS.slack);
  await saveAccount("google", "Me", ACCOUNT_TOKENS.google);
}

/** A fresh process: no cached data key, snapshot or KV handle. */
function restart(): void {
  resetHydrationFlag();
  resetKVStoreCache();
  clearStorageModeCache();
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "s1-secrets-"));
  kvFile = path.join(tmpDir, "data", "kv.json");
  vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
  for (const k of [
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "KV_REST_API_URL",
    "KV_REST_API_TOKEN",
    "VERCEL",
    "MYMCP_KV_PATH",
    "KEBAB_KV_PATH",
    MASTER_KEY_ENV,
    ...Object.keys(TOKENS),
    ...Object.keys(MEMORY_TOKENS),
    "GITHUB_REPO",
  ]) {
    delete process.env[k];
  }
  restart();
});

afterEach(async () => {
  await flushKVWrites().catch(() => undefined);
  vi.restoreAllMocks();
  process.env = { ...ORIGINAL_ENV };
  restart();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("S1 regression: no secret in clear in the KV", () => {
  it("the dump would show the tokens without a master key (the check works)", async () => {
    await seedThroughSavePaths();
    expect(secretsInClear(await rawKvText()).length).toBeGreaterThan(5);
  });

  it("with a master key, the seeded tokens never appear in clear", async () => {
    process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
    await seedThroughSavePaths();
    const text = await rawKvText();
    expect(secretsInClear(text)).toEqual([]);
    // Not even the non-secret values of the credential store leak a token.
    expect(text).toContain("secretbox:datakey");

    // …and they are still usable by the connectors (decrypted on read).
    restart();
    await hydrateCredentialsFromKV();
    const snap = getHydratedCredentialSnapshot();
    expect(snap.GITHUB_PAT?.startsWith("dbs1.")).toBe(true); // sealed in memory too
    await runWithCredentials(snap, async () => {
      expect(getCredential("GITHUB_PAT")).toBe(TOKENS.GITHUB_PAT);
      expect(getConfig("SLACK_BOT_TOKEN")).toBe(TOKENS.SLACK_BOT_TOKEN);
      expect(getConfig("GITHUB_REPO")).toBe("owner/vault");
      expect(getConfig("OPENAI_API_KEY")).toBe(MEMORY_TOKENS.OPENAI_API_KEY);
      const slack = await listAccounts("slack");
      expect(slack.map((a) => a.tokens.SLACK_BOT_TOKEN)).toEqual([
        ACCOUNT_TOKENS.slack.SLACK_BOT_TOKEN,
      ]);
    });
    // Decrypted secrets never land in process.env.
    expect(process.env.GITHUB_PAT).toBeUndefined();
  });
});

describe("S1 migration of an existing instance", () => {
  it("encrypts plaintext cred:* in place once the master key is set — idempotent", async () => {
    await seedThroughSavePaths(); // before S1: plaintext
    expect(secretsInClear(await rawKvText()).length).toBeGreaterThan(0);

    process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
    restart();
    await hydrateCredentialsFromKV();
    // Reads accept the plaintext values during the migration.
    await runWithCredentials(getHydratedCredentialSnapshot(), () => {
      expect(getCredential("NOTION_API_KEY")).toBe(TOKENS.NOTION_API_KEY);
    });

    const first = await encryptPlaintextCredentials();
    expect(first.remaining).toBe(0);
    expect(secretsInClear(await rawKvText())).toEqual([]);
    const again = await encryptPlaintextCredentials();
    expect(again).toEqual({ encrypted: 0, remaining: 0 });

    restart();
    await hydrateCredentialsFromKV();
    await runWithCredentials(getHydratedCredentialSnapshot(), async () => {
      expect(getCredential("NOTION_API_KEY")).toBe(TOKENS.NOTION_API_KEY);
      const google = await listAccounts("google");
      expect(google[0]?.tokens.GOOGLE_REFRESH_TOKEN).toBe(
        ACCOUNT_TOKENS.google.GOOGLE_REFRESH_TOKEN
      );
    });
    const status = await getSecretStoreStatus();
    expect(status).toMatchObject({ state: "on", plaintext: 0, unreadable: [] });
  });

  it("the first request after the key is set starts the migration by itself", async () => {
    await saveCredentialsToKV({ GITHUB_PAT: TOKENS.GITHUB_PAT });
    process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
    restart();
    await hydrateCredentialsFromKV(); // schedules the migration (detached outside a request)
    const kv = getKVStore();
    await vi.waitFor(async () => {
      expect((await kv.get("cred:GITHUB_PAT"))?.startsWith("dbs1.")).toBe(true);
    });
  });

  it("compare-and-set: a value changed meanwhile is left for the next pass", async () => {
    process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
    const data = new Map<string, string>([["cred:GITHUB_PAT", TOKENS.GITHUB_PAT]]);
    let cas = 0;
    const kv: KVStore = {
      kind: "upstash",
      get: async (k) => data.get(k) ?? null,
      set: async (k, v) => void data.set(k, v),
      delete: async (k) => void data.delete(k),
      list: async (p) => [...data.keys()].filter((k) => !p || k.startsWith(p)),
      compareAndSet: async () => {
        cas++;
        return false; // someone wrote in between
      },
    };
    const r = await encryptPlaintextCredentials(kv);
    expect(cas).toBe(1);
    expect(r).toEqual({ encrypted: 0, remaining: 1 });
    expect(data.get("cred:GITHUB_PAT")).toBe(TOKENS.GITHUB_PAT); // not overwritten
  });
});

describe("S1 locked store (master key missing or changed after encryption)", () => {
  async function encryptedInstance(): Promise<string> {
    const key = randomBytes(32).toString("base64");
    process.env[MASTER_KEY_ENV] = key;
    await seedThroughSavePaths();
    return rawKvText();
  }

  for (const variant of ["missing", "wrong"] as const) {
    it(`${variant} key: reconnect needed, nothing crashes, nothing is rewritten`, async () => {
      const before = await encryptedInstance();
      if (variant === "missing") delete process.env[MASTER_KEY_ENV];
      else process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
      restart();

      await hydrateCredentialsFromKV();
      await runWithCredentials(getHydratedCredentialSnapshot(), async () => {
        expect(getCredential("GITHUB_PAT")).toBeUndefined();
        expect(getConfig("LINEAR_API_KEY")).toBeUndefined();
        expect(isSavedCredentialLocked("LINEAR_API_KEY")).toBe(true);
        // A multi-account token set we cannot open reads as absent.
        expect(await listAccounts("slack")).toEqual([]);
      });

      const { resolveRegistryAsync, __resetRegistryCacheForTests } =
        await import("@/core/registry");
      __resetRegistryCacheForTests();
      const linear = (await resolveRegistryAsync()).find((c) => c.manifest.id === "linear");
      expect(linear?.enabled).toBe(false);
      expect(linear?.reason).toMatch(/^missing env: LINEAR_API_KEY.*reconnect needed/);

      // Saving is refused rather than written in clear.
      const saved = await saveOwnerCredentials({ GITHUB_PAT: "ghp_S1CANARYnew" });
      expect(saved).toMatchObject({ ok: false, error: "secrets_locked", status: 409 });
      await expect(saveAccount("slack", "Other", { SLACK_BOT_TOKEN: "xoxb-x" })).rejects.toThrow(
        /master|DOGGYBRAIN_MASTER_KEY/i
      );
      await encryptPlaintextCredentials();

      expect(await rawKvText()).toBe(before);
      const status = await getSecretStoreStatus();
      expect(status.state).toBe(variant === "missing" ? "missing-key" : "wrong-key");
      expect(status.unreadable).toContain("GITHUB_PAT");
    });
  }

  it("start over with a new key: unreadable values removed, new data key, saves work", async () => {
    await encryptedInstance();
    process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
    restart();
    const { removed } = await resetSecretStore();
    expect(removed).toContain("GITHUB_PAT");
    expect((await getSecretStoreStatus()).state).toBe("on");
    const saved = await saveOwnerCredentials({ GITHUB_PAT: "ghp_S1CANARYreconnected" });
    expect(saved.ok).toBe(true);
    expect(secretsInClear(await rawKvText())).toEqual([]);
  });

  it("resetSecretStore refuses unless the store is locked by another key", async () => {
    await encryptedInstance();
    restart();
    await expect(resetSecretStore()).rejects.toThrow(/Only a store locked/);
  });
});

describe("S1 .dbrain export decrypts the credential store", () => {
  it("snapshotInstance returns the plaintext values (sealed again with the passphrase)", async () => {
    process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
    await seedThroughSavePaths();
    restart();
    const snap = await snapshotInstance();
    expect(snap.secretValues.GITHUB_PAT).toBe(TOKENS.GITHUB_PAT);
    expect(snap.connectors.GITHUB_REPO).toBe("owner/vault");
    const slackKey = Object.keys(snap.secretKv).find((k) => k.startsWith("cred:acct:slack:acme"));
    expect(JSON.parse(snap.secretKv[slackKey!]!)).toEqual(ACCOUNT_TOKENS.slack);
  });
});
