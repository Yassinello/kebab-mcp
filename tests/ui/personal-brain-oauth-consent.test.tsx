/**
 * @vitest-environment jsdom
 */
/**
 * Personal brain CDC §7.7 — non-regression of the OAuth consent page,
 * as profiles v3 redefines it (docs/specs/profiles-cdc.md §6.2): the
 * consent no longer picks a level; it preselects the `default` profile for
 * a new client, and an existing client starts from its own profile.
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
  profiles: [
    { id: "default", name: "Assistant", mode: "full" as const },
    { id: "notes", name: "Notes", mode: "memory" as const },
    { id: "reader", name: "Reader", mode: "read" as const },
  ],
};

const selected = () => (screen.getByLabelText("Profile") as HTMLSelectElement).value;

describe("personal brain §7.7 — OAuth consent (profiles v3)", () => {
  it("preselects the default profile for a new client; no level to pick", () => {
    render(<AuthorizeForm {...base} />);
    expect(selected()).toBe("default");
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });

  it.each(["notes", "reader", "default"])("an existing client on %s starts from it", (id) => {
    render(<AuthorizeForm {...base} existing={{ label: "Claude", profileId: id }} />);
    expect(selected()).toBe(id);
  });

  it("an existing client with custom settings (or a deleted profile) starts from default", () => {
    render(<AuthorizeForm {...base} existing={{ label: "Claude", profileId: "gone" }} />);
    expect(selected()).toBe("default");
  });
});
