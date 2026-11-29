/**
 * Lot D — what GET /api/config/skills tells the Skills tab:
 *   - SKX-04: which skills the MCP skills extension cannot serve, and why;
 *   - SKX-07: when each skill was last used.
 *
 * Admin auth is bypassed (covered elsewhere).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";

vi.mock("@/core/with-admin-auth", () => ({
  withAdminAuth: <F extends (...args: unknown[]) => unknown>(handler: F) => handler,
}));

import { resetKVStoreCache, getKVStore } from "@/core/kv-store";
import { isoWeek } from "@/core/usage";
import { createSkill, _resetSkillsCacheForTests } from "@/connectors/skills/store";
import * as route from "../../app/api/config/skills/route";

const GET = route.GET as unknown as () => Promise<Response>;

let tmpDir = "";
beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-skills-native-status-"));
  vi.stubEnv("MYMCP_KV_PATH", path.join(tmpDir, "kv.json"));
  vi.stubEnv("MYMCP_SKILLS_PATH", "");
  vi.stubEnv("KEBAB_SKILLS_PATH", "");
  resetKVStoreCache();
  _resetSkillsCacheForTests();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  resetKVStoreCache();
  _resetSkillsCacheForTests();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function seed(id: string) {
  return createSkill({
    id,
    name: id,
    description: `Do ${id}`,
    content: "Body.",
    source: { type: "inline" },
  });
}

describe("GET /api/config/skills — native status", () => {
  it("SKX-04 — flags the skills whose name breaks the Agent Skills rules, by id", async () => {
    await seed("meeting_prep");
    await seed("bad__name");
    await seed("_draft");
    const body = (await (await GET()).json()) as {
      ok: boolean;
      skills: { id: string }[];
      nativeIssues: Record<string, string>;
    };
    expect(body.ok).toBe(true);
    expect(body.skills.map((s) => s.id).sort()).toEqual(["_draft", "bad__name", "meeting_prep"]);
    expect(Object.keys(body.nativeIssues).sort()).toEqual(["_draft", "bad__name"]);
    expect(body.nativeIssues.bad__name).toContain('"bad--name" is not a valid Agent Skills name');
  });

  it("SKX-07 — returns the last use of each skill, by id", async () => {
    await seed("meeting_prep");
    await seed("weekly_review");
    // Usage is keyed by the skill's Agent Skills name.
    await getKVStore().set(
      `usage:${isoWeek()}:last:skill:meeting-prep`,
      "2026-11-27T10:00:00.000Z"
    );
    const body = (await (await GET()).json()) as { lastUsed: Record<string, string> };
    expect(body.lastUsed).toEqual({ meeting_prep: "2026-11-27T10:00:00.000Z" });
  });

  it("SKX-07 — answers with empty maps when there is nothing to report", async () => {
    await seed("meeting_prep");
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body.nativeIssues).toEqual({});
    expect(body.lastUsed).toEqual({});
  });
});
