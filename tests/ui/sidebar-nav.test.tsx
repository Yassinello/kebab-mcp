/**
 * Redesign 2026-11 ("cockpit"): no top bar on desktop, one full-height
 * sidebar — Overview, Inbox, Activity; "Your brain" (About you, Skills,
 * Memory, Connectors); "Access" (Profiles, AI clients); pinned at the
 * bottom Help & docs (the site, new tab), Settings and the owner menu
 * (Appearance, Sign out). Phones: a slim bar with the menu button (Inbox
 * count on it) and the logo; the menu opens the same sidebar as a drawer.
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
  it("groups the entries under small-caps labels, Help and Settings pinned at the bottom", () => {
    expect(NAV_GROUPS.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      [null, ["Overview", "Inbox", "Activity"]],
      ["Your brain", ["About you", "Skills", "Memory", "Connectors"]],
      ["Access", ["Profiles", "AI clients"]],
    ]);
    expect(ALL_NAV.map((i) => i.label)).toEqual([
      "Overview",
      "Inbox",
      "Activity",
      "About you",
      "Skills",
      "Memory",
      "Connectors",
      "Profiles",
      "AI clients",
      "Help & docs",
      "Settings",
    ]);
    expect(PRIMARY_NAV).toHaveLength(9);
    render(<Sidebar displayName="Sam Rivera" />);
    const nav = screen.getByRole("navigation", { name: "Dashboard" });
    expect(within(nav).getAllByRole("link")).toHaveLength(11);
    for (const gone of [
      "Logs",
      "Tools",
      "Playground",
      "Health",
      "Storage",
      "Documentation",
      "Devices",
    ]) {
      expect(within(nav).queryByRole("link", { name: gone })).toBeNull();
    }
    // Top: the logo and the name only (no Connect button, no subtitle).
    expect(screen.getByRole("link", { name: "Doggybrain" })).toHaveAttribute("href", "/config");
    expect(screen.queryByText("Personal AI hub")).toBeNull();
    expect(screen.queryByRole("link", { name: /^Connect an/ })).toBeNull();
    const brain = screen.getByRole("list", { name: "Your brain" });
    expect(within(brain).getByRole("link", { name: "About you" })).toHaveAttribute(
      "href",
      "/config?tab=profile"
    );
    expect(within(brain).getByRole("link", { name: "Connectors" })).toHaveAttribute(
      "href",
      "/config?tab=connectors"
    );
    expect(screen.getByRole("link", { name: /^Inbox/ })).toHaveAttribute(
      "href",
      "/config?tab=inbox"
    );
    // "Devices" is shown as "AI clients"; the URL keeps working.
    const access = screen.getByRole("list", { name: "Access" });
    expect(within(access).getByRole("link", { name: "Profiles" })).toHaveAttribute(
      "href",
      "/config?tab=profiles"
    );
    expect(within(access).getByRole("link", { name: "AI clients" })).toHaveAttribute(
      "href",
      "/config?tab=devices"
    );
    expect(within(nav).getByRole("link", { name: "Activity" })).toHaveAttribute(
      "href",
      "/config?tab=activity"
    );
    // Pinned at the bottom: Help & docs (the site, new tab), then Settings.
    const links = within(nav).getAllByRole("link");
    const help = links[links.length - 2]!;
    expect(help).toHaveAccessibleName(/^Help & docs ?\(opens in a new tab\)$/);
    expect(help).toHaveAttribute("href", "https://doggybrain.ai/how-it-works");
    expect(help).toHaveAttribute("target", "_blank");
    expect(links[links.length - 1]).toHaveAccessibleName("Settings");
    expect(links[links.length - 1]).toHaveAttribute("href", "/config?tab=settings");
    // Then the owner block, outside the navigation.
    expect(screen.getByRole("button", { name: /Sam Rivera, account menu/ })).toBeInTheDocument();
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

  it("marks the current page with aria-current, the orange tint and the bar", () => {
    tab = "connectors";
    render(<Sidebar />);
    const current = screen.getByRole("link", { name: "Connectors" });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current.className).toContain("bg-accent-soft");
    expect(current.className).toContain("before:bg-accent");
    expect(screen.getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-current");
  });

  it("the phone drawer shows the same entries", () => {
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
        .map((l) => l.textContent?.replace(" (opens in a new tab)", ""))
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
    // "Take your brain to go": the old About you → Your data sub-tab.
    expect(legacyConfigRedirect({ tab: "profile", sub: "data" })).toBe(
      "/config?tab=settings&section=data"
    );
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
    document.title = "Doggybrain";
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
    await waitFor(() => expect(document.title).toBe("(3) Doggybrain"));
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
      expect(document.title).toBe("(1) Doggybrain");
      summary(0);
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      await waitFor(() => expect(screen.queryByTestId("nav-badge-inbox")).toBeNull());
      expect(document.title).toBe("Doggybrain");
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

describe("<AppShell /> — no top bar on desktop, the owner menu, the phone drawer", () => {
  const renderShell = (actions?: React.ReactNode) =>
    render(
      <AppShell
        title="Connectors"
        subtitle="Your services."
        displayName="Sam Rivera"
        actions={actions}
      >
        <p>page body</p>
      </AppShell>
    );

  it("renders the page header (and its primary action) inside the main area", () => {
    renderShell(<a href="/config?tab=devices&connect=1">Connect an AI client</a>);
    expect(screen.getByRole("heading", { level: 1, name: "Connectors" })).toBeInTheDocument();
    expect(screen.getByText("Your services.")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent("page body");
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "Connect an AI client" })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
  });

  it("has no top-right header items any more (connect, help icon, account chip)", () => {
    renderShell();
    expect(screen.queryByRole("link", { name: "Connect an AI client" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Help and documentation" })).toBeNull();
    // The only banner is the phone bar (hidden on desktop by CSS).
    const banner = screen.getByRole("banner");
    expect(banner.className).toContain("md:hidden");
  });

  it("the owner menu holds Appearance, the version, storage and Sign out", async () => {
    renderShell();
    const chip = screen.getByRole("button", { name: /Sam Rivera, account menu/ });
    expect(within(chip).getByText("SR")).toBeInTheDocument();
    expect(chip).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(chip.getAttribute("aria-controls")!)!;
    expect(within(panel).getByRole("group", { name: "Appearance" })).toBeInTheDocument();
    for (const n of ["Light", "Dark", "System"]) {
      expect(within(panel).getByRole("radio", { name: n })).toBeInTheDocument();
    }
    expect(panel).toHaveTextContent(/v\d+\.\d+\.\d+/);
    expect(panel).toHaveTextContent("KV");
    expect(within(panel).getByRole("link", { name: /GitHub repository/ })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(chip).toHaveAttribute("aria-expanded", "false");
    expect(chip).toHaveFocus();
  });

  it("Sign out expires the admin cookie (POST /api/admin/sign-out), then goes to the sign-in page", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    vi.mocked(globalThis.fetch).mockImplementation(
      async () =>
        ({ ok: true, status: 200, json: async () => ({ ok: true }) }) as unknown as Response
    );
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: /Sam Rivera, account menu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/config"));
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledWith(
      "/api/admin/sign-out",
      expect.objectContaining({ method: "POST", credentials: "include" })
    );
  });

  it("a failed sign-out says so and stays", async () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: /Sam Rivera, account menu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not sign out");
  });

  it("phones: the menu button opens the sidebar as a drawer; Escape and the close button close it", () => {
    renderShell();
    const menu = screen.getByRole("button", { name: "Open menu" });
    const sidebar = document.getElementById("sidebar")!;
    expect(sidebar.className).toMatch(/(^|\s)hidden(\s|$)/);
    fireEvent.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    expect(sidebar.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(screen.getByRole("button", { name: "Close menu" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(sidebar.className).toMatch(/(^|\s)hidden(\s|$)/);
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(sidebar.className).toMatch(/(^|\s)hidden(\s|$)/);
    fireEvent.click(menu);
    fireEvent.click(screen.getByTestId("drawer-scrim"));
    expect(sidebar.className).toMatch(/(^|\s)hidden(\s|$)/);
  });

  it("phones: the Inbox count is on the menu button", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ approvals: 1, proposals: 1, total: 2 }),
        }) as unknown as Response
    );
    renderShell();
    expect(await screen.findByTestId("menu-badge-inbox")).toHaveTextContent("2");
    expect(
      screen.getByRole("button", { name: "Open menu, 2 waiting in Inbox" })
    ).toBeInTheDocument();
    // One request for the shell, not one per place the count shows.
    expect(
      vi.mocked(globalThis.fetch).mock.calls.filter((c) => c[0] === "/api/admin/inbox/summary")
    ).toHaveLength(1);
  });
});

describe("UX 2026-11: one page container on every tab", () => {
  it("every page sits in the same container with the same title block", () => {
    const pages = ["Overview", "Memory", "Settings", "AI clients"];
    const containers = pages.map((title) => {
      const { unmount } = render(
        <AppShell title={title} subtitle="One line.">
          <p>content</p>
        </AppShell>
      );
      const container = screen.getByTestId("page-container");
      const h1 = screen.getByRole("heading", { level: 1, name: title });
      expect(container).toContainElement(h1);
      expect(screen.getByTestId("page-title")).toBe(h1);
      const out = `${container.className} | ${container.parentElement!.className}`;
      unmount();
      return out;
    });
    expect(new Set(containers).size).toBe(1);
    // Fills the width next to the sidebar; a maximum width only from 2200px.
    expect(containers[0]).toContain("w-full");
    expect(containers[0]).not.toContain("mx-auto");
    expect(containers[0]).not.toMatch(/(^|\s)max-w-/);
    expect(containers[0]).toContain("min-[2200px]:max-w-");
    expect(containers[0]).toContain("md:px-10");
    expect(containers[0]).toContain("xl:px-14");
  });

  it("the dashboard page passes no width variant", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("app/config/page.tsx", "utf8");
    expect(src).not.toMatch(/\bwide=|\bnarrow=/);
  });
});
