/**
 * @vitest-environment jsdom
 */
/**
 * Profiles v3 (docs/specs/profiles-cdc.md §2.1) — a call a profile puts under
 * "Needs approval" shows in the Inbox with the tool, its connector and the
 * readable arguments (the transport's generic preview), not as a message
 * "to" someone. A send tool's own preview keeps its card.
 */
import "../components/setup";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  ApprovalCard,
  approvalAction,
  approvalSummary,
  isOutgoingApproval,
  genericPreviewConnector,
  type ApprovalItem,
} from "../../app/config/tabs/inbox-approval-card";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const ID = "c".repeat(32);

const generic: ApprovalItem = {
  id: ID,
  tool: "calendar_create",
  deviceId: "dev_cos",
  requestedBy: "Railway bot",
  tenant: null,
  status: "pending",
  createdAt: NOW,
  expiresAt: NOW + 900_000,
  approvalUrl: `https://kebab.test/approve/${ID}?sig=${"0".repeat(64)}`,
  preview: {
    account: null,
    recipient: "calendar_create (Google Workspace)",
    text: "title: Board meeting\nwhen: Monday",
  },
};

describe("PRF-05 — Inbox card of a generic approval", () => {
  it("PRF-05 — tool · connector, then the arguments", () => {
    expect(genericPreviewConnector(generic)).toBe("Google Workspace");
    expect(approvalSummary(generic)).toBe("calendar_create · Google Workspace");
    render(<ApprovalCard item={generic} authorName="Railway bot" onDone={() => undefined} />);
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent(
      "calendar_create · Google Workspace"
    );
    expect(screen.getByText("Needs approval")).toBeInTheDocument();
    expect(screen.getByText("Arguments")).toBeInTheDocument();
    expect(screen.getByTestId("approval-text")).toHaveTextContent("title: Board meeting");
    expect(screen.queryByText(/From account/)).toBeNull();
    expect(screen.getByRole("listitem")).toHaveAttribute("aria-label", `Approval request ${ID}`);
    expect(screen.getByRole("listitem")).toHaveTextContent("Railway bot asked to calendar create");
  });

  it("PRF-05 — the server's effect and tool title win", () => {
    const item: ApprovalItem = { ...generic, effect: "write", toolTitle: "Create an event" };
    expect(isOutgoingApproval(item)).toBe(false);
    expect(approvalAction(item)).toBe("create an event");
    expect(isOutgoingApproval({ ...generic, effect: "outbound" })).toBe(true);
  });

  it("PRF-05 — a send tool's own preview is unchanged", () => {
    const send: ApprovalItem = {
      ...generic,
      tool: "gmail_send",
      preview: { account: "me@example.com", recipient: "Jane", text: "Hi" },
    };
    expect(genericPreviewConnector(send)).toBeNull();
    expect(approvalSummary(send)).toBe("gmail_send to Jane");
    render(<ApprovalCard item={send} authorName="Bot" onDone={() => undefined} />);
    expect(screen.getByText("Outgoing")).toBeInTheDocument();
    expect(screen.queryByText("Arguments")).toBeNull();
  });
});
