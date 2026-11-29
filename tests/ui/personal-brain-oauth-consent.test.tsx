/**
 * @vitest-environment jsdom
 */
/**
 * Personal brain CDC §7.7 — non-regression of the OAuth consent page
 * (written BEFORE the `assist` level): "le consentement présélectionne
 * toujours memory", and an existing client starts from its own level.
 */
import "../components/setup";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AuthorizeForm } from "../../app/oauth/authorize/authorize-form";

const base = {
  query: "client_id=kc_x",
  clientName: "Claude",
  clientId: "kc_x",
  clientKind: "dcr",
  redirectTarget: "claude.ai",
  redirectIsApp: false,
  profiles: ["default"],
};

function checkedLevel(): string | undefined {
  return (screen.getAllByRole("radio") as HTMLInputElement[]).find((r) => r.checked)?.value;
}

describe("personal brain §7.7 — OAuth consent", () => {
  // §7.7 "le consentement présélectionne toujours memory" still holds. Lot
  // A3 made `assist` selectable (AGT-01, ASSIST_LEVEL_SELECTABLE), so the
  // list now has four levels: this test used to assert three.
  it("preselects memory for a new client and offers read, memory, assist and full", () => {
    render(<AuthorizeForm {...base} />);
    expect(checkedLevel()).toBe("memory");
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.value)).toEqual([
      "read",
      "memory",
      "assist",
      "full",
    ]);
  });

  it.each(["read", "memory", "full"] as const)(
    "an existing %s client starts from its own level",
    (access) => {
      render(
        <AuthorizeForm
          {...base}
          existing={{ label: "Claude", profile: null, skillTags: null, access }}
        />
      );
      expect(checkedLevel()).toBe(access);
    }
  );
});
