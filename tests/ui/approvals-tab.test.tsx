/**
 * @vitest-environment jsdom
 */
/**
 * AGT-07 — the per-assistant activity, from the audit. Since the UX audit
 * 2026-11 the Approvals tab is the Activity tab (?tab=approvals lands
 * there; what waits for a decision moved to the Inbox): outcomes that say
 * what happened (U5), links from proposal / preview ids to the Inbox item
 * (U4), cards below 640 px (U2); and its place in the navigation.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ActivityTab } from "../../app/config/tabs/activity";
import {
  activityRows,
  outcomeLabel,
  truncateMiddle,
  type ActivityEvent,
} from "../../app/config/tabs/activity-outcome";
import { NAV_GROUPS, PRIMARY_NAV } from "../../app/sidebar";

const PREVIEW = "a".repeat(32);

const events: ActivityEvent[] = [
  {
    id: "0000000000004-dddddddd",
    deviceId: "dev_cos",
    at: "2026-11-29T10:00:00.000Z",
    kind: "tool_call",
    tool: "gmail_send",
    effect: "outbound",
    outcome: "approval_requested",
    target: `preview:${PREVIEW}`,
  },
  {
    id: "0000000000003-cccccccc",
    deviceId: "dev_cos",
    at: "2026-11-29T09:59:30.000Z",
    kind: "tool_call",
    tool: "memory_remember",
    effect: "memory",
    outcome: "proposed",
    target: "prp_c93ad04bff7fb2dc",
  },
  {
    id: "0000000000002-aaaaaaaa",
    deviceId: "dev_cos",
    at: "2026-11-29T09:59:00.000Z",
    kind: "tool_call",
    tool: "vault_write",
    effect: "memory",
    outcome: "executed",
    target: "Agents/cos/daily.md",
  },
  {
    id: "0000000000001-bbbbbbbb",
    deviceId: "dev_cos",
    at: "2026-11-29T09:58:00.000Z",
    kind: "egress",
    outcome: "reached",
    target: "news.example.com",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
    const u = String(url);
    const body = u.includes("/api/admin/approvals")
      ? { pending: [{ id: PREVIEW, status: "pending" }], history: [] }
      : u.includes("/api/admin/audit/devices")
        ? { events }
        : u.includes("/api/admin/inbox/summary")
          ? { approvals: 1, proposals: 1, total: 2 }
          : {
              devices: [
                {
                  tokenId: "0a1b2c3d",
                  deviceId: "dev_cos",
                  label: "Chief of staff",
                  lastSeenAt: null,
                },
              ],
            };
    return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
  });
});

describe("ActivityTab — AGT-07 / U2–U5", () => {
  it("AGT-07 — the per-device activity, with outcomes that say what happened and links to the Inbox", async () => {
    render(<ActivityTab />);
    const activity = await screen.findByTestId("activity-device");
    expect(within(activity).getByText(/Chief of staff/)).toBeTruthy();
    // The table (≥ 640 px) and the cards (< 640 px) carry the same rows.
    const table = activity.querySelector("table")!;
    expect(table.className).toContain("sm:table");
    expect(within(table).getByText("Agents/cos/daily.md")).toBeTruthy();
    expect(within(table).getByText("news.example.com")).toBeTruthy();
    expect(within(table).getByText("Web host")).toBeTruthy();
    expect(within(activity).getAllByTestId("activity-card")).toHaveLength(4);
    // U5
    expect(within(table).getByText("Proposed")).toBeTruthy();
    expect(within(table).getByText("Waiting for you")).toBeTruthy();
    expect(within(table).getByText("Done")).toBeTruthy();
    // U4: ids link to their Inbox item, truncated in the middle, full value in a title.
    const link = within(table).getByRole("link", { name: "prp_c93a…b2dc" });
    expect(link).toHaveAttribute("href", "/config?tab=inbox&item=prp_c93ad04bff7fb2dc");
    expect(link).toHaveAttribute("title", "prp_c93ad04bff7fb2dc");
    expect(within(table).getByRole("link", { name: /^aaaa/ })).toHaveAttribute(
      "href",
      `/config?tab=inbox&item=${PREVIEW}`
    );
    // What waits for a decision is in the Inbox.
    expect(await screen.findByRole("link", { name: "Open the Inbox" })).toHaveAttribute(
      "href",
      "/config?tab=inbox"
    );
  });

  it("AGT-07 — empty state", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const u = String(url);
      const body = u.includes("approvals")
        ? { pending: [], history: [] }
        : u.includes("audit")
          ? { events: [] }
          : u.includes("summary")
            ? { total: 0 }
            : { devices: [] };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    });
    render(<ActivityTab />);
    expect(await screen.findByText(/^No activity recorded/)).toBeTruthy();
  });

  it("AGT-07 — the tab is in the navigation; the Approvals name is gone", () => {
    // Simplification 2026-11: Activity is its own entry (no "Activity" group label).
    const activity = NAV_GROUPS.find((g) => g.items.some((i) => i.tab === "activity"))!;
    expect(activity.items.map((i) => [i.label, i.href])).toContainEqual([
      "Activity",
      "/config?tab=activity",
    ]);
    expect(PRIMARY_NAV.map((i) => i.tab)).toContain("activity");
    expect(PRIMARY_NAV.map((i) => i.label)).not.toContain("Approvals");
  });
});

describe("U5 — activity outcome mapping", () => {
  const ev = (over: Partial<ActivityEvent>): ActivityEvent => ({
    id: "0000000000001-00000000",
    deviceId: "d",
    at: "2026-11-29T10:00:00.000Z",
    kind: "tool_call",
    outcome: "executed",
    ...over,
  });

  it("U5 — proposed, waiting, refused, and the preview's later state", () => {
    expect(outcomeLabel(ev({ outcome: "proposed" })).label).toBe("Proposed");
    expect(outcomeLabel(ev({ outcome: "approval_requested" })).label).toBe("Waiting for you");
    expect(outcomeLabel(ev({ outcome: "approval_requested" }), "consumed").label).toBe("Sent");
    expect(outcomeLabel(ev({ outcome: "approval_requested" }), "rejected").label).toBe("Rejected");
    expect(outcomeLabel(ev({ outcome: "refused", reason: "assist_guard" })).label).toBe("Refused");
    expect(outcomeLabel(ev({ kind: "approval", outcome: "created" })).label).toBe(
      "Waiting for you"
    );
    expect(
      outcomeLabel(ev({ kind: "proposal", outcome: "decided", reason: "accepted" })).label
    ).toBe("Accepted");
    expect(outcomeLabel(ev({ outcome: "executed" })).label).toBe("Done");
  });

  it("U5 — an event stored before `proposed` existed reads Proposed, folded with its proposal event", () => {
    const rows = activityRows([
      ev({
        id: "0000000000002-00000000",
        kind: "proposal",
        outcome: "created",
        at: "2026-11-29T10:00:01.000Z",
        target: "prp_0123456789abcdef fact:Memory/maria.md",
      }),
      ev({ tool: "memory_remember", effect: "memory", outcome: "executed" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      label: "Proposed",
      link: { href: "/config?tab=inbox&item=prp_0123456789abcdef" },
    });
  });

  it("U5 — the preview created by a call is folded into it", () => {
    const rows = activityRows([
      ev({ id: "x2", kind: "approval", outcome: "created", target: `preview:${PREVIEW}` }),
      ev({ id: "x1", outcome: "approval_requested", target: `preview:${PREVIEW}` }),
    ]);
    expect(rows.map((r) => r.label)).toEqual(["Waiting for you"]);
  });

  it("U2 — truncateMiddle keeps the start and the end", () => {
    expect(truncateMiddle("prp_c93ad04bff7fb2dc")).toBe("prp_c93a…b2dc");
    expect(truncateMiddle("short")).toBe("short");
  });
});
