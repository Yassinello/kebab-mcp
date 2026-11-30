/**
 * Review (PRF-12) — the one-line title of a brain proposal speaks of About
 * you and instructions, never of 'profile "default"'.
 */
import { describe, it, expect } from "vitest";
import { proposalTitle } from "@/core/proposal-text";

describe("proposalTitle", () => {
  it("the default document is About you", () => {
    expect(
      proposalTitle({
        target: { kind: "profile", profile: "default" },
        payload: { mode: "append" },
      })
    ).toBe("Add to About you");
    expect(
      proposalTitle({
        target: { kind: "profile", profile: "default" },
        payload: { mode: "replace" },
      })
    ).toBe("Rewrite About you");
  });

  it("another document is named as instructions", () => {
    expect(
      proposalTitle({
        target: { kind: "profile", profile: "cos-rules" },
        payload: { mode: "append" },
      })
    ).toBe('Add to the instructions "cos-rules"');
  });

  it("facts and skills keep their wording", () => {
    expect(proposalTitle({ target: { kind: "fact", subject: "Maria", replaces: null } })).toBe(
      'New fact on "Maria"'
    );
    expect(proposalTitle({ target: { kind: "fact", subject: "Maria", replaces: "f1" } })).toBe(
      'Update a fact on "Maria"'
    );
    expect(proposalTitle({ target: { kind: "skill", name: "prep", skillId: null } })).toBe(
      'New skill "prep"'
    );
    expect(proposalTitle({ target: { kind: "skill", name: "prep", skillId: "s1" } })).toBe(
      'New version of skill "prep"'
    );
  });
});
