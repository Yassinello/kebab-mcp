/**
 * PRP-01 / PRP-04 / PRP-07 — the brain proposal store (src/core/brain-proposals.ts).
 *
 * Root namespace, immutable proposals, separate decisions, caps (50 per
 * device, 200 per instance), daily budget, retention, digests, conflicts,
 * restricted batch, processed rate.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { rootKV, contextKV } from "../helpers/memory-kv";

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => rootKV.kv,
}));

vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => contextKV.kv,
  getCurrentTenantId: () => null,
}));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "System/context.md" }),
}));

vi.mock("@/core/migrations/v0.11-tenant-scope", () => ({
  dualReadKV: async (_kv: unknown, key: string) => contextKV.map.get(key) ?? null,
}));

import * as proposals from "@/core/brain-proposals";
import {
  ABSENT_BASE,
  DECIDED_RETENTION_SECONDS,
  MAX_PENDING_PER_DEVICE,
  MAX_PENDING_PER_INSTANCE,
  acceptBatch,
  budgetKey,
  createProposal,
  decideProposal,
  digestOf,
  getProposalEntry,
  listProposalEntries,
  proposalBudgetFor,
  proposalStats,
  type NewProposal,
  type ProfileProposal,
  type SkillProposal,
} from "@/core/brain-proposals";
import { profileDigest } from "@/core/brain-proposal-targets";
import { getProfileContent, listProfileHistory, saveProfile } from "@/core/profiles";

const NONE = { limit: null, failClosed: false };
const NOW = new Date("2026-11-29T10:00:00Z");

function profileInput(
  deviceId = "dev-a",
  opts: { text?: string; source?: string; current?: string; profile?: string } = {}
): NewProposal<ProfileProposal> {
  const text = opts.text ?? "I prefer short answers.";
  return {
    type: "profile",
    author: { deviceId, label: `Agent ${deviceId}` },
    source: opts.source ?? "the user said so in this conversation",
    target: { kind: "profile", profile: opts.profile ?? "work", storage: "inline", tenant: null },
    payload: { mode: "replace", content: text, text },
    base: profileDigest(opts.current ?? ""),
  };
}

function skillInput(deviceId = "dev-a"): NewProposal<SkillProposal> {
  return {
    type: "skill",
    author: { deviceId, label: "Agent" },
    source: "conversation",
    target: { kind: "skill", name: "meeting-prep", skillId: null, tenant: null },
    payload: {
      name: "meeting-prep",
      description: "Prepare a meeting",
      tags: [],
      arguments: [],
      body: "Do it.",
      skillMd: "---\nname: meeting-prep\ndescription: Prepare a meeting\n---\nDo it.",
      files: null,
    },
    base: ABSENT_BASE,
  };
}

const proposalKeys = () =>
  [...rootKV.map.keys()].filter((k) => /^proposals:prp_[0-9a-f]{16}$/.test(k));

beforeEach(() => {
  rootKV.reset();
  contextKV.reset();
  vi.restoreAllMocks();
});

describe("PRP-01 — the proposal store", () => {
  it("PRP-01 — creation: one immutable record in the ROOT namespace, digest of the payload, no content in the event", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const p = await createProposal(profileInput(), NONE, NOW);
    expect(p.id).toMatch(/^prp_[0-9a-f]{16}$/);
    expect(p).toMatchObject({
      type: "profile",
      author: { deviceId: "dev-a", label: "Agent dev-a" },
      source: "the user said so in this conversation",
      createdAt: NOW.toISOString(),
    });
    expect(p.payloadDigest).toBe(digestOf(p.payload));
    expect(JSON.parse(rootKV.map.get(`proposals:${p.id}`)!)).toEqual(p);
    // Never in the tenant / context store.
    expect([...contextKV.map.keys()]).toEqual([]);
    // Pending: kept until decided (no TTL).
    expect(rootKV.ttls.get(`proposals:${p.id}`)).toBeUndefined();
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("created");
    expect(logged).toContain("profile:work");
    expect(logged).not.toContain("short answers");
    expect(logged).not.toContain("conversation");
  });

  it("PRP-01 — an empty source is refused and nothing is stored", async () => {
    for (const source of ["", "   ", "\n\t"]) {
      await expect(
        createProposal(profileInput("dev-a", { source }), NONE, NOW)
      ).rejects.toMatchObject({ code: "empty_source" });
    }
    expect(proposalKeys()).toEqual([]);
  });

  // `fact` became a known type with lot C (MEM-02): another unknown type stands in.
  it("PRP-01 — an unknown type is refused", async () => {
    const bad = { ...profileInput(), type: "note" } as unknown as NewProposal<ProfileProposal>;
    await expect(createProposal(bad, NONE, NOW)).rejects.toMatchObject({ code: "invalid_type" });
  });

  it("PRP-01 — at most 50 pending per device: refused, never a silent deletion", async () => {
    for (let i = 0; i < MAX_PENDING_PER_DEVICE; i++)
      await createProposal(profileInput("dev-a"), NONE, NOW);
    await expect(createProposal(profileInput("dev-a"), NONE, NOW)).rejects.toMatchObject({
      code: "device_cap",
    });
    expect(proposalKeys()).toHaveLength(50);
    // Another device is not affected.
    await createProposal(profileInput("dev-b"), NONE, NOW);
    // A decided proposal frees a slot.
    const first = (await listProposalEntries(NOW)).find(
      (e) => e.proposal.author.deviceId === "dev-a"
    )!;
    await decideProposal(first.proposal.id, { decision: "reject" }, NOW);
    await createProposal(profileInput("dev-a"), NONE, NOW);
  });

  it("PRP-01 — at most 200 pending for the instance", async () => {
    for (let d = 0; d < 4; d++) {
      for (let i = 0; i < 50; i++) await createProposal(profileInput(`dev-${d}`), NONE, NOW);
    }
    expect(MAX_PENDING_PER_INSTANCE).toBe(200);
    await expect(createProposal(profileInput("dev-new"), NONE, NOW)).rejects.toMatchObject({
      code: "instance_cap",
    });
    expect(proposalKeys()).toHaveLength(200);
  }, 30_000);

  it("PRP-01 — daily budget: counted per device and UTC day in the root namespace, 48 h TTL", async () => {
    const budget = { limit: 2, failClosed: true };
    await createProposal(profileInput(), budget, NOW);
    await createProposal(profileInput(), budget, NOW);
    await expect(createProposal(profileInput(), budget, NOW)).rejects.toMatchObject({
      code: "budget",
    });
    expect(budgetKey("dev-a", NOW)).toBe("budget:dev-a:2026-11-29:proposals");
    expect(rootKV.ttls.get("budget:dev-a:2026-11-29:proposals")).toBe(48 * 3600);
    // Next UTC day: a new counter.
    await createProposal(profileInput(), budget, new Date("2026-11-30T00:00:01Z"));
    expect(proposalKeys()).toHaveLength(3);
  });

  it("PRP-01 — budget counter unavailable: refused when fail-closed (assist), allowed otherwise", async () => {
    rootKV.fail.add("incr");
    await expect(
      createProposal(profileInput(), { limit: 100, failClosed: true }, NOW)
    ).rejects.toMatchObject({ code: "budget_unavailable" });
    expect(proposalKeys()).toEqual([]);
    await createProposal(profileInput(), { limit: 100, failClosed: false }, NOW);
    expect(proposalKeys()).toHaveLength(1);
  });

  it("PRP-01 — the budget of a device: its own ceiling, else 100 for assist, none elsewhere; assist fails closed", async () => {
    expect(await proposalBudgetFor({ tokenId: "aaaa1111", access: "assist" })).toEqual({
      limit: 100,
      failClosed: true,
    });
    expect(await proposalBudgetFor({ tokenId: "aaaa1111", access: "memory" })).toEqual({
      limit: null,
      failClosed: false,
    });
    rootKV.map.set(
      "devices:aaaa1111",
      JSON.stringify({ label: "cos", createdAt: "2026-11-01T00:00:00Z", budgets: { proposals: 5 } })
    );
    expect(await proposalBudgetFor({ tokenId: "aaaa1111", access: "assist" })).toEqual({
      limit: 5,
      failClosed: true,
    });
    rootKV.fail.add("get");
    await expect(
      proposalBudgetFor({ tokenId: "aaaa1111", access: "assist" })
    ).rejects.toMatchObject({
      code: "budget_unavailable",
    });
    expect(await proposalBudgetFor({ tokenId: "aaaa1111", access: "full" })).toEqual({
      limit: null,
      failClosed: false,
    });
  });

  it("PRP-01 — immutability: deciding never changes the proposal; the decision is separate and written once", async () => {
    await saveProfile("work", "old");
    const p = await createProposal(profileInput("dev-a", { current: "old" }), NONE, NOW);
    const before = rootKV.map.get(`proposals:${p.id}`);
    const r = await decideProposal(
      p.id,
      { decision: "accept", payloadDigest: p.payloadDigest, base: p.base, editedText: "edited" },
      NOW
    );
    expect(r).toMatchObject({ ok: true, status: "accepted_edited" });
    expect(rootKV.map.get(`proposals:${p.id}`)).toBe(before);
    const entry = (await getProposalEntry(p.id))!;
    expect((entry.proposal as ProfileProposal).payload.text).toBe("I prefer short answers.");
    expect(entry.decision).toMatchObject({ status: "accepted_edited", appliedText: "edited" });
    expect(await getProfileContent("work")).toBe("edited");
    // A second decision is refused, the first one stays.
    expect(await decideProposal(p.id, { decision: "reject" }, NOW)).toMatchObject({
      ok: false,
      error: "already_decided",
    });
    expect((await getProposalEntry(p.id))!.decision!.status).toBe("accepted_edited");
    // No API changes a stored proposal.
    expect(Object.keys(proposals).filter((k) => /^(update|edit|set|patch)/i.test(k))).toEqual([]);
  });

  it("PRP-01 — retention: pending kept forever, decided 30 days (TTL + lazy sweep)", async () => {
    const old = new Date("2025-01-01T00:00:00Z");
    const pending = await createProposal(profileInput("dev-a"), NONE, old);
    const decided = await createProposal(profileInput("dev-a"), NONE, NOW);
    await decideProposal(decided.id, { decision: "reject" }, NOW);
    expect(rootKV.ttls.get(`proposals:${decided.id}`)).toBe(DECIDED_RETENTION_SECONDS);
    expect(rootKV.ttls.get(`proposals:${decided.id}:decision`)).toBe(DECIDED_RETENTION_SECONDS);
    expect(DECIDED_RETENTION_SECONDS).toBe(30 * 86_400);
    const in29 = await listProposalEntries(new Date(NOW.getTime() + 29 * 86_400_000));
    expect(in29.map((e) => e.proposal.id).sort()).toEqual([pending.id, decided.id].sort());
    const in31 = await listProposalEntries(new Date(NOW.getTime() + 31 * 86_400_000));
    expect(in31.map((e) => e.proposal.id)).toEqual([pending.id]);
    expect(rootKV.map.has(`proposals:${decided.id}`)).toBe(false);
    expect(rootKV.map.has(`proposals:${pending.id}`)).toBe(true);
  });
});

describe("PRP-04 — what is shown is what is applied", () => {
  it("PRP-04 — a different payload digest or base is refused and nothing is written", async () => {
    await saveProfile("work", "old");
    const p = await createProposal(profileInput("dev-a", { current: "old" }), NONE, NOW);
    for (const input of [
      { payloadDigest: "0".repeat(64), base: p.base },
      { payloadDigest: p.payloadDigest, base: "0".repeat(64) },
      { payloadDigest: undefined, base: undefined },
    ]) {
      expect(await decideProposal(p.id, { decision: "accept", ...input }, NOW)).toMatchObject({
        ok: false,
        error: "digest_mismatch",
      });
    }
    expect(await getProfileContent("work")).toBe("old");
    expect((await getProposalEntry(p.id))!.decision).toBeNull();
  });

  it("PRP-04 — the target changed since the proposal: conflict, nothing written, current version returned", async () => {
    await saveProfile("work", "old");
    const p = await createProposal(profileInput("dev-a", { current: "old" }), NONE, NOW);
    await saveProfile("work", "changed by the owner");
    const history = (await listProfileHistory("work")).length;
    const r = await decideProposal(
      p.id,
      { decision: "accept", payloadDigest: p.payloadDigest, base: p.base },
      NOW
    );
    expect(r).toMatchObject({ ok: false, error: "conflict" });
    if (!r.ok) expect(r.current?.text).toBe("changed by the owner");
    expect(await getProfileContent("work")).toBe("changed by the owner");
    expect(await listProfileHistory("work")).toHaveLength(history);
    expect((await getProposalEntry(p.id))!.decision).toBeNull();
    // Still decidable: rejecting works.
    expect(await decideProposal(p.id, { decision: "reject" }, NOW)).toMatchObject({ ok: true });
  });

  it("PRP-04 — accept applies the proposed text with the agent as author", async () => {
    await saveProfile("work", "old", { by: "Dashboard" });
    const p = await createProposal(profileInput("dev-a", { current: "old" }), NONE, NOW);
    const r = await decideProposal(
      p.id,
      { decision: "accept", payloadDigest: p.payloadDigest, base: p.base },
      NOW
    );
    expect(r).toMatchObject({ ok: true, status: "accepted" });
    expect(await getProfileContent("work")).toBe("I prefer short answers.");
    const meta = JSON.parse(contextKV.map.get("context:profile:work")!) as { by: string };
    expect(meta.by).toBe("Agent dev-a (proposal)");
  });

  it("PRP-04 — batch acceptance is refused for a profile and for a skill, nothing written", async () => {
    await saveProfile("work", "old");
    const prof = await createProposal(profileInput("dev-a", { current: "old" }), NONE, NOW);
    const skill = await createProposal(skillInput(), NONE, NOW);
    for (const p of [prof, skill]) {
      expect(
        await acceptBatch([{ id: p.id, payloadDigest: p.payloadDigest, base: p.base }], NOW)
      ).toMatchObject({ ok: false, error: "batch_not_allowed" });
    }
    expect(await getProfileContent("work")).toBe("old");
    expect((await getProposalEntry(prof.id))!.decision).toBeNull();
    expect((await getProposalEntry(skill.id))!.decision).toBeNull();
  });
});

describe("PRP-07 — processed-proposal rate", () => {
  it("PRP-07 — counts by state and the share processed", async () => {
    expect(proposalStats([]).processedRate).toBeNull();
    await saveProfile("work", "");
    const a = await createProposal(profileInput("dev-a"), NONE, NOW);
    const b = await createProposal(profileInput("dev-a"), NONE, NOW);
    await createProposal(profileInput("dev-a"), NONE, NOW);
    await createProposal(profileInput("dev-b"), NONE, NOW);
    await decideProposal(a.id, { decision: "reject" }, NOW);
    await decideProposal(
      b.id,
      { decision: "accept", payloadDigest: b.payloadDigest, base: b.base },
      NOW
    );
    expect(proposalStats(await listProposalEntries(NOW))).toEqual({
      total: 4,
      pending: 2,
      accepted: 1,
      acceptedEdited: 0,
      rejected: 1,
      processedRate: 0.5,
    });
  });
});
