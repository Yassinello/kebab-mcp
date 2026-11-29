/**
 * @vitest-environment jsdom
 */
/**
 * UX audit 2026-11 — Connectors:
 *   - U24: each row says what an unattended assistant can do with the
 *     connector ("Read only", "Writes need your approval", "Not available
 *     to assistants"), from GET /api/admin/connector-status, with a legend
 *     in the glossary's words;
 *   - U22: the row's status is the shared one, with the reason when a
 *     check failed ("Not working · token rejected").
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ConnectorsTab } from "../../app/config/tabs/connectors";
import type { ConnectorSummary } from "../../app/config/tabs";
import { ASSISTANT_CAPABILITY_GLOSSARY } from "../../app/components/glossary";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../app/config/tabs/api-connections-section", () => ({
  ApiConnectionsSection: () => null,
}));
vi.mock("../../app/config/pack-defs", () => ({
  PACKS: [],
  CredentialInput: () => null,
  normalizeGitHubRepo: (v: string) => v,
}));
vi.mock("@/core/markdown-lite", () => ({ renderMarkdown: (s: string) => s }));

function summary(id: string, label: string, enabled = true, reason = ""): ConnectorSummary {
  return {
    id,
    label,
    description: `${label} connector`,
    enabled,
    reason,
    toolCount: 3,
    requiredEnvVars: [],
    tools: [],
  };
}

const connectors = [
  summary("google", "Google Workspace"),
  summary("notion", "Notion"),
  summary("browser", "Browser"),
  summary("github", "GitHub"),
];

const status = {
  approvalMode: "link",
  connectors: [
    {
      id: "google",
      health: { state: "ok", checkedAt: 1 },
      assistant: { capability: "approval", listOnly: 2, ownFolder: false },
    },
    {
      id: "notion",
      health: { state: "ok" },
      assistant: { capability: "read", listOnly: 1, ownFolder: false },
    },
    {
      id: "browser",
      health: { state: "ok" },
      assistant: { capability: "none", listOnly: 4, ownFolder: false },
    },
    {
      id: "github",
      health: { state: "degraded", reason: "token_rejected", checkedAt: 2 },
      assistant: { capability: "read", listOnly: 0, ownFolder: false },
    },
  ],
};

beforeEach(() => {
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const url = String(input);
    const body = url.includes("/api/admin/connector-status")
      ? status
      : url.includes("/api/config/env")
        ? { ok: true, vars: {} }
        : { ok: true };
    return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
  });
});

function row(id: string): HTMLElement {
  return document.getElementById(`connector-${id}`) as HTMLElement;
}

describe("Connectors — what an assistant can do (U24)", () => {
  it("labels each row with the assistant capability", async () => {
    render(<ConnectorsTab connectors={connectors} />);
    await screen.findByTestId("assistant-legend");
    expect(within(row("google")).getByText("Writes need your approval")).toBeInTheDocument();
    expect(within(row("google")).getByText(/2 more tools only if you list them/)).toBeTruthy();
    expect(within(row("notion")).getByText("Read only")).toBeInTheDocument();
    expect(within(row("browser")).getByText("Not available to assistants")).toBeInTheDocument();
    expect(row("google").querySelector("[data-assistant]")?.getAttribute("data-assistant")).toBe(
      "approval"
    );
  });

  it("has a legend in the glossary's words", async () => {
    render(<ConnectorsTab connectors={connectors} />);
    const legend = await screen.findByTestId("assistant-legend");
    for (const k of ["read", "approval", "none"] as const) {
      expect(within(legend).getByText(ASSISTANT_CAPABILITY_GLOSSARY[k].label)).toBeTruthy();
      expect(within(legend).getByText(ASSISTANT_CAPABILITY_GLOSSARY[k].description)).toBeTruthy();
    }
  });

  it("shows no capability line until the server answers", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(
      async (input) =>
        ({
          ok: !String(input).includes("connector-status"),
          status: String(input).includes("connector-status") ? 503 : 200,
          json: () => Promise.resolve({ ok: true, vars: {} }),
        }) as unknown as Response
    );
    render(<ConnectorsTab connectors={connectors} />);
    await screen.findByText("Google Workspace");
    expect(screen.queryByTestId("assistant-legend")).toBeNull();
    expect(document.querySelector("[data-assistant]")).toBeNull();
    // The registry status still shows.
    expect(within(row("google")).getByText("Active")).toBeInTheDocument();
  });
});

describe("Connectors — one status with its reason (U22)", () => {
  it("says why a connector that is on does not work", async () => {
    render(<ConnectorsTab connectors={connectors} />);
    await screen.findByTestId("assistant-legend");
    expect(within(row("github")).getByText("Not working · token rejected")).toBeInTheDocument();
    expect(within(row("notion")).getByText("Active")).toBeInTheDocument();
  });

  it("a connector without credentials needs setup", async () => {
    render(
      <ConnectorsTab
        connectors={[summary("vault", "Obsidian Vault", false, "missing env vars: GITHUB_PAT")]}
      />
    );
    await screen.findByText("Obsidian Vault");
    expect(within(row("vault")).getByText("Needs setup")).toBeInTheDocument();
  });
});
