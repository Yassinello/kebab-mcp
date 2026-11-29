/**
 * @vitest-environment jsdom
 */
import "./setup";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SettingsTab } from "../../app/config/tabs/settings";

// Mock next/navigation — SettingsTab uses useRouter and useSearchParams
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => "/config",
  useSearchParams: () => new URLSearchParams(),
}));

// Mock sub-components that would pull in too many deps
vi.mock("../../app/config/tabs/settings/mcp-install-panel", () => ({
  McpInstallPanel: () => <div data-testid="mcp-install-panel">install panel</div>,
}));

const mockConfig = {
  timezone: "Europe/Paris",
  locale: "fr-FR",
  displayName: "Test User",
  contextPath: "System/context.md",
};

function renderTab() {
  return render(
    <SettingsTab config={mockConfig} baseUrl="https://mymcp.example.com" hasAuthToken={true} />
  );
}

describe("SettingsTab", () => {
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

  it("renders the remaining sub-tabs; profile, devices and storage moved out", () => {
    renderTab();
    // Redesign 2026-11: the shared underline tabs (role="tab").
    expect(screen.getByRole("tab", { name: /user settings/i })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(screen.getByRole("tab", { name: /mcp install/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /advanced/i })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^devices$/i })).toBeNull();
    expect(screen.queryByRole("tab", { name: /^storage$/i })).toBeNull();
    expect(screen.queryByText(/Profile \(default\)/)).toBeNull();
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute(
      "href",
      "/config?tab=profile"
    );
  });

  it("U30 — every tab's aria-controls points at the panel that exists", () => {
    renderTab();
    for (const tab of screen.getAllByRole("tab")) {
      const id = tab.getAttribute("aria-controls");
      expect(id).toBeTruthy();
      expect(document.getElementById(id!)).not.toBeNull();
    }
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "settings-tab-user");
  });

  it("U29 — links inside the text are underlined, not told apart by colour only", () => {
    renderTab();
    for (const name of ["Profile", "Memory"]) {
      expect(screen.getByRole("link", { name }).className).toMatch(/(^|\s)underline(\s|$)/);
    }
  });
});
