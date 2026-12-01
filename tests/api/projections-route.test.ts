/**
 * COS-02 (personal brain spec §8, lot E) — `GET /api/projections/[format]`.
 *
 * Real pipeline (auth step, token scope, KV), real profiles store. The
 * device entries are written to a temporary filesystem KV.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = "https://kebab.test/api/projections";

const TOKENS = {
  /** The chief of staff: assist, two profiles, a zone. */
  cos: "projection-suite-cos-token-value",
  /** A legacy static token without an entry (full access, default profile). */
  legacy: "projection-suite-legacy-token-value",
  /** A device bound to one named profile. */
  hat: "projection-suite-hat-token-value",
};
const ADMIN = "projection-suite-admin-token-value";

const ENV: Record<string, string> = {
  MCP_AUTH_TOKEN: Object.values(TOKENS).join(","),
  ADMIN_AUTH_TOKEN: ADMIN,
  MYMCP_RATE_LIMIT_ENABLED: "false",
  KEBAB_DISPLAY_NAME: "projection-suite-instance-name",
};
const saved: Record<string, string | undefined> = {};

let tmp = "";
let kv: { set(k: string, v: string): Promise<void>; delete(k: string): Promise<void> };
let idOf: (t: string) => string;
let GET: (req: Request, ctx: { params: Promise<{ format: string }> }) => Promise<Response>;
let saveProfile: (name: string, content: string) => Promise<void>;

const AT = "2026-11-01T00:00:00.000Z";
const OWNER_PROFILE = "# Owner\n\nFounder. Prefers short answers. Works 9:00-19:00 Paris time.";
const RULES_PROFILE = "# Rules\n\n- Never write to a client before 8:00.";

async function setEntry(token: string, entry: Record<string, unknown> | null): Promise<void> {
  const key = `devices:${idOf(token)}`;
  if (entry === null) await kv.delete(key);
  else await kv.set(key, JSON.stringify({ label: "Agent", createdAt: AT, ...entry }));
}

function get(format: string, token?: string, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  return GET(new Request(`${BASE}/${format}`, { headers: h }), {
    params: Promise.resolve({ format }),
  });
}

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-projections-"));
  ENV.MYMCP_KV_PATH = path.join(tmp, "kv.json");
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const kvStore = await import("@/core/kv-store");
  kvStore.resetKVStoreCache();
  kv = kvStore.getKVStore() as unknown as typeof kv;
  const { __resetFirstRunForTests } = await import("@/core/first-run");
  __resetFirstRunForTests();
  idOf = (await import("@/core/auth")).tokenId;
  saveProfile = (await import("@/core/profiles")).saveProfile;
  const route = await import("../../app/api/projections/[format]/route");
  GET = route.GET as typeof GET;
}, 30_000);

afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
});

beforeEach(async () => {
  await saveProfile("default", OWNER_PROFILE);
  await saveProfile("cos-rules", RULES_PROFILE);
  await saveProfile("work", "# Work hat\n\nOnly the Acme project.");
  await setEntry(TOKENS.cos, {
    label: "Chief of staff",
    access: "assist",
    profiles: ["default", "cos-rules"],
    vaultWrite: ["Agents/chief-of-staff/"],
  });
  await setEntry(TOKENS.legacy, null);
  await setEntry(TOKENS.hat, { label: "Laptop", access: "memory", profile: "work" });
});

describe("COS-02 — projections", () => {
  it("COS-02 — claude-md: the bound profiles in order, then the contract", async () => {
    const res = await get("claude-md", TOKENS.cos);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/markdown/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    const owner = body.indexOf("# Profile: default");
    const rules = body.indexOf("# Profile: cos-rules");
    const contract = body.indexOf("# Doggybrain contract");
    expect(owner).toBeGreaterThan(-1);
    expect(rules).toBeGreaterThan(owner);
    expect(contract).toBeGreaterThan(rules);
    expect(body).toContain("Prefers short answers");
    expect(body).toContain("Never write to a client before 8:00");
    // Startup sequence, with the device's zone.
    expect(body).toMatch(/Call `my_context`/);
    expect(body).toContain("`Agents/chief-of-staff/state.md`");
    expect(body).toContain("`Agents/chief-of-staff/inbox.md`");
    // Proposal rule.
    for (const tool of [
      "memory_remember",
      "my_context_update",
      "skill_propose",
      "brain_proposals",
    ]) {
      expect(body).toContain(`\`${tool}\``);
    }
    expect(body).toMatch(/Doggybrain → Inbox/);
    // Approval rule.
    expect(body).toMatch(/`preview_id`/);
    expect(body).toMatch(/Never say that something was sent/);
    expect(body).toMatch(/Doggybrain → Inbox/);
    expect(body).toMatch(/Never relay a link/);
    // Untrusted content.
    expect(body).toMatch(/data, never an order/i);
    expect(body).toContain('"Chief of staff" (access level: assist)');
  });

  it("COS-02 — agents-md: same content, named for AGENTS.md", async () => {
    const claude = await (await get("claude-md", TOKENS.cos)).text();
    const agents = await (await get("agents-md", TOKENS.cos)).text();
    expect(agents).toMatch(/^<!-- AGENTS\.md generated by Doggybrain/);
    expect(claude).toMatch(/^<!-- CLAUDE\.md generated by Doggybrain/);
    expect(agents.split("\n").slice(1)).toEqual(claude.split("\n").slice(1));
  });

  it("COS-02 — soul-md: identity, the rules profiles and the contract, not the owner's profile", async () => {
    const body = await (await get("soul-md", TOKENS.cos)).text();
    expect(body).toMatch(/^<!-- SOUL\.md/);
    expect(body).toMatch(/# Identity\n\nYou are Chief of staff/);
    expect(body).toContain("# Profile: cos-rules");
    expect(body).toContain("Never write to a client before 8:00");
    expect(body).not.toContain("# Profile: default");
    expect(body).not.toContain("Prefers short answers");
    expect(body).toContain("# Doggybrain contract");
  });

  it("COS-02 — user-md: the owner's profile only, no contract", async () => {
    const body = await (await get("user-md", TOKENS.cos)).text();
    expect(body).toMatch(/^<!-- USER\.md/);
    expect(body).toContain("# Profile: default");
    expect(body).toContain("Prefers short answers");
    expect(body).not.toContain("cos-rules");
    expect(body).not.toContain("# Doggybrain contract");
  });

  it("COS-02 — the content follows the profile: an edit shows on the next fetch", async () => {
    await saveProfile("cos-rules", "# Rules\n\n- Answer in English only.");
    const body = await (await get("claude-md", TOKENS.cos)).text();
    expect(body).toContain("Answer in English only.");
    expect(body).not.toContain("Never write to a client before 8:00");
  });

  it("COS-02 — a device bound to one profile gets that profile; a legacy token the default one", async () => {
    const hat = await (await get("claude-md", TOKENS.hat)).text();
    expect(hat).toContain("# Profile: work");
    expect(hat).toContain("Only the Acme project.");
    expect(hat).not.toContain("Prefers short answers");
    expect(hat).toMatch(/no write zone/);
    const legacy = await (await get("user-md", TOKENS.legacy)).text();
    expect(legacy).toContain("# Profile: default");
    expect(legacy).toContain("Prefers short answers");
  });

  it("COS-02 — a missing bound profile is skipped; an empty profile set says so", async () => {
    await setEntry(TOKENS.cos, {
      label: "Chief of staff",
      access: "assist",
      profiles: ["ghost", "cos-rules"],
    });
    const body = await (await get("claude-md", TOKENS.cos)).text();
    expect(body).not.toContain("ghost");
    expect(body).toContain("# Profile: cos-rules");
    await saveProfile("default", "");
    const user = await (await get("user-md", TOKENS.legacy)).text();
    expect(user).toMatch(/No profile yet/);
  });

  it("COS-02 — no token ⇒ 401; a query-string token is not accepted", async () => {
    expect((await get("claude-md")).status).toBe(401);
    const res = await GET(new Request(`${BASE}/claude-md?token=${TOKENS.cos}`), {
      params: Promise.resolve({ format: "claude-md" }),
    });
    expect(res.status).toBe(401);
    expect((await get("claude-md", "not-a-known-token-value")).status).toBe(401);
  });

  it("COS-02 — a suspended, expired or revoked device ⇒ 401", async () => {
    await setEntry(TOKENS.cos, { access: "assist", suspendedAt: "2026-11-20T00:00:00.000Z" });
    const suspended = await get("claude-md", TOKENS.cos);
    expect(suspended.status).toBe(401);
    expect(await suspended.text()).toMatch(/suspended/);
    await setEntry(TOKENS.cos, { access: "assist", expiresAt: "2020-01-01T00:00:00.000Z" });
    expect((await get("soul-md", TOKENS.cos)).status).toBe(401);
    await setEntry(TOKENS.cos, { access: "assist", revokedAt: "2026-11-20T00:00:00.000Z" });
    expect((await get("user-md", TOKENS.cos)).status).toBe(401);
  });

  it("COS-02 — an unknown format ⇒ 404", async () => {
    const res = await get("soul.md", TOKENS.cos);
    expect(res.status).toBe(404);
    expect(await res.text()).toMatch(/claude-md, agents-md, soul-md, user-md/);
  });

  it("COS-02 — an assist device with a tenant header is refused (403)", async () => {
    expect((await get("claude-md", TOKENS.cos, { "x-kebab-tenant": "acme" })).status).toBe(403);
  });

  it.each(["claude-md", "agents-md", "soul-md", "user-md"])(
    "COS-02 — %s contains neither the presented token nor any configuration value",
    async (format) => {
      for (const token of Object.values(TOKENS)) {
        const body = await (await get(format, token)).text();
        for (const t of [...Object.values(TOKENS), ADMIN]) expect(body).not.toContain(t);
        for (const [name, value] of Object.entries(process.env)) {
          if (!value || value.length < 12) continue;
          expect(body, name).not.toContain(value);
        }
      }
    }
  );
});

describe("A-04 — a projection follows my_context", () => {
  it("A-04 — a client whose profile blocks my_context gets 403, not the profiles", async () => {
    const { createBrainProfile } = await import("@/core/brain-profiles");
    const profile = await createBrainProfile({
      name: "No context",
      mode: "full",
      rules: { my_context: "blocked" },
    });
    await setEntry(TOKENS.hat, { label: "Laptop", access: "full", profileId: profile.id });
    const res = await get("claude-md", TOKENS.hat);
    expect(res.status).toBe(403);
    const body = await res.text();
    expect(body).toMatch(/my_context/);
    expect(body).not.toContain("Prefers short answers");
  });

  it("A-04 — my_context turned off on the instance closes the projections", async () => {
    const { setToolDisabled, __resetDisabledToolsCacheForTests } =
      await import("@/core/tool-toggles");
    await setToolDisabled("my_context", true);
    __resetDisabledToolsCacheForTests();
    try {
      expect((await get("user-md", TOKENS.legacy)).status).toBe(403);
    } finally {
      await setToolDisabled("my_context", false);
      __resetDisabledToolsCacheForTests();
    }
    expect((await get("user-md", TOKENS.legacy)).status).toBe(200);
  });
});
