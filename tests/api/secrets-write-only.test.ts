/**
 * S1 — secrets are write-only: the dashboard learns "connected" (a fixed
 * placeholder) or "reconnect needed", never a value. `?reveal=1` is gone and
 * the .env export lists secret names without their values.
 *
 * Auth: MCP_AUTH_TOKEN unset + loopback request (as tests/api/storage/migrate).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { GET as envGET } from "../../app/api/config/env/route";
import { GET as exportGET } from "../../app/api/config/env-export/route";
import { GET as secretsGET, POST as secretsPOST } from "../../app/api/admin/secrets/route";
import { resetKVStoreCache, flushKVWrites } from "@/core/kv-store";
import { clearStorageModeCache } from "@/core/storage-mode";
import { resetHydrationFlag, saveCredentialsToKV } from "@/core/credential-store";
import { MASTER_KEY_ENV } from "@/core/secret-box";
import { maskValue, MASKED_VALUE } from "@/core/env-store";
import { saveAccount } from "@/core/connector-accounts";

const PAT = "ghp_S1CANARYwriteonly0000000000000000000";
const SLACK = "xoxb-S1CANARY-write-only";
let tmpDir: string;
const ORIGINAL_ENV = { ...process.env };

function req(url: string, init: RequestInit = {}): Request {
  return new Request(`http://localhost${url}`, {
    ...init,
    headers: { "x-forwarded-for": "127.0.0.1", "Content-Type": "application/json" },
  });
}

function restart() {
  resetHydrationFlag();
  resetKVStoreCache();
  clearStorageModeCache();
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "s1-write-only-"));
  process.env.MYMCP_KV_PATH = path.join(tmpDir, "kv.json");
  for (const k of [
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "VERCEL",
    "MCP_AUTH_TOKEN",
    "GITHUB_PAT",
    "SLACK_BOT_TOKEN",
    "GITHUB_REPO",
  ]) {
    delete process.env[k];
  }
  process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
  restart();
  await saveCredentialsToKV({ GITHUB_PAT: PAT, SLACK_BOT_TOKEN: SLACK, GITHUB_REPO: "me/notes" });
  // A multi-account token set: its JSON bundle's name does not look secret.
  await saveAccount("slack", "acme", { SLACK_BOT_TOKEN: "xoxb-S1CANARY-account" });
  await flushKVWrites();
});

afterEach(async () => {
  process.env = { ...ORIGINAL_ENV };
  restart();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("S1 write-only secrets", () => {
  it("maskValue hides a secret entirely (no first / last characters)", () => {
    expect(maskValue("GITHUB_PAT", PAT)).toBe(MASKED_VALUE);
    expect(maskValue("MEDIUM_SID", "abcdefghijklmnopqrstuvwxyz")).toBe(MASKED_VALUE);
    expect(maskValue("GITHUB_REPO", "me/notes")).toBe("me/notes");
  });

  it("GET /api/config/env never returns a secret value, ?reveal=1 included", async () => {
    for (const url of ["/api/config/env", "/api/config/env?reveal=1"]) {
      const res = await envGET(req(url));
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain("S1CANARY");
      const body = JSON.parse(text) as { vars: Record<string, string>; locked: string[] };
      expect(body.vars.GITHUB_PAT).toBe(MASKED_VALUE);
      expect(body.vars.SLACK_BOT_TOKEN).toBe(MASKED_VALUE);
      expect(body.vars.GITHUB_REPO).toBe("me/notes");
      expect(body.locked).toEqual([]);
    }
  });

  it("GET /api/config/env lists the values that need reconnecting when the key changed", async () => {
    process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
    restart();
    const body = (await (await envGET(req("/api/config/env"))).json()) as {
      vars: Record<string, string>;
      locked: string[];
    };
    expect(body.vars.GITHUB_PAT).toBeUndefined();
    expect(body.locked.sort()).toEqual(["GITHUB_PAT", "GITHUB_REPO", "SLACK_BOT_TOKEN"]);
  });

  it("the .env export lists secret names, never their values", async () => {
    const res = await exportGET(req("/api/config/env-export"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("S1CANARY");
    expect(text).toContain("# GITHUB_PAT=");
    expect(text).toContain("# SLACK_BOT_TOKEN=");
    expect(text).toMatch(/^GITHUB_REPO=me\/notes$/m);
  });

  it("GET /api/admin/secrets reports the state, never a value nor the master key", async () => {
    const res = await secretsGET(req("/api/admin/secrets"));
    const text = await res.text();
    expect(text).not.toContain("S1CANARY");
    expect(text).not.toContain(process.env[MASTER_KEY_ENV]!);
    const body = JSON.parse(text) as { state: string; sealed: number; plaintext: number };
    expect(body).toMatchObject({ state: "on", sealed: 4, plaintext: 0 });
  });

  it("without a master key the store is 'off' (flagged), and POST migrate is a no-op", async () => {
    delete process.env[MASTER_KEY_ENV];
    restart();
    const body = (await (await secretsGET(req("/api/admin/secrets"))).json()) as {
      state: string;
      host: { platform: string; envVar: string };
    };
    expect(body.state).toBe("missing-key"); // a data key exists: encrypted earlier
    expect(body.host).toMatchObject({ platform: "self-hosted", envVar: MASTER_KEY_ENV });

    const fresh = await fs.mkdtemp(path.join(os.tmpdir(), "s1-off-"));
    process.env.MYMCP_KV_PATH = path.join(fresh, "kv.json");
    restart();
    const off = (await (await secretsGET(req("/api/admin/secrets"))).json()) as { state: string };
    expect(off.state).toBe("off");
    const r = await secretsPOST(
      req("/api/admin/secrets", { method: "POST", body: JSON.stringify({ action: "migrate" }) })
    );
    expect(await r.json()).toMatchObject({ ok: true, encrypted: 0 });
    await fs.rm(fresh, { recursive: true, force: true });
  });

  it("POST reset needs the confirmation and a store locked by another key", async () => {
    const noConfirm = await secretsPOST(
      req("/api/admin/secrets", { method: "POST", body: JSON.stringify({ action: "reset" }) })
    );
    expect(noConfirm.status).toBe(400);
    const notLocked = await secretsPOST(
      req("/api/admin/secrets", {
        method: "POST",
        body: JSON.stringify({ action: "reset", confirm: "start over" }),
      })
    );
    expect(notLocked.status).toBe(409);
    const install = await secretsPOST(
      req("/api/admin/secrets", {
        method: "POST",
        body: JSON.stringify({ action: "install-vercel" }),
      })
    );
    expect(install.status).toBe(422);
  });
});
