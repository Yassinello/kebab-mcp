/**
 * Review — the one-line summary of a profile's card (profiles list API).
 */
import { describe, it, expect } from "vitest";
import { profileSummaryLine } from "@/core/brain-profiles-admin";
import { isCustomGrid, synthesizedDefaultProfile, type BrainProfile } from "@/core/brain-profiles";

const base = (over: Partial<BrainProfile> = {}): BrainProfile => ({
  ...synthesizedDefaultProfile(),
  ...over,
});

describe("profileSummaryLine", () => {
  it("nothing changed: As its mode", () => {
    expect(profileSummaryLine(base())).toBe("As its mode");
  });

  it("counts approvals, blocks, allows, groups, apps and a tool list", () => {
    expect(profileSummaryLine(base({ rules: { a: "approval", b: "blocked" } }))).toBe(
      "Asks before 1 tool · 1 blocked"
    );
    expect(
      profileSummaryLine(
        base({
          rules: { a: "approval", b: "approval", c: "allow" },
          groupRules: { "google:write": "blocked" },
          connectors: ["vault"],
          tools: ["vault_read", "vault_list"],
        })
      )
    ).toBe(
      "Asks before 2 tools · 1 group blocked · 1 always allowed · Only 1 app · A list of 2 tools"
    );
  });

  it("the rules a mode starts with are not counted, nor Custom", () => {
    const seed = { gmail_draft: "allow", save_article: "blocked" } as const;
    const p = base({ mode: "assist", rules: { ...seed } });
    expect(profileSummaryLine(p, seed)).toBe("As its mode");
    expect(isCustomGrid(p, seed)).toBe(false);
    const edited = base({ mode: "assist", rules: { ...seed, vault_write: "blocked" } });
    expect(profileSummaryLine(edited, seed)).toBe("1 blocked");
    expect(isCustomGrid(edited, seed)).toBe(true);
    // A group rule or a tool list is Custom.
    expect(isCustomGrid(base({ groupRules: { "google:read": "allow" } }))).toBe(true);
    expect(isCustomGrid(base({ tools: [] }))).toBe(true);
  });
});
