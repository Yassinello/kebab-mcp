/**
 * Profile → "Where do I approve?" — the "In the AI client" option says
 * plainly that it trusts the AI app's screen, and that unattended software
 * should use Asks first or the Inbox (docs/SECURITY.md §2b).
 */
/// <reference lib="dom" />
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ProfileApprovalChannel } from "@/../app/config/tabs/profile-approval-channel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stub(mode: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Promise.resolve(
        new Response(JSON.stringify({ profile: { mode, approvalChannel: "client" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
    )
  );
}

describe("<ProfileApprovalChannel />", () => {
  it("warns under 'In the AI client' that unattended software needs Asks first or the Inbox", async () => {
    stub("full");
    render(<ProfileApprovalChannel profileId="work" mode="full" />);
    const caution = await screen.findByTestId("approval-channel-caution");
    expect(caution).toHaveTextContent(/trusts the AI app's screen/);
    expect(caution).toHaveTextContent(/unattended/);
    expect(caution).toHaveTextContent(/Asks first or In the Inbox/);
    // One line, under the client option only.
    expect(screen.getAllByTestId("approval-channel-caution")).toHaveLength(1);
    expect(caution.closest("label")).toHaveTextContent("In the AI client");
  });

  it("is not shown on an Asks first profile (always the Inbox)", async () => {
    stub("assist");
    render(<ProfileApprovalChannel profileId="bot" mode="assist" />);
    expect(await screen.findByText(/always\s+wait for you/)).toBeInTheDocument();
    expect(screen.queryByTestId("approval-channel-caution")).toBeNull();
  });
});
