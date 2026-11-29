/**
 * @vitest-environment jsdom
 */
/**
 * AGT-07 — the Approvals tab: pending previews with their decision link,
 * history, and per-device activity from the audit; and its place in the
 * navigation.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ApprovalsTab } from "../../app/config/tabs/approvals";
import { NAV_GROUPS, PRIMARY_NAV } from "../../app/sidebar";

const NOW = Date.parse("2026-11-29T10:00:00Z");

const pending = [
  {
    id: "a".repeat(32),
    tool: "calendar_create",
    deviceId: "dev_cos",
    requestedBy: "Chief of staff",
    tenant: null,
    status: "pending",
    createdAt: NOW,
    expiresAt: NOW + 14_400_000,
    approvalUrl: `https://kebab.test/approve/${"a".repeat(32)}?sig=${"0".repeat(64)}`,
  },
];
const history = [
  {
    id: "b".repeat(32),
    tool: "gmail_send",
    deviceId: "dev_cos",
    requestedBy: "Chief of staff",
    tenant: null,
    status: "rejected",
    createdAt: NOW - 3_600_000,
    expiresAt: NOW,
  },
];
const events = [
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
      ? { pending, history }
      : u.includes("/api/admin/audit/devices")
        ? { events }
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

describe("ApprovalsTab — AGT-07", () => {
  it("AGT-07 — pending previews with the decision link, the history and the per-device activity", async () => {
    render(<ApprovalsTab />);
    const row = await screen.findByTestId("approval-pending");
    expect(within(row).getByText("calendar_create")).toBeTruthy();
    expect(within(row).getByText(/Chief of staff/)).toBeTruthy();
    expect(within(row).getByRole("link", { name: "Review and decide" })).toHaveAttribute(
      "href",
      pending[0]!.approvalUrl
    );
    const past = screen.getByTestId("approval-history");
    expect(within(past).getByText("gmail_send")).toBeTruthy();
    expect(within(past).getByText("Rejected")).toBeTruthy();
    const activity = screen.getByTestId("activity-device");
    expect(within(activity).getByText(/Chief of staff/)).toBeTruthy();
    expect(within(activity).getByText("Agents/cos/daily.md")).toBeTruthy();
    expect(within(activity).getByText("news.example.com")).toBeTruthy();
    expect(within(activity).getByText("Web host")).toBeTruthy();
  });

  it("AGT-07 — empty states", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const u = String(url);
      const body = u.includes("approvals")
        ? { pending: [], history: [] }
        : u.includes("audit")
          ? { events: [] }
          : { devices: [] };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    });
    render(<ApprovalsTab />);
    expect(await screen.findByText("Nothing to approve.")).toBeTruthy();
    expect(screen.getByText("No activity recorded.")).toBeTruthy();
  });

  it("AGT-07 — the tab is in the navigation, under Activity", () => {
    const activity = NAV_GROUPS.find((g) => g.label === "Activity")!;
    expect(activity.items.map((i) => [i.label, i.href])).toContainEqual([
      "Approvals",
      "/config?tab=approvals",
    ]);
    expect(PRIMARY_NAV.map((i) => i.tab)).toContain("approvals");
  });
});
