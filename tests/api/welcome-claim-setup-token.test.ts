/**
 * A-03 / A-02 (2026-11 audit) — claiming an instance needs a setup proof.
 *
 * A NEW claim (POST /api/welcome/claim) needs KEBAB_SETUP_TOKEN when it is
 * set, else the setup code the instance prints to its runtime log. Without
 * either, the first visitor of a public URL cannot take the instance — a
 * fresh one, or one put back in first-run mode by a recovery reset.
 * Local development (`next dev`, or KEBAB_SETUP_OPEN=1 off Vercel) is open.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as kvStore from "@/core/kv-store";
import {
  __resetFirstRunForTests,
  __resetSetupProofForTests,
  SETUP_CODE_KV_KEY,
} from "@/core/first-run";
import { resetSigningSecretCache } from "@/core/signing-secret";

function makeStubKv() {
  const store = new Map<string, string>();
  return {
    kind: "filesystem" as const,
    store,
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    set: vi.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    delete: vi.fn(async (k: string) => {
      store.delete(k);
    }),
    list: vi.fn(async (prefix?: string) =>
      Array.from(store.keys()).filter((k) => !prefix || k.startsWith(prefix))
    ),
    setIfNotExists: vi.fn(async (k: string, v: string) => {
      const existing = store.get(k);
      if (existing !== undefined) return { ok: false as const, existing };
      store.set(k, v);
      return { ok: true as const };
    }),
  };
}

describe("/api/welcome/claim — setup proof (A-03)", () => {
  let kv: ReturnType<typeof makeStubKv>;
  let kvSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv("MCP_AUTH_TOKEN", "");
    vi.stubEnv("MYMCP_ALLOW_EPHEMERAL_SECRET", "1");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("KEBAB_SETUP_TOKEN", "");
    vi.stubEnv("KEBAB_SETUP_OPEN", "");
    kv = makeStubKv();
    kvSpy = vi
      .spyOn(kvStore, "getKVStore")
      .mockReturnValue(kv as unknown as ReturnType<typeof kvStore.getKVStore>);
    __resetFirstRunForTests();
    __resetSetupProofForTests();
    resetSigningSecretCache();
  });

  afterEach(() => {
    kvSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    __resetFirstRunForTests();
  });

  async function claim(headers: Record<string, string> = {}, query = "") {
    const { POST } = await import("../../app/api/welcome/claim/route");
    return POST(
      new Request(`https://instance.example/api/welcome/claim${query}`, {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.7", ...headers },
      })
    );
  }

  it("refuses the first visitor of a fresh instance without any proof", async () => {
    const res = await claim();
    expect(res.status).toBe(401);
    const body = (await res.json()) as { status: string; source: string };
    expect(body.status).toBe("setup-token-required");
    expect(body.source).toBe("log");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("prints a setup code to the runtime log and accepts it (any case, dashes optional)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await claim()).status).toBe(401);
    const code = kv.store.get(SETUP_CODE_KV_KEY)!;
    expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    expect(warn.mock.calls.some((c) => String(c[0]).includes(code))).toBe(true);
    // Never in the HTTP response.
    const again = await claim();
    expect(await again.text()).not.toContain(code);

    expect((await claim({ "x-kebab-setup-token": "WRONG-CODE0-00000" })).status).toBe(401);
    const res = await claim({ "x-kebab-setup-token": code.toLowerCase().replace(/-/g, "") });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe("new");
  });

  it("with KEBAB_SETUP_TOKEN: refuses none or a wrong one, accepts it by header or ?setup=", async () => {
    vi.stubEnv("KEBAB_SETUP_TOKEN", "s3tup-t0ken-value");
    const none = await claim();
    expect(none.status).toBe(401);
    expect(((await none.json()) as { source: string }).source).toBe("env");
    expect((await claim({ "x-kebab-setup-token": "nope" })).status).toBe(401);
    // The log code is not an alternative when the owner chose a password.
    expect(kv.store.has(SETUP_CODE_KV_KEY)).toBe(false);

    expect((await claim({ "x-kebab-setup-token": "s3tup-t0ken-value" })).status).toBe(200);
    __resetFirstRunForTests();
    kv.store.clear();
    expect((await claim({}, "?setup=s3tup-t0ken-value")).status).toBe(200);
  });

  it("A-02: an instance put back in first-run by a recovery reset is not claimable without proof", async () => {
    vi.stubEnv("KEBAB_RECOVERY_RESET", "1");
    kv.store.set("devices:abcd1234", JSON.stringify({ label: "Claude", createdAt: "x" }));
    kv.store.set("cred:GITHUB_TOKEN", "secret");
    expect((await claim()).status).toBe(401);
  });

  it("is ignored on Vercel: KEBAB_SETUP_OPEN never opens a public deploy", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("KEBAB_SETUP_OPEN", "1");
    expect((await claim()).status).toBe(401);
  });

  it("stays open for local development (next dev, or KEBAB_SETUP_OPEN=1)", async () => {
    vi.stubEnv("NODE_ENV", "development");
    expect((await claim()).status).toBe(200);
    __resetFirstRunForTests();
    kv.store.clear();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("KEBAB_SETUP_OPEN", "1");
    expect((await claim()).status).toBe(200);
  });
});
