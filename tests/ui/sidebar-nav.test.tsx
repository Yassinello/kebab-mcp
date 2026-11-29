/**
 * Redesign 2026-11: the dashboard shell follows the owner's other product.
 * Sidebar: Overview alone, then "Your hub" (Profile, Skills, Memory),
 * "Connections" (Connectors, Devices) and "Activity" (Logs); power-user
 * pages under "Advanced", pinned at the bottom. Top bar: Connect Claude,
 * help and the account chip (version and storage live in its panel).
 */
/// <reference lib="dom" />
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

let tab = "overview";
vi.mock("next/navigation", () => ({
  usePathname: () => "/config",
  useSearchParams: () => new URLSearchParams(tab === "overview" ? "" : `tab=${tab}`),
}));
vi.mock("@/../app/components/storage-mode-badge", () => ({
  StorageModeBadge: () => <span>KV</span>,
}));

import { AppShell, Sidebar, NAV_GROUPS, PRIMARY_NAV, ADVANCED_NAV } from "@/../app/sidebar";

beforeEach(() => {
  tab = "overview";
  localStorage.clear();
  // U1: the sidebar asks for the Inbox count; no server in these tests.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }) as unknown as Response)
  );
});
afterEach(() => cleanup());

describe("<Sidebar />", () => {
  it("groups the hub pages under small labels", () => {
    // UX audit 2026-11: Inbox right under Overview (it replaces Proposals);
    // Approvals became the Activity log.
    expect(NAV_GROUPS.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      [null, ["Overview", "Inbox"]],
      ["Your hub", ["Profile", "Skills", "Memory"]],
      ["Connections", ["Connectors", "Devices"]],
      ["Activity", ["Logs", "Activity"]],
    ]);
    expect(PRIMARY_NAV.map((i) => i.label)).toEqual([
      "Overview",
      "Inbox",
      "Profile",
      "Skills",
      "Memory",
      "Connectors",
      "Devices",
      "Logs",
      "Activity",
    ]);
    expect(ADVANCED_NAV.map((i) => i.label)).toEqual([
      "Tools",
      "Playground",
      "Health",
      "Storage",
      "Documentation",
      "Settings",
    ]);
    render(<Sidebar />);
    expect(screen.getByText("Personal AI hub")).toBeInTheDocument();
    const hub = screen.getByRole("list", { name: "Your hub" });
    expect(within(hub).getByRole("link", { name: "Profile" })).toHaveAttribute(
      "href",
      "/config?tab=profile"
    );
    expect(within(hub).getByRole("link", { name: "Memory" })).toHaveAttribute(
      "href",
      "/config?tab=memory"
    );
    // The brain proposal queue is part of the Inbox, first after Overview.
    expect(within(hub).queryByRole("link", { name: "Proposals" })).toBeNull();
    expect(screen.getByRole("link", { name: /^Inbox/ })).toHaveAttribute(
      "href",
      "/config?tab=inbox"
    );
    const connections = screen.getByRole("list", { name: "Connections" });
    expect(within(connections).getByRole("link", { name: "Devices" })).toHaveAttribute(
      "href",
      "/config?tab=devices"
    );
    expect(
      within(screen.getByRole("list", { name: "Activity" })).getByRole("link", { name: "Logs" })
    ).toBeInTheDocument();
    // AGT-07 / U3: the per-assistant Activity log sits with the activity pages.
    expect(
      within(screen.getByRole("list", { name: "Activity" })).getByRole("link", {
        name: "Activity",
      })
    ).toHaveAttribute("href", "/config?tab=activity");
  });

  it("highlights the new tab for the legacy ?tab=proposals and ?tab=approvals URLs", () => {
    tab = "proposals";
    const { unmount } = render(<Sidebar />);
    expect(screen.getByRole("link", { name: /^Inbox/ })).toHaveAttribute("aria-current", "page");
    unmount();
    tab = "approvals";
    render(<Sidebar />);
    expect(
      within(screen.getByRole("list", { name: "Activity" })).getByRole("link", {
        name: "Activity",
      })
    ).toHaveAttribute("aria-current", "page");
  });

  it("marks the current page with aria-current and the beige pill", () => {
    tab = "connectors";
    render(<Sidebar />);
    const current = screen.getByRole("link", { name: "Connectors" });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current.className).toContain("bg-bg-nav-active");
    expect(current.className).toContain("before:bg-accent");
    expect(screen.getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-current");
  });

  it("keeps Advanced collapsed by default and opens it on demand", () => {
    render(<Sidebar />);
    const toggle = screen.getByRole("button", { name: "Advanced" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Tools" })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const group = document.getElementById("sidebar-advanced")!;
    expect(within(group).getByRole("link", { name: "Settings" })).toBeInTheDocument();
    expect(localStorage.getItem("kebab.sidebar.advancedOpen")).toBe("1");
  });

  it("opens Advanced and marks the current page when it is an advanced page", () => {
    tab = "health";
    render(<Sidebar />);
    expect(screen.getByRole("button", { name: "Advanced" })).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    expect(screen.getByRole("link", { name: "Health" })).toHaveAttribute("aria-current", "page");
  });
});

describe("U1 — the Inbox count", () => {
  const summary = (total: number) =>
    vi.mocked(globalThis.fetch).mockImplementation(
      async () =>
        ({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ approvals: 1, proposals: total - 1, total }),
        }) as unknown as Response
    );

  beforeEach(() => {
    document.title = "Kebab House";
  });

  it("U1 — shows the pending count on the Inbox item and in the document title", async () => {
    summary(3);
    render(<Sidebar />);
    expect(await screen.findByTestId("nav-badge-inbox")).toHaveTextContent("3");
    expect(screen.getByRole("link", { name: "Inbox, 3 waiting" })).toBeInTheDocument();
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledWith(
      "/api/admin/inbox/summary",
      expect.objectContaining({ credentials: "include" })
    );
    await waitFor(() => expect(document.title).toBe("(3) Kebab House"));
  });

  it("U1 — refreshes on window focus and every 60 s; no badge and a plain title at 0", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      summary(2);
      render(<Sidebar />);
      expect(await screen.findByTestId("nav-badge-inbox")).toHaveTextContent("2");
      summary(1);
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(screen.getByTestId("nav-badge-inbox")).toHaveTextContent("1"));
      expect(document.title).toBe("(1) Kebab House");
      summary(0);
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      await waitFor(() => expect(screen.queryByTestId("nav-badge-inbox")).toBeNull());
      expect(document.title).toBe("Kebab House");
    } finally {
      vi.useRealTimers();
    }
  });

  it("U1 — no request in setup mode", () => {
    vi.mocked(globalThis.fetch).mockClear();
    render(<Sidebar setupMode />);
    expect(vi.mocked(globalThis.fetch)).not.toHaveBeenCalled();
  });
});

describe("<AppShell /> top bar", () => {
  const renderShell = () =>
    render(
      <AppShell
        title="Connectors"
        subtitle="Your services."
        displayName="Sam Rivera"
        mcpUrl="https://house.example/api/mcp"
      >
        <p>page body</p>
      </AppShell>
    );

  it("renders the page header inside the panel", () => {
    renderShell();
    expect(screen.getByRole("heading", { level: 1, name: "Connectors" })).toBeInTheDocument();
    expect(screen.getByText("Your services.")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent("page body");
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
  });

  it("opens the Connect Claude card in a dialog and closes it with Escape", () => {
    renderShell();
    const open = screen.getByRole("button", { name: "Connect Claude" });
    expect(screen.queryByRole("dialog")).toBeNull();
    open.focus();
    fireEvent.click(open);
    const dialog = screen.getByRole("dialog", { name: "Connect Claude" });
    expect(dialog).toHaveTextContent("https://house.example/api/mcp");
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).toHaveFocus();
  });

  it("links the help icon to the documentation", () => {
    renderShell();
    expect(screen.getByRole("link", { name: "Documentation" })).toHaveAttribute(
      "href",
      "/config?tab=documentation"
    );
  });

  it("shows the account chip; its panel holds the version, storage and links", () => {
    renderShell();
    const chip = screen.getByRole("button", { name: /Sam Rivera, account menu/ });
    expect(within(chip).getByText("SR")).toBeInTheDocument();
    expect(chip).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(chip.getAttribute("aria-controls")!)!;
    expect(panel).toHaveTextContent(/v\d+\.\d+\.\d+/);
    expect(panel).toHaveTextContent("KV");
    expect(within(panel).getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/config?tab=settings"
    );
    expect(within(panel).getByRole("link", { name: /GitHub repository/ })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(chip).toHaveAttribute("aria-expanded", "false");
  });

  it("toggles the sidebar on phones with the menu button", () => {
    renderShell();
    const menu = screen.getByRole("button", { name: "Open menu" });
    const sidebar = document.getElementById("sidebar")!;
    expect(sidebar.className).toMatch(/(^|\s)hidden(\s|$)/);
    fireEvent.click(menu);
    expect(screen.getByRole("button", { name: "Close menu" })).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    expect(sidebar.className).not.toMatch(/(^|\s)hidden(\s|$)/);
  });
});
