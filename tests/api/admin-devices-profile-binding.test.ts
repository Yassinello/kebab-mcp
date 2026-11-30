/**
 * PRF-11 (profiles spec §6.2 "Connect a client", §4.1) — a new AI client
 * is created on a profile:
 *   - create-key / create-preset `{ profileId }`: the managed device is
 *     created at the profile's mode, then bound (bindDeviceToProfile: the
 *     mirror of §4.5); `profileId` is echoed; unknown ⇒ 400, nothing made;
 *     a key in an Authorization header ⇒ 403 (browser session, like
 *     set-profile-id); a failed bind revokes the device (no unbound key);
 *   - the migration (PRF-08) never rebinds such a device;
 *   - invite `{ profileId }`: signed in the invite, `access` ignored (the
 *     profile's mode), the claim binds the device; a profile gone before
 *     the claim ⇒ 422 and no key left.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeMemoryKV } from "../helpers/memory-kv";

const mem = makeMemoryKV();
let envVars: Record<string, string> = {};
let failBind = false;

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => mem.kv,
  getTenantKVStore: () => mem.kv,
}));

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => mem.kv,
  getCurrentTenantId: () => null,
}));

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (key: string) => envVars[key],
}));

vi.mock("@/core/env-store", () => ({
  getEnvStore: () => ({
    kind: "filesystem" as const,
    read: async () => ({ ...envVars }),
    write: async (vars: Record<string, string>) => {
      envVars = { ...envVars, ...vars };
      return { written: Object.keys(vars).length };
    },
    delete: async () => ({ deleted: false }),
  }),
}));

vi.mock("@/core/signing-secret", async (orig) => ({
  ...(await orig<typeof import("@/core/signing-secret")>()),
  getSigningSecret: async () => "0".repeat(64),
}));

vi.mock("@/core/first-run", async (orig) => ({
  ...(await orig<typeof import("@/core/first-run")>()),
  getBootstrapAuthToken: () => null,
  isClaimer: async () => false,
  rehydrateBootstrapAsync: async () => undefined,
}));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "System/context.md", displayName: "Ana" }),
}));

vi.mock("@/core/brain-profiles", async (orig) => {
  const actual = await orig<typeof import("@/core/brain-profiles")>();
  return {
    ...actual,
    bindDeviceToProfile: async (id: string, profileId: string | null) => {
      if (failBind) throw new Error("bind failed (test)");
      return actual.bindDeviceToProfile(id, profileId);
    },
  };
});

import { POST as CREATE_PROFILE } from "../../app/api/admin/profiles/route";
import { POST as DEVICE_ACTION } from "../../app/api/admin/devices/route";
import { POST as CLAIM } from "../../app/api/welcome/device-claim/route";
import { parseTokens, tokenId } from "@/core/auth";
import { getBrainProfile, mirrorFieldsOf } from "@/core/brain-profiles";
import { runBrainProfilesMigration } from "@/core/brain-profiles-migration";
import { verifyDeviceInvite } from "@/core/device-invite";
import { profileExists } from "@/core/profiles";

const ADMIN = "admin-token-for-binding-tests";
const ORIGIN = "https://kebab.test";
const MAIN = "a".repeat(64);

function headers(bearer: boolean): Record<string, string> {
  return bearer
    ? { "content-type": "application/json", host: "kebab.test", authorization: `Bearer ${ADMIN}` }
    : {
        "content-type": "application/json",
        host: "kebab.test",
        cookie: `kebab_admin_token=${ADMIN}`,
        "sec-fetch-site": "same-origin",
        origin: ORIGIN,
      };
}

type Handler = (req: Request, ctx?: unknown) => Promise<Response>;

function call(handler: Handler, path: string, body: unknown, bearer = false): Promise<Response> {
  return handler(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: headers(bearer),
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({}) }
  );
}

const action = (body: unknown, bearer = false) =>
  call(DEVICE_ACTION, "/api/admin/devices", body, bearer);

function entry(id: string): Record<string, unknown> | null {
  const raw = mem.map.get(`devices:${id}`);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

/** Client entries other than the main key's and revocation tombstones. */
function liveDevices(): string[] {
  return [...mem.map.keys()].filter(
    (k) =>
      /^devices:[0-9a-f]{8}$/.test(k) &&
      k !== `devices:${tokenId(MAIN)}` &&
      !("revokedAt" in (JSON.parse(mem.map.get(k)!) as object))
  );
}

async function createProfile(name: string, mode: string): Promise<string> {
  const res = await call(CREATE_PROFILE, "/api/admin/profiles", { name, mode });
  expect(res.status).toBe(201);
  return ((await res.json()) as { profile: { id: string } }).profile.id;
}

/** The mirrored fields of §4.5 present on an entry. */
async function expectMirrored(id: string, profileId: string) {
  const profile = (await getBrainProfile(profileId))!;
  const mirror = await mirrorFieldsOf(profile);
  const e = entry(id)!;
  expect(e.profileId).toBe(profileId);
  expect(e.access).toBe(profile.mode);
  expect(e.tools ?? null).toEqual(mirror.tools);
  expect(e.vaultWrite ?? null).toEqual(mirror.vaultWrite);
  expect(e.budgets ?? null).toEqual(mirror.budgets);
  expect(e.approvalTtlSeconds ?? null).toEqual(mirror.approvalTtlSeconds);
  expect(e.profiles ?? null).toEqual(mirror.profiles);
}

beforeEach(() => {
  mem.reset();
  failBind = false;
  envVars = { ADMIN_AUTH_TOKEN: ADMIN, KEBAB_PUBLIC_URL: ORIGIN, MCP_AUTH_TOKEN: MAIN };
});

describe("PRF-11 — create-key { profileId }", () => {
  it("creates the key at the profile's mode, binds it, echoes profileId; the migration keeps it", async () => {
    const pid = await createProfile("Notes", "memory");
    const res = await action({ action: "create-key", label: "Cursor", profileId: pid });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; tokenId: string; profileId: string };
    expect(body.profileId).toBe(pid);
    // The key lives in KV only: MCP_AUTH_TOKEN is never rewritten.
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    expect(entry(body.tokenId)).toMatchObject({ label: "Cursor", managed: true });
    await expectMirrored(body.tokenId, pid);

    // PRF-08: a client already bound is never moved by a migration pass.
    await runBrainProfilesMigration();
    await runBrainProfilesMigration();
    expect(entry(body.tokenId)!.profileId).toBe(pid);
  });

  it("without profileId: unchanged (full access, no profile), profileId: null", async () => {
    const res = await action({ action: "create-key", label: "Script" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tokenId: string; profileId: unknown };
    expect(body.profileId).toBeNull();
    expect(entry(body.tokenId)).toMatchObject({ access: "full" });
    expect(entry(body.tokenId)!.profileId).toBeUndefined();
  });

  it("an unknown or malformed profile is a 400 and nothing is created", async () => {
    for (const profileId of ["nope", 42, "../x"]) {
      const res = await action({ action: "create-key", label: "Cursor", profileId });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_profile" });
    }
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    expect(liveDevices()).toEqual([]);
  });

  it("a key in an Authorization header is refused (403): browser session only", async () => {
    const pid = await createProfile("Notes", "memory");
    const res = await action({ action: "create-key", label: "Cursor", profileId: pid }, true);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "browser_session_required" });
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    // Without a profile the action keeps working with the admin key.
    const plain = await action({ action: "create-key", label: "Script" }, true);
    expect(plain.status).toBe(200);
  });

  it("a failed bind revokes the new key and returns the error", async () => {
    const pid = await createProfile("Notes", "memory");
    failBind = true;
    const res = await action({ action: "create-key", label: "Cursor", profileId: pid });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "bind_failed" });
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    expect(liveDevices()).toEqual([]);
  });

  it("AGT-05: while the main key opens the dashboard, a NEW key binds to an Asks first profile; the main key does not", async () => {
    const pid = await createProfile("Captain", "assist");
    // No separate ADMIN_AUTH_TOKEN: the MCP key opens the dashboard.
    envVars = { KEBAB_PUBLIC_URL: ORIGIN, MCP_AUTH_TOKEN: MAIN };
    const asOwner = (body: unknown) =>
      DEVICE_ACTION(
        new Request(`${ORIGIN}/api/admin/devices`, {
          method: "POST",
          headers: { ...headers(false), cookie: `kebab_admin_token=${MAIN}` },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({}) }
      );
    const res = await asOwner({ action: "create-key", label: "Bot", profileId: pid });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tokenId: string };
    expect(entry(body.tokenId)).toMatchObject({ profileId: pid, access: "assist" });
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    const refused = await asOwner({ action: "set-profile-id", id: tokenId(MAIN), profileId: pid });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "admin_token_assist" });
  });
});

describe("PRF-11 — create-preset { profileId }", () => {
  it("creates the client on the profile: no preset tools, cos-rules or zone of its own", async () => {
    const pid = await createProfile("Captain", "assist");
    const res = await action({
      action: "create-preset",
      label: "Railway bot",
      profileId: pid,
      tools: ["vault_read"],
      workFolder: "Elsewhere",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      token: string;
      tokenId: string;
      deviceId: string;
      profileId: string;
    };
    expect(body.profileId).toBe(pid);
    expect(body.deviceId).toMatch(/^dev_/);
    await expectMirrored(body.tokenId, pid);
    expect(entry(body.tokenId)!.vaultWrite).not.toEqual(["Elsewhere/"]);
    // cos-rules comes with the Asks first profile (review: the bot keeps the
    // chief-of-staff instructions), and the client serves it through it.
    expect(await profileExists("cos-rules")).toBe(true);
    expect(entry(body.tokenId)!.profiles).toEqual(["default", "cos-rules"]);
    await runBrainProfilesMigration();
    expect(entry(body.tokenId)!.profileId).toBe(pid);
  });

  it("refuses an unknown profile (400) and a header key (403); nothing is created", async () => {
    const bad = await action({ action: "create-preset", label: "Bot", profileId: "nope" });
    expect(bad.status).toBe(400);
    const pid = await createProfile("Captain", "assist");
    const bearer = await action({ action: "create-preset", label: "Bot", profileId: pid }, true);
    expect(bearer.status).toBe(403);
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    expect(liveDevices()).toEqual([]);
  });

  it("a failed bind revokes the new client", async () => {
    const pid = await createProfile("Captain", "assist");
    failBind = true;
    const res = await action({ action: "create-preset", label: "Bot", profileId: pid });
    expect(res.status).toBe(500);
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    expect(liveDevices()).toEqual([]);
  });
});

describe("PRF-11 — invite { profileId } and the claim", () => {
  async function invite(body: Record<string, unknown>, bearer = false) {
    return action({ action: "invite", label: "Laptop", ...body }, bearer);
  }
  const claim = (token: string) =>
    CLAIM(
      new Request(`${ORIGIN}/api/welcome/device-claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      })
    );
  const tokenOf = (url: string) => new URL(url, ORIGIN).searchParams.get("token")!;

  it("signs the profile in the invite, uses its mode, and the claim binds the device", async () => {
    const pid = await createProfile("Reader", "read");
    const res = await invite({ profileId: pid, access: "full" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; access: string; profileId: string };
    expect(body).toMatchObject({ access: "read", profileId: pid });
    const verified = await verifyDeviceInvite(tokenOf(body.url));
    expect(verified).toMatchObject({ ok: true, payload: { profileId: pid, access: "read" } });

    const claimed = await claim(tokenOf(body.url));
    expect(claimed.status).toBe(200);
    const out = (await claimed.json()) as { token: string; tokenId: string; profileId: string };
    expect(out.profileId).toBe(pid);
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    await expectMirrored(out.tokenId, pid);
    await runBrainProfilesMigration();
    expect(entry(out.tokenId)!.profileId).toBe(pid);
  });

  it("the profile id is covered by the signature", async () => {
    const pid = await createProfile("Reader", "read");
    const { url } = (await (await invite({ profileId: pid })).json()) as { url: string };
    const [payload, sig] = tokenOf(url).split(".");
    const decoded = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    decoded.profileId = "default";
    const forged = `${Buffer.from(JSON.stringify(decoded)).toString("base64url")}.${sig}`;
    const res = await claim(forged);
    expect(res.status).toBe(401);
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
  });

  it("refuses an unknown profile (400) and a header key (403)", async () => {
    const bad = await invite({ profileId: "nope" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_profile" });
    const pid = await createProfile("Reader", "read");
    const bearer = await invite({ profileId: pid }, true);
    expect(bearer.status).toBe(403);
    // Without a profile, the invite keeps its level and works with the key.
    const plain = await invite({ access: "read" }, true);
    expect(await plain.json()).toMatchObject({ access: "read", profileId: null });
  });

  it("a profile deleted before the claim: 422, no key left", async () => {
    const pid = await createProfile("Reader", "read");
    const { url } = (await (await invite({ profileId: pid })).json()) as { url: string };
    mem.map.delete(`brainprofile:${pid}`);
    const res = await claim(tokenOf(url));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "profile_unavailable" });
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    expect(liveDevices()).toEqual([]);
  });

  it("a failed bind on claim revokes the device", async () => {
    const pid = await createProfile("Reader", "read");
    const { url } = (await (await invite({ profileId: pid })).json()) as { url: string };
    failBind = true;
    const res = await claim(tokenOf(url));
    expect(res.status).toBe(500);
    expect(parseTokens(envVars.MCP_AUTH_TOKEN)).toEqual([MAIN]);
    expect(liveDevices()).toEqual([]);
  });
});
