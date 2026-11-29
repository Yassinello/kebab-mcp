/**
 * @vitest-environment jsdom
 */
/**
 * AI clients (2026-11) — Activity: one journal across every client.
 *   - plain sentences ("Claude Desktop read your profile", "Captain proposed
 *     a fact"); on the main key, the client of the call speaks; a dedicated
 *     key under its own name;
 *   - newest first, grouped by day;
 *   - filter by client and "Errors only";
 *   - a list (no table) at every width; empty state in one sentence.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ActivityTab } from "../../app/config/tabs/activity";
import {
  dayKey,
  dayLabel,
  describeEvent,
  toolPhrase,
  type ActivityEvent,
} from "../../app/config/tabs/activity-outcome";

const now = new Date();
// Just after midnight "a minute ago" is yesterday: keep today's events today.
const base = new Date(now);
if (base.getHours() === 0 && base.getMinutes() < 5) base.setMinutes(5);
const at = (minutesAgo: number) => new Date(base.getTime() - minutesAgo * 60_000).toISOString();
const yesterday = new Date(now);
yesterday.setDate(now.getDate() - 1);
yesterday.setHours(12, 0, 0, 0);

const events: ActivityEvent[] = [
  {
    id: "0000000000005-eeeeeeee",
    deviceId: "b007b007",
    at: at(1),
    kind: "tool_call",
    tool: "my_context",
    effect: "read",
    outcome: "executed",
    client: "Claude Desktop",
    durationMs: 42,
  },
  {
    id: "0000000000004-dddddddd",
    deviceId: "b007b007",
    at: at(2),
    kind: "tool_call",
    tool: "gmail_send",
    effect: "outbound",
    outcome: "failed",
    client: "ChatGPT",
    error: true,
    durationMs: 1500,
  },
  {
    id: "0000000000003-cccccccc",
    deviceId: "dev_captain",
    at: at(3),
    kind: "tool_call",
    tool: "memory_remember",
    effect: "memory",
    outcome: "proposed",
    target: "prp_c93ad04bff7fb2dc",
    client: "Claude Code",
  },
  {
    id: "0000000000002-bbbbbbbb",
    deviceId: "dev_captain",
    at: yesterday.toISOString(),
    kind: "tool_call",
    tool: "vault_write",
    effect: "memory",
    outcome: "refused",
    reason: "assist_zone",
    error: true,
  },
];

let auditEvents: ActivityEvent[] = events;

beforeEach(() => {
  auditEvents = events;
  vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
    const u = String(url);
    const body = u.includes("/api/admin/audit/devices")
      ? { events: auditEvents }
      : u.includes("/api/admin/approvals")
        ? { pending: [], history: [] }
        : u.includes("/api/admin/inbox/summary")
          ? { total: 0 }
          : {
              devices: [
                { tokenId: "b007b007", label: "unnamed", main: true },
                { tokenId: "0a1b2c3d", deviceId: "dev_captain", label: "Captain" },
              ],
            };
    return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
  });
});

const sentences = () =>
  screen.getAllByTestId("activity-item").map((li) => li.querySelector("p")?.textContent);

describe("Activity — one journal across clients", () => {
  it("plain sentences, newest first, grouped by day; links to the Inbox stay", async () => {
    render(<ActivityTab />);
    const days = await screen.findAllByTestId("activity-day");
    expect(days.map((d) => d.querySelector("h3")?.textContent)).toEqual(["Today", "Yesterday"]);
    expect(sentences()).toEqual([
      "Claude Desktop read your profile",
      "ChatGPT tried to use gmail_send, which failed",
      "Captain proposed a fact",
      "Captain was not allowed to use vault_write",
    ]);
    // On the main key the client speaks, with the key named after it.
    expect(within(days[0]!).getAllByText("with Main key")).toHaveLength(2);
    // Only a slow call shows its duration.
    expect(within(days[0]!).queryByText(/42 ms/)).toBeNull();
    expect(within(days[0]!).getByText("1.5 s")).toBeTruthy();
    expect(within(days[0]!).getByRole("link", { name: "prp_c93a…b2dc" })).toHaveAttribute(
      "href",
      "/config?tab=inbox&item=prp_c93ad04bff7fb2dc"
    );
    expect(document.querySelector("table")).toBeNull();
  });

  it("filters by client", async () => {
    render(<ActivityTab />);
    await screen.findAllByTestId("activity-day");
    const select = screen.getByLabelText("Client") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "All clients",
      "Captain",
      "ChatGPT",
      "Claude Desktop",
    ]);
    fireEvent.change(select, { target: { value: "Captain" } });
    expect(sentences()).toEqual([
      "Captain proposed a fact",
      "Captain was not allowed to use vault_write",
    ]);
  });

  it("errors only", async () => {
    render(<ActivityTab />);
    await screen.findAllByTestId("activity-day");
    fireEvent.click(screen.getByLabelText("Errors only"));
    expect(sentences()).toEqual([
      "ChatGPT tried to use gmail_send, which failed",
      "Captain was not allowed to use vault_write",
    ]);
    fireEvent.change(screen.getByLabelText("Client"), { target: { value: "Claude Desktop" } });
    expect(screen.getByText("Nothing matches these filters.")).toBeTruthy();
  });

  it("empty state in one sentence", async () => {
    auditEvents = [];
    render(<ActivityTab />);
    expect(
      await screen.findByText(
        "Nothing yet: every call an AI client makes to your Kebab House will show up here."
      )
    ).toBeTruthy();
    expect(screen.queryByLabelText("Client")).toBeNull();
  });
});

describe("Activity — sentences", () => {
  const ev = (over: Partial<ActivityEvent>): ActivityEvent => ({
    id: "x",
    deviceId: "d",
    at: now.toISOString(),
    kind: "tool_call",
    outcome: "executed",
    ...over,
  });

  it("tools in plain words, with a fallback on the tool's name", () => {
    expect(toolPhrase("gmail_send")).toBe("sent an email");
    expect(toolPhrase("my_context_update", true)).toBe("proposed a profile change");
    expect(toolPhrase("web_browse")).toBe("browsed the web");
    expect(toolPhrase("airtable_list_bases")).toBe("used airtable_list_bases");
  });

  it("approvals, proposals and web hosts", () => {
    expect(
      describeEvent(ev({ outcome: "approval_requested", tool: "gmail_send" }), "Captain")
    ).toBe("Captain asked your approval to use gmail_send");
    expect(describeEvent(ev({ kind: "approval", outcome: "approved" }), "Captain")).toBe(
      "You approved a request from Captain"
    );
    expect(
      describeEvent(ev({ kind: "proposal", outcome: "decided", reason: "rejected" }), "Captain")
    ).toBe("You rejected a proposal from Captain");
    expect(
      describeEvent(ev({ kind: "egress", outcome: "reached", target: "x.org" }), "Captain")
    ).toBe("Captain reached x.org");
  });

  it("day labels", () => {
    expect(dayLabel(dayKey(now.toISOString()), now)).toBe("Today");
    expect(dayLabel(dayKey(yesterday.toISOString()), now)).toBe("Yesterday");
    expect(dayLabel("unknown", now)).toBe("Unknown date");
  });
});
