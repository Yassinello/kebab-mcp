/**
 * PRP-04 — the decision routes of the brain proposal queue.
 *
 *  GET  /api/config/proposals          admin: the queue, current target, conflict flag, stats
 *  POST /api/config/proposals/<id>     the owner's decision — browser admin session only
 *  POST /api/config/proposals/batch    restricted: never a profile or a skill
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { rootKV, contextKV } from "../helpers/memory-kv";

let envVars: Record<string, string> = {};

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => rootKV.kv,
}));

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => contextKV.kv,
  getCurrentTenantId: () => null,
}));

vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (key: string) => envVars[key],
}));

vi.mock("@/core/first-run", () => ({
  getBootstrapAuthToken: () => null,
  isClaimer: async () => false,
  rehydrateBootstrapAsync: async () => undefined,
}));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "System/context.md" }),
}));

vi.mock("@/core/migrations/v0.11-tenant-scope", () => ({
  dualReadKV: async (_kv: unknown, key: string) => contextKV.map.get(key) ?? null,
}));

import { GET } from "../../app/api/config/proposals/route";
import { POST } from "../../app/api/config/proposals/[id]/route";
import { POST as BATCH } from "../../app/api/config/proposals/batch/route";
import { createProposal, getProposalEntry, type ProfileProposal } from "@/core/brain-proposals";
import { profileDigest } from "@/core/brain-proposal-targets";
import { getProfileContent, saveProfile } from "@/core/profiles";
import { tokenId } from "@/core/auth";

const ADMIN = "admin-token-for-proposal-tests";
const ORIGIN = "https://kebab.test";

async function pending(current = "old"): Promise<ProfileProposal> {
  await saveProfile("work", current);
  return createProposal<ProfileProposal>(
    {
      type: "profile",
      author: { deviceId: "dev-cos", label: "Chief of staff" },
      source: "chat",
      target: { kind: "profile", profile: "work", storage: "inline", tenant: null },
      payload: { mode: "replace", content: "new", text: "new" },
      base: profileDigest(current),
    },
    { limit: null, failClosed: false }
  );
}

function browserHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    host: "kebab.test",
    cookie: `kebab_admin_token=${ADMIN}`,
    "sec-fetch-site": "same-origin",
    origin: ORIGIN,
    ...extra,
  };
}

function decide(
  id: string,
  body: Record<string, unknown>,
  opts: { headers?: Record<string, string>; query?: string } = {}
) {
  const req = new Request(`${ORIGIN}/api/config/proposals/${id}${opts.query ?? ""}`, {
    method: "POST",
    headers: opts.headers ?? browserHeaders(),
    body: JSON.stringify(body),
  });
  return POST(req, { params: Promise.resolve({ id }) });
}

const acceptBody = (p: ProfileProposal) => ({
  decision: "accept",
  payloadDigest: p.payloadDigest,
  base: p.base,
});

beforeEach(() => {
  rootKV.reset();
  contextKV.reset();
  envVars = { ADMIN_AUTH_TOKEN: ADMIN, KEBAB_PUBLIC_URL: ORIGIN };
});

describe("PRP-04 — decision routes", () => {
  it("PRP-04 — the dashboard session accepts: the proposal is applied once", async () => {
    const p = await pending();
    const res = await decide(p.id, acceptBody(p));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "accepted" });
    expect(await getProfileContent("work")).toBe("new");
    const again = await decide(p.id, acceptBody(p));
    expect(again.status).toBe(409);
  });

  it("PRP-04 — an MCP token (Authorization header) is refused, nothing decided", async () => {
    const p = await pending();
    for (const auth of [`Bearer ${ADMIN}`, "Bearer some-mcp-device-token"]) {
      const res = await decide(p.id, acceptBody(p), {
        headers: { ...browserHeaders(), authorization: auth },
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "browser_session_required" });
    }
    expect((await getProposalEntry(p.id))!.decision).toBeNull();
    expect(await getProfileContent("work")).toBe("old");
  });

  it("PRP-04 — a ?token= query and a cross-site request are refused", async () => {
    const p = await pending();
    const q = await decide(p.id, acceptBody(p), { query: `?token=${ADMIN}` });
    expect(q.status).toBe(403);
    const cross = await decide(p.id, acceptBody(p), {
      headers: browserHeaders({ "sec-fetch-site": "cross-site", origin: "https://evil.example" }),
    });
    expect(cross.status).toBe(403);
    // The batch route has the same guard.
    const batch = await BATCH(
      new Request(`${ORIGIN}/api/config/proposals/batch`, {
        method: "POST",
        headers: { ...browserHeaders(), authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ items: [] }),
      })
    );
    expect(batch.status).toBe(403);
    expect((await getProposalEntry(p.id))!.decision).toBeNull();
  });

  it("PRP-04 — a session whose admin key is an assist device cannot decide (AGT-05)", async () => {
    contextKV.map.set(
      `devices:${tokenId(ADMIN)}`,
      JSON.stringify({ label: "Agent", createdAt: "2026-11-01", access: "assist" })
    );
    const p = await pending();
    for (const body of [acceptBody(p), { decision: "reject" }]) {
      const res = await decide(p.id, body);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "assist_session" });
    }
    expect((await getProposalEntry(p.id))!.decision).toBeNull();
  });

  it("PRP-04 — a different payload digest is refused", async () => {
    const p = await pending();
    const res = await decide(p.id, { ...acceptBody(p), payloadDigest: "f".repeat(64) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "digest_mismatch" });
    expect(await getProfileContent("work")).toBe("old");
  });

  it("PRP-04 — conflict: nothing written, the current version comes back for the diff", async () => {
    const p = await pending();
    await saveProfile("work", "edited by the owner");
    const res = await decide(p.id, acceptBody(p));
    expect(res.status).toBe(409);
    const data = (await res.json()) as { error: string; current: { text: string } };
    expect(data.error).toBe("conflict");
    expect(data.current.text).toBe("edited by the owner");
    expect(await getProfileContent("work")).toBe("edited by the owner");
    expect((await getProposalEntry(p.id))!.decision).toBeNull();
  });

  it("PRP-04 — edit then accept keeps the proposal and records the applied text", async () => {
    const p = await pending();
    const res = await decide(p.id, { ...acceptBody(p), editedText: "new, edited" });
    expect(await res.json()).toMatchObject({ ok: true, status: "accepted_edited" });
    const entry = (await getProposalEntry(p.id))!;
    expect((entry.proposal as ProfileProposal).payload.text).toBe("new");
    expect(entry.decision!.appliedText).toBe("new, edited");
    expect(await getProfileContent("work")).toBe("new, edited");
  });

  it("PRP-04 — batch acceptance of a profile proposal is refused", async () => {
    const p = await pending();
    const res = await BATCH(
      new Request(`${ORIGIN}/api/config/proposals/batch`, {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({
          items: [{ id: p.id, payloadDigest: p.payloadDigest, base: p.base }],
        }),
      })
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "batch_not_allowed" });
    expect((await getProposalEntry(p.id))!.decision).toBeNull();
  });

  it("PRP-04 / PRP-07 — GET lists the queue with the current target, the conflict flag and the processed rate", async () => {
    const p = await pending();
    const unauth = await GET(
      new Request(`${ORIGIN}/api/config/proposals`, { headers: { host: "kebab.test" } })
    );
    expect(unauth.status).toBe(401);
    const res = await GET(
      new Request(`${ORIGIN}/api/config/proposals`, {
        headers: { host: "kebab.test", cookie: `kebab_admin_token=${ADMIN}` },
      })
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      proposals: {
        proposal: { id: string };
        status: string;
        conflict: boolean;
        current: { text: string };
      }[];
      stats: { total: number; processedRate: number };
    };
    expect(data.proposals[0]).toMatchObject({
      proposal: { id: p.id },
      status: "pending",
      conflict: false,
      current: { text: "old" },
    });
    expect(data.stats).toMatchObject({ total: 1, processedRate: 0 });
    await saveProfile("work", "changed");
    const again = (await (
      await GET(
        new Request(`${ORIGIN}/api/config/proposals`, {
          headers: { host: "kebab.test", cookie: `kebab_admin_token=${ADMIN}` },
        })
      )
    ).json()) as typeof data;
    expect(again.proposals[0]!.conflict).toBe(true);
  });
});
