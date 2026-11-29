/**
 * @vitest-environment jsdom
 */
/**
 * UX audit 2026-11 (U20, Chantier 3) — the Overview starts with one card per
 * unattended assistant: its state (active / idle / suspended / expired),
 * last call, today's actions by outcome, what it waits for (a link to the
 * Inbox when it exists, else Approvals / Proposals) and today's budget.
 * Without any assistant: one sentence and "Create a chief of staff", which
 * opens the creation flow.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { OverviewTab } from "../../app/config/tabs/overview";
import {
  parseAssistants,
  todayLine,
  waitingHref,
} from "../../app/config/tabs/overview/assistant-state";

const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function assistant(over: Record<string, unknown> = {}) {
  return {
    id: "dev_cos",
    name: "Chief of staff",
    state: "active",
    lastCallAt: iso(5 * 60_000),
    today: { reads: 12, done: 3, proposed: 2, asked: 1, refused: 0, failed: 0 },
    waiting: { approvals: 1, proposals: 2 },
    budget: [
      { kind: "outbound", used: 1, limit: 30 },
      { kind: "proposals", used: 2, limit: 100 },
      { kind: "external", used: 0, limit: 100 },
      { kind: "egress", used: 0, limit: 200 },
      { kind: "vaultWrites", used: 4, limit: 500 },
    ],
    ...over,
  };
}

let assistants: unknown[] = [];
let inboxStatus = 404;

beforeEach(() => {
  assistants = [];
  inboxStatus = 404;
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const url = String(input);
    const reply = (status: number, body: unknown) =>
      ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as unknown as Response;
    if (url.includes("/api/admin/assistants")) return reply(200, { assistants, errors: [] });
    if (url.includes("/api/admin/inbox/summary"))
      return reply(inboxStatus, { approvals: 1, proposals: 2, total: 3 });
    if (url.includes("/api/admin/connector-status")) return reply(200, { connectors: [] });
    if (url.includes("/api/config/hub")) {
      return reply(200, {
        clients: { connected: 1, devices: 1, oauth: 0, lastActivity: null, list: [], seen: [] },
        setup: { step: "done", updatedAt: null },
        kebabSkillAddedAt: "2026-11-01T00:00:00Z",
        profile: null,
        skills: { count: 2, rituals: { installed: 1, total: 5 } },
        notes: { count: 9, backend: "kv" },
        facts: { count: 4 },
        week: {
          profile: { count: 1, by: ["Chief of staff"] },
          facts: { count: 2, by: ["Chief of staff"] },
          skills: { count: 0, by: [] },
          notes: { count: 3, by: ["Chief of staff", "Unnamed device · a0a8"] },
        },
        errors: [],
      });
    }
    return reply(200, {});
  });
});

describe("assistant-state", () => {
  it("summarizes today's actions, skipping outcomes that did not happen", () => {
    expect(todayLine({ reads: 0, done: 0, proposed: 0, asked: 0, refused: 0, failed: 0 })).toBe(
      "Nothing yet today"
    );
    expect(todayLine({ reads: 1, done: 2, proposed: 0, asked: 1, refused: 0, failed: 1 })).toBe(
      "1 read · 2 done · 1 waiting for your approval · 1 failed"
    );
  });

  it("links what it waits for to the Inbox when it exists, else to the old tabs", () => {
    const [a] = parseAssistants({ assistants: [assistant()] });
    expect(waitingHref(a!, true)).toBe("/config?tab=inbox");
    expect(waitingHref(a!, false)).toBe("/config?tab=approvals");
    const [p] = parseAssistants({
      assistants: [assistant({ waiting: { approvals: 0, proposals: 2 } })],
    });
    expect(waitingHref(p!, false)).toBe("/config?tab=proposals");
  });

  it("parses partial bodies without throwing", () => {
    expect(parseAssistants(null)).toEqual([]);
    expect(parseAssistants({ assistants: [{ id: "x" }] })).toEqual([]);
    const [a] = parseAssistants({ assistants: [{ id: "x", name: "X", state: "weird" }] });
    expect(a?.state).toBe("idle");
    expect(a?.today.reads).toBe(0);
  });
});

describe("<OverviewTab /> — assistant cards", () => {
  it("an active assistant: state, last call, today, what it waits for, budget", async () => {
    assistants = [assistant()];
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const card = await screen.findByTestId("assistant-card");
    expect(card).toHaveAttribute("data-state", "active");
    expect(within(card).getByRole("heading", { name: "Chief of staff" })).toBeTruthy();
    expect(within(card).getByText("Active")).toBeTruthy();
    expect(within(card).getByText(/Last call 5m ago/)).toBeTruthy();
    expect(
      within(card).getByText("12 reads · 3 done · 2 proposed · 1 waiting for your approval")
    ).toBeTruthy();
    expect(within(card).getByText("Waits for you: 1 approval, 2 proposals")).toBeTruthy();
    // No Inbox on this version: the link degrades to Approvals.
    expect(within(card).getByRole("link", { name: /Review/ })).toHaveAttribute(
      "href",
      "/config?tab=approvals"
    );
    expect(card.querySelector('[data-budget="outbound"]')?.textContent).toContain("1/30");
    expect(within(card).getByText("Sends or invites")).toBeTruthy();
  });

  it("links to the Inbox once its summary answers", async () => {
    inboxStatus = 200;
    assistants = [assistant()];
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const card = await screen.findByTestId("assistant-card");
    expect(await within(card).findByRole("link", { name: /Open Inbox/ })).toHaveAttribute(
      "href",
      "/config?tab=inbox"
    );
  });

  it.each([
    ["idle", "Idle"],
    ["suspended", "Suspended"],
    ["expired", "Expired"],
  ])("a %s assistant says so", async (state, label) => {
    assistants = [assistant({ state, lastCallAt: null, waiting: { approvals: 0, proposals: 0 } })];
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const card = await screen.findByTestId("assistant-card");
    expect(card).toHaveAttribute("data-state", state);
    expect(within(card).getByText(label)).toBeTruthy();
    expect(within(card).getByText("No call yet")).toBeTruthy();
    expect(within(card).getByText("Waits for nothing")).toBeTruthy();
    expect(within(card).queryByRole("link")).toBeNull();
  });

  it("empty state: one sentence and a button that opens the chief-of-staff flow", async () => {
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const empty = await screen.findByTestId("assistants-empty");
    expect(empty).toHaveTextContent(/No assistant yet/);
    fireEvent.click(within(empty).getByRole("button", { name: "Create a chief of staff" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("New chief of staff")).toBeTruthy();
    expect(within(dialog).getByText(/Step 1 of 3/)).toBeTruthy();
  });

  it("the brain says what changed this week and by whom, by device name", async () => {
    assistants = [assistant()];
    render(<OverviewTab baseUrl="https://house.example.org" />);
    expect(await screen.findByText("This week: +2 by Chief of staff")).toBeTruthy();
    expect(screen.getByText("This week: +3 by Chief of staff, Unnamed device · a0a8")).toBeTruthy();
    expect(screen.getByText("This week: updated by Chief of staff")).toBeTruthy();
    // The checklist's second part: the chief of staff exists and has called.
    const create = document.querySelector('li[data-step="cos-create"]') as HTMLElement;
    expect(within(create).getByText("Create a chief of staff")).toHaveClass("line-through");
    const kit = document.querySelector('li[data-step="cos-kit"]') as HTMLElement;
    expect(within(kit).getByText("Deploy its kit")).toHaveClass("line-through");
  });

  it("the server section is not on the Overview any more (U21)", async () => {
    render(<OverviewTab baseUrl="https://house.example.org" />);
    await screen.findByTestId("assistants-empty");
    expect(screen.queryByText("MCP endpoint")).toBeNull();
    expect(screen.queryByText("Recent tool calls")).toBeNull();
    expect(screen.queryByText("Connector health")).toBeNull();
  });
});
