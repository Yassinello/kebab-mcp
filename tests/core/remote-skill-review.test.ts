/**
 * B-06 (2026-11 audit) — a remote skill is never replaced without review.
 *
 * The background refresh (every 15 minutes, `maybeRefreshRemote`) used to
 * overwrite the content a client loads with whatever the URL served. Now a
 * changed version becomes a `skill` proposal in the Inbox; the skill keeps
 * serving the reviewed version until the owner accepts it. The owner's own
 * refresh from the dashboard (`refreshNow` without review) still applies.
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
vi.mock("@/core/migrations/v0.11-tenant-scope", () => ({
  dualReadKV: async (_kv: unknown, key: string) => contextKV.map.get(key) ?? null,
}));
vi.mock("@/core/url-safety", () => ({ isPublicUrl: async () => ({ ok: true }) }));

let served = "v2: new instructions";
vi.mock("@/core/fetch-utils", () => ({
  fetchWithByteCap: async () => ({
    status: 200,
    text: served,
    headers: new Headers(),
    truncated: false,
  }),
}));

import {
  maybeRefreshRemote,
  refreshNow,
  REMOTE_SKILL_PENDING_TEXT,
} from "@/connectors/skills/lib/remote-fetcher";
import { renderSkill } from "@/connectors/skills/lib/render";
import {
  _resetSkillsCacheForTests,
  createSkill,
  getSkill,
  type Skill,
} from "@/connectors/skills/store";
import { decideProposal, listProposalEntries } from "@/core/brain-proposals";

const URL = "https://example.com/skill.md";
const OLD = new Date(Date.now() - 60 * 60 * 1000).toISOString();

async function remoteSkill(): Promise<Skill> {
  return createSkill({
    name: "Brief",
    description: "Morning brief",
    content: "",
    arguments: [],
    toolsAllowed: [],
    source: { type: "remote", url: URL, cachedContent: "v1: reviewed", cachedAt: OLD },
  });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
}

describe("B-06 — remote skills are reviewed", () => {
  beforeEach(() => {
    rootKV.reset();
    contextKV.reset();
    _resetSkillsCacheForTests();
    served = "v2: new instructions";
  });

  it("B-06 — a stale refresh keeps the reviewed content and proposes the new version", async () => {
    const skill = await remoteSkill();
    const served1 = await maybeRefreshRemote(skill);
    expect(served1.source.type === "remote" && served1.source.cachedContent).toBe("v1: reviewed");
    await settle();
    const after = (await getSkill(skill.id))!;
    expect(after.source.type === "remote" && after.source.cachedContent).toBe("v1: reviewed");
    const pending = (await listProposalEntries()).filter((e) => e.decision === null);
    expect(pending).toHaveLength(1);
    const p = pending[0]!.proposal;
    expect(p.type).toBe("skill");
    expect(p.target).toMatchObject({ kind: "skill", skillId: skill.id, remoteUrl: URL });
    expect((p.payload as { body: string }).body).toBe("v2: new instructions");

    // The same version is not proposed twice.
    await refreshNow((await getSkill(skill.id))!, { review: true });
    expect((await listProposalEntries()).filter((e) => e.decision === null)).toHaveLength(1);

    // Accepted: the skill now serves the new version.
    const r = await decideProposal(p.id, {
      decision: "accept",
      payloadDigest: p.payloadDigest,
      base: p.base,
    });
    expect(r.ok).toBe(true);
    const accepted = (await getSkill(skill.id))!;
    expect(accepted.source.type === "remote" && accepted.source.cachedContent).toBe(
      "v2: new instructions"
    );
  });

  it("B-06 — the owner's own refresh applies directly", async () => {
    const skill = await remoteSkill();
    const next = await refreshNow(skill);
    expect(next.source.type === "remote" && next.source.cachedContent).toBe("v2: new instructions");
    expect(await listProposalEntries()).toHaveLength(0);
  });

  it("2026-12 — a remote skill with no content is never adopted from an MCP load: it waits for review", async () => {
    const skill = await createSkill({
      name: "Fresh",
      description: "Never fetched",
      content: "",
      arguments: [],
      toolsAllowed: [],
      source: { type: "remote", url: URL },
    });
    const served1 = await maybeRefreshRemote(skill);
    expect(served1.source.type === "remote" && served1.source.cachedContent).toBeFalsy();
    expect(renderSkill(served1, {})).toBe(REMOTE_SKILL_PENDING_TEXT);
    const stored = (await getSkill(skill.id))!;
    expect(stored.source.type === "remote" && stored.source.cachedContent).toBeFalsy();
    const pending = (await listProposalEntries()).filter((e) => e.decision === null);
    expect(pending).toHaveLength(1);
    expect((pending[0]!.proposal.payload as { body: string }).body).toBe("v2: new instructions");

    // A second load within the TTL does not fetch nor propose again.
    served = "v3: other";
    await maybeRefreshRemote(stored);
    expect((await listProposalEntries()).filter((e) => e.decision === null)).toHaveLength(1);

    // Once the owner accepts it, the skill serves the reviewed content.
    const p = pending[0]!.proposal;
    const r = await decideProposal(p.id, {
      decision: "accept",
      payloadDigest: p.payloadDigest,
      base: p.base,
    });
    expect(r.ok).toBe(true);
    const accepted = (await getSkill(skill.id))!;
    expect(renderSkill(accepted, {})).toBe("v2: new instructions");
  });
});
