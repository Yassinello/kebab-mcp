/**
 * @vitest-environment jsdom
 */
/**
 * Audit 2026-11 (A1) — Devices tab: each device shows its access level.
 * UX audit 2026-11 (U7): the row shows it as a read-only badge; the level
 * is changed in the opened row, after a confirmation that says what the
 * device gains or loses. Profiles v3: only for a client with custom
 * settings (no profileId) — the others take their level from their profile.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DevicesTab } from "../../app/config/tabs/devices";
import { accessChangeEffects } from "../../app/config/tabs/device-access";

const devices = [
  {
    tokenId: "0a1b2c3d",
    label: "Claude",
    createdAt: "2026-11-01T00:00:00Z",
    lastSeenAt: null,
    connectors: null,
    skillTags: null,
    profile: null,
    kind: "oauth",
    access: "memory",
  },
];

describe("DevicesTab access level", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const body = init?.method === "POST" ? { ok: true } : { devices };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    });
  });

  it("U7 — the row shows the level read-only; a change needs the opened row and a confirmation", async () => {
    render(<DevicesTab />);
    expect(await screen.findByTestId("access-badge")).toHaveTextContent("Notes only");
    // No select in the row any more.
    expect(screen.queryByLabelText("What Claude can do")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show details for Claude" }));
    const select = screen.getByLabelText("Change to") as HTMLSelectElement;
    // Lot A3: the unattended assistant level is selectable.
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Choose a level…",
      "Read only",
      "Asks first",
      "Acts directly",
    ]);
    fireEvent.change(select, { target: { value: "full" } });
    fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
    const dialog = screen.getByRole("dialog", { name: /Raise Claude to “Acts directly”/ });
    expect(within(dialog).getByTestId("access-gains")).toHaveTextContent(
      "Use every tool of its connectors"
    );
    // Nothing is saved before the confirmation; Cancel saves nothing.
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([, i]) => i?.method === "POST")).toBe(
      false
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.change(select, { target: { value: "read" } });
    fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
    const lower = screen.getByRole("dialog", { name: /Lower Claude to “Read only”/ });
    expect(within(lower).getByTestId("access-loses")).toHaveTextContent(
      "Change your profile, notes and skills directly"
    );
    fireEvent.click(within(lower).getByRole("button", { name: "Change to Read only" }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([, init]) =>
              init?.method === "POST" &&
              JSON.parse(String(init.body)).action === "set-access" &&
              JSON.parse(String(init.body)).access === "read" &&
              JSON.parse(String(init.body)).tokenId === "0a1b2c3d"
          )
      ).toBe(true)
    );
  });

  it("U7 — what a level change adds and removes", () => {
    expect(accessChangeEffects("memory", "full")).toMatchObject({ raising: true, loses: [] });
    const toAssist = accessChangeEffects("full", "assist");
    expect(toAssist.raising).toBe(false);
    expect(toAssist.loses).toContain(
      "Use every tool of its connectors, including changes in your apps and web calls"
    );
    expect(toAssist.gains).toContain(
      "Propose changes to your profile, facts and skills (you decide in the Inbox)"
    );
  });

  it("lists each device as a row that opens in place", async () => {
    render(<DevicesTab />);
    expect(await screen.findByText("Claude")).toBeInTheDocument();
    // AI clients (2026-11): oauth kind, never used — "Signed in · Not used yet"
    // at first glance; the scope ("All connectors") is in the opened row.
    expect(screen.getByTestId("device-line")).toHaveTextContent("Signed in · Not used yet");
    // Profiles v3: a client without a profile sits under "Custom settings".
    expect(screen.getByText("Custom settings", { selector: "h3" })).toBeInTheDocument();
    expect(screen.getByTestId("device-profile")).toHaveTextContent("Custom settings");
    expect(screen.queryByText("All connectors")).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
    const chevron = screen.getByRole("button", { name: "Show details for Claude" });
    fireEvent.click(chevron);
    expect(screen.getAllByText(/^All connectors/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Hide details for Claude" })).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rotate" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revoke" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save scope" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByLabelText("New name for Claude")).toHaveValue("Claude");
  });

  it("U12 — a device without a name reads 'Unnamed device · <id4>', never its raw id", async () => {
    devices[0] = { ...devices[0]!, label: "unnamed" };
    render(<DevicesTab />);
    expect(await screen.findByText("Unnamed device · 0a1b")).toBeInTheDocument();
    expect(screen.queryByText("unnamed")).toBeNull();
    devices[0] = { ...devices[0]!, label: "Claude" };
  });
});
