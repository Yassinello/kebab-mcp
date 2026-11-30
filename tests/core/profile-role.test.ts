/**
 * Review (PRF-13) — the owner's name in the role line: displayName (not
 * "User"), else a name heading About you, else "the owner"; a leading "my "
 * of the role is dropped.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ displayName: "" as string | undefined, about: "" }));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ displayName: state.displayName }),
}));
vi.mock("@/core/profiles", () => ({
  DEFAULT_PROFILE: "default",
  getProfileContent: async (name: string) => (name === "default" ? state.about : null),
}));

import { nameFromHeading, profileRoleLine } from "@/core/profile-role";

const captain = { profileName: "Captain", profileRole: "chief of staff" };

beforeEach(() => {
  state.displayName = undefined;
  state.about = "";
});

describe("role line — the owner's name", () => {
  it("displayName first", async () => {
    state.displayName = "Ana";
    state.about = "# Yassine\n";
    expect(await profileRoleLine(captain)).toBe(
      `You work as Ana's chief of staff. Ana calls this role "Captain".`
    );
  });

  it("the first heading of About you when displayName is unset or 'User'", async () => {
    state.about = "Intro line\n\n# Yassine Benali\n\n## Role\nFounder";
    expect(await profileRoleLine(captain)).toBe(
      `You work as Yassine Benali's chief of staff. Yassine Benali calls this role "Captain".`
    );
    state.displayName = "User";
    expect(await profileRoleLine(captain)).toMatch(/^You work as Yassine Benali's/);
  });

  it("'the owner' when the heading is not a name", async () => {
    for (const about of [
      "# About me\n",
      "# Profile",
      "# My context",
      "# Role and projects of me",
      "no heading",
      "",
    ]) {
      state.about = about;
      expect(await profileRoleLine(captain), about).toBe(
        `You work as the owner's chief of staff. The owner calls this role "Captain".`
      );
    }
  });

  it("a leading 'my ' of the role is dropped", async () => {
    state.displayName = "Yassine";
    expect(
      await profileRoleLine({ profileName: "Captain", profileRole: "my chief of staff" })
    ).toBe(`You work as Yassine's chief of staff. Yassine calls this role "Captain".`);
    expect(await profileRoleLine({ profileName: "Captain", profileRole: "My  assistant" })).toBe(
      `You work as Yassine's assistant. Yassine calls this role "Captain".`
    );
    // "mystery shopper" is not "my " + something.
    expect(
      await profileRoleLine({ profileName: "Captain", profileRole: "mystery shopper" })
    ).toMatch(/Yassine's mystery shopper\./);
  });
});

describe("nameFromHeading", () => {
  it("1 to 3 capitalised words of letters", () => {
    expect(nameFromHeading("# Ana")).toBe("Ana");
    expect(nameFromHeading("# Jean-Luc O'Neil")).toBe("Jean-Luc O'Neil");
    expect(nameFromHeading("# Élodie Dupont")).toBe("Élodie Dupont");
    expect(nameFromHeading("---\ntitle: x\n---\n# Ana Lima")).toBe("Ana Lima");
    expect(nameFromHeading("# Ana Maria Lima Costa")).toBeNull();
    expect(nameFromHeading("# ana")).toBeNull();
    expect(nameFromHeading("# R2D2")).toBeNull();
    expect(nameFromHeading("## Ana")).toBeNull();
  });
});
