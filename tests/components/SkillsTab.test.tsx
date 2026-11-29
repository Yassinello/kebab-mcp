/**
 * @vitest-environment jsdom
 */
import "./setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SkillsTab } from "../../app/config/tabs/skills";

// Mock next/navigation — SkillsTab reads useRouter() + useSearchParams()
// (?edit=<id> deep link) and there is no app router mounted under jsdom.
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => "/config",
  useSearchParams: () => new URLSearchParams(),
}));

// Mock InfoTooltip to avoid transitive deps
vi.mock("../../app/config/tabs/settings/info-tooltip", () => ({
  InfoTooltip: () => <span data-testid="info-tooltip">?</span>,
}));

// Mock ImportSkillModal
vi.mock("../../app/config/tabs/skills-import-modal", () => ({
  ImportSkillModal: () => <div data-testid="import-modal">import modal</div>,
}));

describe("SkillsTab", () => {
  beforeEach(() => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ ok: true, skills: [] }),
    } as unknown as Response);
  });

  it("renders the New skill button", async () => {
    render(<SkillsTab />);

    await waitFor(() => {
      // The button specifically has the text; empty state also contains it in a <strong>
      expect(screen.getByRole("button", { name: /new skill/i })).toBeInTheDocument();
    });
  });

  // U25: one primary "New skill"; Compose, Import and From URL sit in "More".
  it("renders Import from URL in the More menu", async () => {
    render(<SkillsTab />);

    fireEvent.click(await screen.findByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: /import from url/i })).toBeInTheDocument();
  });

  it("renders the Agent Skills import (SKILL.md / zip) in the More menu", async () => {
    render(<SkillsTab />);

    fireEvent.click(await screen.findByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: /import skill\.md or zip/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Compose" })).toBeInTheDocument();
    // Only one primary action in the bar.
    expect(screen.queryByRole("button", { name: "Compose" })).toBeNull();
  });

  it("shows the 'use your skills in every AI client' guide", async () => {
    render(<SkillsTab />);

    fireEvent.click(await screen.findByRole("tab", { name: "Every AI client" }));
    await waitFor(() => {
      expect(screen.getByText(/use your skills in every ai client/i)).toBeInTheDocument();
    });
  });

  it("shows empty state when no skills exist", async () => {
    render(<SkillsTab />);

    await waitFor(() => {
      // The empty state paragraph contains this text among its child nodes
      const emptyState = screen.getByText(/no skills defined yet/i);
      expect(emptyState).toBeInTheDocument();
    });
  });

  it("renders skill cards when skills are returned", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          skills: [
            {
              id: "weekly",
              name: "weekly-status",
              description: "Draft a weekly status report",
              content: "template body",
              arguments: [],
              source: { type: "inline" },
              createdAt: "2026-01-01",
              updatedAt: "2026-01-01",
            },
          ],
        }),
    } as unknown as Response);

    render(<SkillsTab />);

    await waitFor(() => {
      expect(screen.getByText("weekly-status")).toBeInTheDocument();
      expect(screen.getByText("Draft a weekly status report")).toBeInTheDocument();
    });
    // Nothing to flag, never used: no badge, no "Used …".
    expect(screen.queryByText("Tools only")).toBeNull();
    expect(screen.queryByText(/^Used /)).toBeNull();
  });

  it("SKX-04 / SKX-07 — flags a skill the MCP skills extension cannot serve, and shows the last use", async () => {
    const skill = (id: string, name: string) => ({
      id,
      name,
      description: `Do ${name}`,
      content: "body",
      arguments: [],
      source: { type: "inline" },
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    });
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          skills: [skill("bad__name", "Bad name"), skill("meeting_prep", "Meeting prep")],
          nativeIssues: { bad__name: '"bad--name" is not a valid Agent Skills name' },
          lastUsed: { meeting_prep: new Date(Date.now() - 3 * 86_400_000).toISOString() },
        }),
    } as unknown as Response);

    render(<SkillsTab />);

    // SKX-04: one badge, on the invalid-name skill, explaining what still works.
    const badge = await screen.findByText("Tools only");
    expect(screen.getAllByText("Tools only")).toHaveLength(1);
    expect(badge.closest("li")).toHaveTextContent("Bad name");
    expect(badge).toHaveAttribute(
      "title",
      expect.stringContaining('"bad--name" is not a valid Agent Skills name')
    );
    expect(badge.getAttribute("title")).toContain("skill_load");
    // SKX-07: last use, on the skill that was used.
    const used = screen.getByText("Used 3d ago");
    expect(used.closest("li")).toHaveTextContent("Meeting prep");
    expect(screen.getAllByText(/^Used /)).toHaveLength(1);
  });

  it("shows a skill as a row; its chevron opens the details and history", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      const body = url.startsWith("/api/config/skill-versions")
        ? {
            ok: true,
            currentVersion: 2,
            versions: [
              {
                version: 1,
                savedAt: "2026-01-01",
                name: "w",
                description: "",
                contentPreview: "old",
              },
              {
                version: 2,
                savedAt: "2026-01-02",
                name: "w",
                description: "",
                contentPreview: "new",
              },
            ],
          }
        : url.startsWith("/api/config/skills")
          ? {
              ok: true,
              skills: [
                {
                  id: "weekly",
                  name: "weekly-status",
                  description: "Draft a weekly status report",
                  content: "body",
                  arguments: [],
                  source: { type: "inline" },
                  createdAt: "2026-01-01",
                  updatedAt: "2026-01-01",
                },
              ],
            }
          : { ok: true };
      return { ok: true, json: () => Promise.resolve(body) } as unknown as Response;
    });
    render(<SkillsTab />);
    expect(await screen.findByRole("tab", { name: /^Library/ })).toHaveTextContent("1");
    // U25: no "Live" pill on a live skill; only a state that needs attention gets one.
    expect(
      await screen.findByRole("button", { name: "Show details for weekly-status" })
    ).toBeTruthy();
    expect(screen.queryByText("Live")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show details for weekly-status" }));
    expect(await screen.findByText("Version history")).toBeInTheDocument();
    expect(screen.getByText("skill_weekly")).toBeInTheDocument();
    expect(await screen.findByText("old")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rollback" })).toBeInTheDocument();
  });

  it("lists ritual templates with an Install button that posts to the templates route", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, ...(init ? { init } : {}) });
      const body = url.startsWith("/api/config/skills/templates")
        ? init?.method === "POST"
          ? { ok: true, id: "morning_brief", action: "created" }
          : {
              ok: true,
              templates: [
                {
                  id: "remember",
                  name: "remember",
                  title: "Remember",
                  description: "Use when the user says remember this",
                  icon: "🧠",
                  tags: ["rituals"],
                  status: "installed",
                },
                {
                  id: "morning-brief",
                  name: "morning-brief",
                  title: "Morning brief",
                  description: "Use when the user starts their day",
                  icon: "☀️",
                  tags: ["rituals"],
                  status: "available",
                },
              ],
            }
        : { ok: true, skills: [] };
      return { ok: true, json: () => Promise.resolve(body) } as unknown as Response;
    });

    render(<SkillsTab />);

    fireEvent.click(await screen.findByRole("tab", { name: "Templates" }));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Templates" })).toBeInTheDocument();
    });
    expect(screen.getByText("Morning brief")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Installed remember" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Install morning-brief" }));
    await waitFor(() => {
      const install = calls.find(
        (c) => c.url === "/api/config/skills/templates" && c.init?.method === "POST"
      );
      expect(install).toBeDefined();
      expect(JSON.parse(String(install!.init!.body))).toEqual({ id: "morning-brief" });
    });
  });

  it("offers the Kebab House skill download with install steps (contract 3)", async () => {
    render(<SkillsTab />);

    fireEvent.click(await screen.findByRole("tab", { name: "Every AI client" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Download the Kebab House skill (.zip)" })
      ).toBeInTheDocument();
    });
    expect(screen.getByText("claude.ai and Claude Desktop:")).toBeInTheDocument();
    expect(screen.getByText("Claude Code:")).toBeInTheDocument();
    expect(screen.getByText("ChatGPT:")).toBeInTheDocument();
    expect(
      screen.getByText(/Download it again when you add, rename or remove many skills/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/master relay/i)).toBeNull();
  });
});
