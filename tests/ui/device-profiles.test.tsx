/**
 * @vitest-environment jsdom
 */
/**
 * PRP-06 — Devices tab: the owner picks and orders the profiles a device is
 * served (composed profiles), saved with the scope.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DevicesTab } from "../../app/config/tabs/devices";

const devices = [
  {
    tokenId: "0a1b2c3d",
    label: "Claude",
    createdAt: "2026-11-01T00:00:00Z",
    lastSeenAt: null,
    connectors: null,
    skillTags: null,
    profile: null,
    profiles: ["work"],
    kind: "token",
    access: "memory",
  },
];

function posts(): Record<string, unknown>[] {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
    const body =
      init?.method === "POST"
        ? { ok: true }
        : String(url).includes("/api/config/profiles")
          ? { profiles: [{ name: "default" }, { name: "perso" }, { name: "work" }] }
          : { devices };
    return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
  });
});

describe("PRP-06 — Devices tab composed profiles", () => {
  it("PRP-06 — shows the list on the row, adds, reorders, removes, and saves the order", async () => {
    render(<DevicesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Claude" }));
    expect(screen.getByText(/profiles: work/)).toBeInTheDocument();
    const list = await screen.findByRole("list", { name: "Composed profiles (in order)" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual([expect.stringContaining("work")]);
    const add = await screen.findByLabelText("Add a profile");
    await waitFor(() =>
      expect([...(add as HTMLSelectElement).options].map((o) => o.value)).toContain("perso")
    );
    fireEvent.change(add, { target: { value: "perso" } });
    fireEvent.change(screen.getByLabelText("Add a profile"), { target: { value: "default" } });
    fireEvent.click(screen.getByRole("button", { name: "Move perso up" }));
    const items = within(screen.getByRole("list", { name: "Composed profiles (in order)" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent ?? "");
    expect(items[0]).toContain("perso");
    expect(items[1]).toContain("work");
    expect(items[2]).toContain("default");
    fireEvent.click(screen.getByRole("button", { name: "Remove default" }));
    fireEvent.click(screen.getByRole("button", { name: "Save scope" }));
    await waitFor(() =>
      expect(posts().find((b) => b.action === "set-profiles")).toEqual({
        action: "set-profiles",
        tokenId: "0a1b2c3d",
        profiles: ["perso", "work"],
      })
    );
  });

  it("PRP-06 — removing every profile clears the list (null)", async () => {
    render(<DevicesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Claude" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove work" }));
    expect(screen.getByText(/None: the single profile above is served/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save scope" }));
    await waitFor(() =>
      expect(posts().find((b) => b.action === "set-profiles")).toMatchObject({ profiles: null })
    );
  });
});
