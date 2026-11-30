/**
 * @vitest-environment jsdom
 *
 * Simplification 2026-11: Settings is one page with sections — General,
 * Storage, Health (with the technical logs), Documentation — and, behind
 * "Developer mode" (remembered per browser, off by default), Tools and
 * Playground. The old top-level tabs land on their section
 * (tab-aliases.ts; the redirects are tested in tests/ui/sidebar-nav).
 */
import "./setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { SettingsTab } from "../../app/config/tabs/settings";
import type { SettingsSection } from "../../app/config/tab-aliases";

const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  push: vi.fn(),
}));

// Mock next/navigation — SettingsTab uses useRouter and useSearchParams
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: nav.push,
    replace: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => "/config",
  useSearchParams: () => nav.params,
}));

// Mock sub-components that would pull in too many deps
vi.mock("../../app/config/tabs/settings/mcp-install-panel", () => ({
  McpInstallPanel: () => <div data-testid="mcp-install-panel">install panel</div>,
}));
vi.mock("../../app/config/tabs/settings/advanced-section", () => ({
  AdvancedSection: () => <div data-testid="advanced-section">backup and updates</div>,
}));
vi.mock("../../app/config/tabs/storage", () => ({
  StorageTab: () => <div data-testid="storage-section">storage body</div>,
}));
vi.mock("../../app/config/tabs/your-data-page", () => ({
  YourDataPage: ({ highlightImport }: { highlightImport?: boolean }) => (
    <div data-testid="data-section">{highlightImport ? "import" : "data"}</div>
  ),
}));
vi.mock("../../app/config/tabs/health", () => ({
  HealthTab: () => <div data-testid="health-section">health body</div>,
}));
vi.mock("../../app/config/tabs/logs", () => ({
  LogsTab: () => <div data-testid="logs-section">logs body</div>,
}));
vi.mock("../../app/config/tabs/documentation", () => ({
  DocumentationTab: ({ docs }: { docs: { title: string }[] }) => (
    <div data-testid="docs-section">{docs.map((d) => d.title).join(",")}</div>
  ),
}));
vi.mock("../../app/config/tabs/tools", () => ({
  ToolsTab: () => <div data-testid="tools-section">tools body</div>,
}));
vi.mock("../../app/config/tabs/playground", () => ({
  PlaygroundTab: () => <div data-testid="playground-section">playground body</div>,
}));

const mockConfig = {
  timezone: "Europe/Paris",
  locale: "fr-FR",
  displayName: "Test User",
  contextPath: "System/context.md",
};

const DEV_KEY = "kebab.settings.developerMode";

function renderTab(section?: SettingsSection) {
  return render(
    <SettingsTab
      {...(section ? { section } : {})}
      config={mockConfig}
      baseUrl="https://mymcp.example.com"
      hasAuthToken={true}
      docs={[{ slug: "faq", title: "FAQ", summary: "", content: "" }]}
    />
  );
}

const sectionNav = () => screen.getByRole("navigation", { name: "Settings sections" });
const navLabels = () =>
  within(sectionNav())
    .getAllByRole("link")
    .map((l) => l.textContent);

beforeEach(() => {
  nav.params = new URLSearchParams();
  nav.push.mockClear();
  localStorage.clear();
});

describe("SettingsTab — General", () => {
  it("renders user settings fields with plain labels and config values", () => {
    renderTab();

    // C1.5: plain labels, no env-var names on screen.
    expect(screen.getByLabelText("Your name")).toBeInTheDocument();
    expect(screen.getByLabelText("Time zone")).toBeInTheDocument();
    expect(screen.getByLabelText("Language and region")).toBeInTheDocument();
    expect(screen.queryByText("MYMCP_DISPLAY_NAME")).toBeNull();
    // …but the variable stays available as a hover hint for self-hosters.
    expect(screen.getByText("Your name").getAttribute("title")).toContain("MYMCP_DISPLAY_NAME");

    const inputs = screen.getAllByRole("textbox");
    const values = inputs.map((i) => (i as HTMLInputElement).value);
    expect(values).toContain("Test User");
    expect(values).toContain("Europe/Paris");
    expect(values).toContain("fr-FR");
  });

  it("shows the Save settings button", () => {
    renderTab();
    expect(screen.getByRole("button", { name: /save settings/i })).toBeInTheDocument();
  });

  it("folds the manual connection and the backup blocks; profile, devices and storage moved out", () => {
    renderTab();
    expect(screen.getByRole("heading", { level: 2, name: "General" })).toBeInTheDocument();
    const mcp = screen.getByRole("button", { name: /Connect a client by hand/ });
    const advanced = screen.getByRole("button", { name: /Backup, updates and diagnostics/ });
    expect(mcp).toHaveAttribute("aria-expanded", "false");
    expect(advanced).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("mcp-install-panel")).toBeNull();
    fireEvent.click(mcp);
    expect(mcp).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("mcp-install-panel")).toBeInTheDocument();
    expect(document.getElementById(mcp.getAttribute("aria-controls")!)).not.toBeNull();
    expect(screen.getByRole("link", { name: "AI clients → Connect" })).toHaveAttribute(
      "href",
      "/config?tab=devices&connect=1"
    );
    expect(screen.queryByText(/Profile \(default\)/)).toBeNull();
    expect(screen.getByRole("link", { name: "About you" })).toHaveAttribute(
      "href",
      "/config?tab=profile"
    );
  });

  it("the old ?sub=mcp and ?sub=advanced links open their block", () => {
    nav.params = new URLSearchParams("tab=settings&sub=advanced");
    const { unmount } = renderTab();
    expect(screen.getByTestId("advanced-section")).toBeInTheDocument();
    expect(screen.queryByTestId("mcp-install-panel")).toBeNull();
    unmount();
    nav.params = new URLSearchParams("tab=settings&sub=mcp");
    renderTab();
    expect(screen.getByTestId("mcp-install-panel")).toBeInTheDocument();
  });

  it("U29 — links inside the text are underlined, not told apart by colour only", () => {
    renderTab();
    for (const name of ["About you", "Memory"]) {
      expect(screen.getByRole("link", { name }).className).toMatch(/(^|\s)underline(\s|$)/);
    }
  });
});

describe("SettingsTab — sections", () => {
  it("lists General, Storage, Your data, Health and Documentation; developer sections are hidden", () => {
    renderTab();
    expect(navLabels()).toEqual(["General", "Storage", "Your data", "Health", "Documentation"]);
    expect(within(sectionNav()).getByRole("link", { name: "General" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(within(sectionNav()).getByRole("link", { name: "Health" })).toHaveAttribute(
      "href",
      "/config?tab=settings&section=health"
    );
    // Phones: the same sections in a select.
    const select = screen.getByLabelText("Section") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual([
      "general",
      "storage",
      "data",
      "health",
      "documentation",
    ]);
    fireEvent.change(select, { target: { value: "storage" } });
    expect(nav.push).toHaveBeenCalledWith("/config?tab=settings&section=storage");
  });

  it("Your data: Take your brain to go / Bring your brain (?import=1 opens the import)", async () => {
    nav.params = new URLSearchParams("tab=settings&section=data&import=1");
    renderTab("data");
    expect(screen.getByRole("heading", { level: 2, name: "Your data" })).toBeInTheDocument();
    expect(await screen.findByTestId("data-section")).toHaveTextContent("import");
  });

  it("renders the section given by ?section=", async () => {
    const { unmount } = renderTab("storage");
    expect(screen.getByRole("heading", { level: 2, name: "Storage" })).toBeInTheDocument();
    expect(await screen.findByTestId("storage-section")).toBeInTheDocument();
    expect(screen.queryByLabelText("Your name")).toBeNull();
    unmount();

    renderTab("documentation");
    expect(await screen.findByTestId("docs-section")).toHaveTextContent("FAQ");
    expect(screen.getByRole("link", { name: /GitHub repository/ })).toHaveAttribute(
      "href",
      "https://github.com/Yassinello/doggybrain"
    );
  });

  it("Health holds the status and the technical logs (the old Logs page)", async () => {
    const { unmount } = renderTab("health");
    expect(await screen.findByTestId("health-section")).toBeInTheDocument();
    const logsTab = screen.getByRole("tab", { name: "Technical logs" });
    fireEvent.click(logsTab);
    expect(logsTab).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByTestId("logs-section")).toBeInTheDocument();
    unmount();

    // ?tab=logs redirects to ?tab=settings&section=health&sub=logs.
    nav.params = new URLSearchParams("tab=settings&section=health&sub=logs");
    renderTab("health");
    expect(screen.getByRole("tab", { name: "Technical logs" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(await screen.findByTestId("logs-section")).toBeInTheDocument();
  });
});

describe("SettingsTab — developer mode", () => {
  it("is off by default and reveals Tools and Playground when turned on, remembered per browser", () => {
    renderTab();
    const toggle = screen.getByRole("switch", { name: "Developer mode" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(within(sectionNav()).queryByRole("link", { name: "Tools" })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(localStorage.getItem(DEV_KEY)).toBe("1");
    expect(navLabels()).toEqual([
      "General",
      "Storage",
      "Your data",
      "Health",
      "Documentation",
      "Tools",
      "Playground",
    ]);
    expect(within(sectionNav()).getByRole("link", { name: "Playground" })).toHaveAttribute(
      "href",
      "/config?tab=settings&section=playground"
    );

    fireEvent.click(toggle);
    expect(localStorage.getItem(DEV_KEY)).toBe("0");
    expect(within(sectionNav()).queryByRole("link", { name: "Tools" })).toBeNull();
  });

  it("restores the saved choice", () => {
    localStorage.setItem(DEV_KEY, "1");
    renderTab();
    expect(screen.getByRole("switch", { name: "Developer mode" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(within(sectionNav()).getByRole("link", { name: "Tools" })).toBeInTheDocument();
  });

  it("still works when localStorage is unavailable", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      renderTab();
      const toggle = screen.getByRole("switch", { name: "Developer mode" });
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-checked", "true");
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it("an old ?tab=tools or ?tab=playground link opens its section even with developer mode off", async () => {
    const { unmount } = renderTab("tools");
    expect(screen.getByRole("heading", { level: 2, name: "Tools" })).toBeInTheDocument();
    expect(await screen.findByTestId("tools-section")).toBeInTheDocument();
    expect(within(sectionNav()).getByRole("link", { name: "Tools" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(localStorage.getItem(DEV_KEY)).toBeNull();
    unmount();

    renderTab("playground");
    expect(await screen.findByTestId("playground-section")).toBeInTheDocument();
    // Turning developer mode off from a developer section goes back to General.
    const toggle = screen.getByRole("switch", { name: "Developer mode" });
    // Shown as on, since a developer section is open.
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(localStorage.getItem(DEV_KEY)).toBe("0");
    expect(nav.push).toHaveBeenCalledWith("/config?tab=settings&section=general");
  });
});
