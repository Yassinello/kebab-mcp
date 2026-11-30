/**
 * Simplification 2026-11 ("Il y a bcp d'options dans l'UI, ça fait limite
 * peur"): ten sidebar entries — Overview, Inbox, "Your brain" (About you,
 * Skills, Memory), "Connections" (Connectors, Profiles, AI clients), Activity, and
 * Settings pinned at the bottom. No Logs entry, no "Advanced" group: those
 * pages are sections of Settings. Top bar: one "Connect an AI client"
 * link (the AI clients chooser), help and the account chip.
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

import { AppShell, Sidebar, NAV_GROUPS, PRIMARY_NAV, ALL_NAV } from "@/../app/sidebar";
import { resolveTab, legacyConfigRedirect } from "@/../app/config/tab-aliases";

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
  it("has ten entries, grouped under small labels", () => {
    expect(NAV_GROUPS.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      [null, ["Overview", "Inbox"]],
      ["Your brain", ["About you", "Skills", "Memory"]],
      ["Connections", ["Connectors", "Profiles", "AI clients"]],
      [null, ["Activity"]],
    ]);
    expect(ALL_NAV.map((i) => i.label)).toEqual([
      "Overview",
      "Inbox",
      "About you",
      "Skills",
      "Memory",
      "Connectors",
      "Profiles",
      "AI clients",
      "Activity",
      "Settings",
    ]);
    expect(PRIMARY_NAV).toHaveLength(9);
    render(<Sidebar />);
    const nav = screen.getByRole("navigation", { name: "Dashboard" });
    expect(within(nav).getAllByRole("link")).toHaveLength(10);
    // No Logs entry and no Advanced group any more.
    expect(within(nav).queryByRole("link", { name: "Logs" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Advanced" })).toBeNull();
    for (const gone of ["Tools", "Playground", "Health", "Storage", "Documentation", "Devices"]) {
      expect(within(nav).queryByRole("link", { name: gone })).toBeNull();
    }
    expect(screen.getByText("Personal AI hub")).toBeInTheDocument();
    const brain = screen.getByRole("list", { name: "Your brain" });
    expect(within(brain).getByRole("link", { name: "About you" })).toHaveAttribute(
      "href",
      "/config?tab=profile"
    );
    expect(within(brain).getByRole("link", { name: "Memory" })).toHaveAttribute(
      "href",
      "/config?tab=memory"
    );
    expect(screen.getByRole("link", { name: /^Inbox/ })).toHaveAttribute(
      "href",
      "/config?tab=inbox"
    );
    // "Devices" is shown as "AI clients"; the URL keeps working.
    const connections = screen.getByRole("list", { name: "Connections" });
    expect(within(connections).getByRole("link", { name: "Profiles" })).toHaveAttribute(
      "href",
      "/config?tab=profiles"
    );
    expect(within(connections).getByRole("link", { name: "AI clients" })).toHaveAttribute(
      "href",
      "/config?tab=devices"
    );
    expect(within(nav).getByRole("link", { name: "Activity" })).toHaveAttribute(
      "href",
      "/config?tab=activity"
    );
    // Settings is last, pinned at the bottom.
    const links = within(nav).getAllByRole("link");
    expect(links[links.length - 1]).toHaveAccessibleName("Settings");
    expect(links[links.length - 1]).toHaveAttribute("href", "/config?tab=settings");
  });

  it("highlights the new page for the legacy ?tab=proposals and ?tab=approvals URLs", () => {
    tab = "proposals";
    const { unmount } = render(<Sidebar />);
    expect(screen.getByRole("link", { name: /^Inbox/ })).toHaveAttribute("aria-current", "page");
    unmount();
    tab = "approvals";
    render(<Sidebar />);
    expect(screen.getByRole("link", { name: "Activity" })).toHaveAttribute("aria-current", "page");
  });

  it("highlights AI clients for ?tab=clients and Settings for the pages it absorbed", () => {
    tab = "clients";
    const { unmount } = render(<Sidebar />);
    expect(screen.getByRole("link", { name: "AI clients" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    unmount();
    for (const old of ["tools", "playground", "health", "storage", "documentation", "logs"]) {
      tab = old;
      const r = render(<Sidebar />);
      expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
        "aria-current",
        "page"
      );
      r.unmount();
    }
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

  it("the phone drawer shows the same nine entries", () => {
    render(
      <AppShell title="Overview">
        <p>body</p>
      </AppShell>
    );
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const nav = screen.getByRole("navigation", { name: "Dashboard" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((l) => l.textContent)
    ).toEqual(ALL_NAV.map((i) => i.label));
  });
});

describe("tab aliases (old URLs keep working)", () => {
  it("resolves the legacy tab ids", () => {
    expect(resolveTab(undefined)).toBe("overview");
    expect(resolveTab("proposals")).toBe("inbox");
    expect(resolveTab("approvals")).toBe("activity");
    expect(resolveTab("clients")).toBe("devices");
    expect(resolveTab("devices")).toBe("devices");
    for (const old of ["tools", "custom-tools", "playground", "health", "storage", "logs"]) {
      expect(resolveTab(old)).toBe("settings");
    }
    expect(resolveTab("documentation")).toBe("settings");
  });

  it("redirects the pages Settings absorbed to their section", () => {
    expect(legacyConfigRedirect({ tab: "tools" })).toBe("/config?tab=settings&section=tools");
    expect(legacyConfigRedirect({ tab: "playground" })).toBe(
      "/config?tab=settings&section=playground"
    );
    expect(legacyConfigRedirect({ tab: "health" })).toBe("/config?tab=settings&section=health");
    expect(legacyConfigRedirect({ tab: "storage" })).toBe("/config?tab=settings&section=storage");
    expect(legacyConfigRedirect({ tab: "documentation" })).toBe(
      "/config?tab=settings&section=documentation"
    );
    // The technical logs are a sub-view of Health.
    expect(legacyConfigRedirect({ tab: "logs" })).toBe(
      "/config?tab=settings&section=health&sub=logs"
    );
    // Custom tools keep their editor deep link.
    expect(legacyConfigRedirect({ tab: "custom-tools", edit: "my_tool" })).toBe(
      "/config?tab=settings&section=tools&edit=my_tool&sub=custom"
    );
    expect(legacyConfigRedirect({ tab: "tools", sub: "custom" })).toBe(
      "/config?tab=settings&section=tools&sub=custom"
    );
    // C1.5 Settings sub-tab links.
    expect(legacyConfigRedirect({ tab: "settings", sub: "storage" })).toBe(
      "/config?tab=settings&section=storage"
    );
    expect(legacyConfigRedirect({ tab: "settings", sub: "devices" })).toBe("/config?tab=devices");
  });

  it("leaves canonical URLs alone", () => {
    for (const p of [
      {},
      { tab: "overview" },
      { tab: "settings" },
      { tab: "settings", section: "health" },
      { tab: "settings", sub: "advanced" },
      { tab: "devices", connect: "1" },
      { tab: "clients" },
      { tab: "proposals" },
    ]) {
      expect(legacyConfigRedirect(p)).toBeNull();
    }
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
      <AppShell title="Connectors" subtitle="Your services." displayName="Sam Rivera">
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

  it("one entry point to connect a client: the header links to the AI clients chooser", () => {
    renderShell();
    expect(screen.queryByRole("button", { name: "Connect Claude" })).toBeNull();
    expect(screen.getByRole("link", { name: "Connect an AI client" })).toHaveAttribute(
      "href",
      "/config?tab=devices&connect=1"
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("links the help icon to Settings → Documentation", () => {
    renderShell();
    expect(screen.getByRole("link", { name: "Help and documentation" })).toHaveAttribute(
      "href",
      "/config?tab=settings&section=documentation"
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
    expect(within(panel).getByRole("link", { name: "Storage" })).toHaveAttribute(
      "href",
      "/config?tab=settings&section=storage"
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
