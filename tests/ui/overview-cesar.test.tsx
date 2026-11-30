/**
 * Redesign 2026-11 — César on the Overview, and where he never goes.
 *
 *   - "waiting for you" card: ALWAYS César — sitting (signature card, "Open
 *     Inbox" is the primary) when something waits; asleep with "Nothing
 *     waiting. Good boy." when nothing does; puzzled when the count fails;
 *   - "Connect your first AI client": only while no client ever connected;
 *   - the cheer after the first connection: happy, once;
 *   - mode cards: the leash, product label first, leash name second;
 *   - never in security or permission wording (sign-in, approval page).
 */
/// <reference lib="dom" />
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { WaitingCard } from "@/../app/config/tabs/overview/waiting-card";
import {
  ConnectFirstClientCard,
  FirstClientCheer,
} from "@/../app/config/tabs/overview/first-client";
import {
  firstConnectedClient,
  neverConnected,
  type HubData,
} from "@/../app/config/tabs/overview/hub-state";
import { ModeCards } from "@/../app/config/tabs/profile-editor/modes";

function stubSummary(res: { ok: boolean; body?: unknown }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        ({
          ok: res.ok,
          status: res.ok ? 200 : 500,
          json: async () => res.body ?? {},
        }) as unknown as Response
    )
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe("Overview — the waiting card", () => {
  it("something waits: César sits, signature card, Open Inbox is the primary", async () => {
    const onCount = vi.fn();
    stubSummary({ ok: true, body: { approvals: 1, proposals: 2, total: 3 } });
    render(<WaitingCard onCount={onCount} />);
    const title = await screen.findByRole("heading", { name: "3 things wait for your OK" });
    const card = screen.getByTestId("waiting-card");
    expect(card).toContainElement(title);
    expect(card.className).toContain("sig-card");
    expect(card.querySelector('svg[data-cesar="sit"]')).toHaveAttribute("aria-hidden", "true");
    expect(card).toHaveTextContent("1 action to approve");
    expect(card).toHaveTextContent("2 proposed changes");
    const open = within(card).getByRole("link", { name: "Open Inbox" });
    expect(open).toHaveAttribute("href", "/config?tab=inbox");
    expect(open.className).toContain("sig-button");
    expect(onCount).toHaveBeenCalledWith(3);
  });

  it("nothing waits: César asleep, a friendly line, a flat card", async () => {
    stubSummary({ ok: true, body: { approvals: 0, proposals: 0, total: 0 } });
    render(<WaitingCard />);
    expect(
      await screen.findByRole("heading", { name: "Nothing waiting. Good boy." })
    ).toBeInTheDocument();
    const card = screen.getByTestId("waiting-card");
    expect(card.className).not.toContain("sig-card");
    expect(card.querySelector('svg[data-cesar="sleep"]')).not.toBeNull();
  });

  it("the count fails: César puzzled, still a way to the Inbox", async () => {
    stubSummary({ ok: false });
    render(<WaitingCard />);
    expect(
      await screen.findByRole("heading", { name: "Could not check your Inbox" })
    ).toBeInTheDocument();
    const card = screen.getByTestId("waiting-card");
    expect(card.querySelector('svg[data-cesar="puzzled"]')).not.toBeNull();
    expect(within(card).getByRole("link", { name: "Open Inbox" })).toBeInTheDocument();
  });

  it("while loading: César walks", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {}))
    );
    render(<WaitingCard />);
    const card = screen.getByTestId("waiting-card");
    expect(card).toHaveAttribute("aria-busy", "true");
    expect(card.querySelector('svg[data-cesar="walk"]')).not.toBeNull();
  });
});

function hub(clients: HubData["clients"], adminKeyUsedAt: string | null = null): HubData {
  return {
    profile: null,
    skills: null,
    clients,
    notes: null,
    adminKeyUsedAt,
    setup: null,
    kebabSkillAddedAt: null,
    errors: [],
  };
}
const none = { connected: 0, devices: 0, oauth: 0, lastActivity: null, list: [], seen: [] };

describe("Overview — first client", () => {
  it("'Connect your first AI client' only while no client has ever connected", () => {
    expect(neverConnected(hub(none))).toBe(true);
    expect(neverConnected(hub(null))).toBe(false);
    expect(neverConnected(hub(none, "2026-11-30T10:00:00Z"))).toBe(false);
    expect(neverConnected(hub({ ...none, connected: 1, seen: ["Claude"] }))).toBe(false);
    expect(
      neverConnected(
        hub({
          ...none,
          list: [{ label: "Laptop", kind: "token", lastSeenAt: "2026-11-30T10:00:00Z" }],
        })
      )
    ).toBe(false);
  });

  it("the card: César fetching, the primary links to the AI clients chooser", () => {
    render(<ConnectFirstClientCard />);
    const card = screen.getByTestId("connect-first-client");
    expect(
      within(card).getByRole("heading", { name: "Connect your first AI client" })
    ).toBeInTheDocument();
    expect(card.querySelector('svg[data-cesar="fetch"]')).not.toBeNull();
    const cta = within(card).getByRole("link", { name: "Connect an AI client" });
    expect(cta).toHaveAttribute("href", "/config?tab=devices&connect=1");
    expect(cta.className).toContain("sig-button");
  });

  it("the cheer: only after the very first client, happy César, once", () => {
    expect(firstConnectedClient(hub({ ...none, connected: 1, seen: ["Claude"] }))).toBe("Claude");
    expect(firstConnectedClient(hub({ ...none, connected: 2, seen: ["Claude", "Cursor"] }))).toBe(
      null
    );
    expect(firstConnectedClient(hub(none))).toBe(null);

    const { unmount } = render(<FirstClientCheer client="Claude" />);
    const cheer = screen.getByTestId("first-client-cheer");
    expect(cheer).toHaveTextContent("Claude is connected. First fetch done.");
    expect(cheer.querySelector('svg[data-cesar="happy"]')).not.toBeNull();
    fireEvent.click(within(cheer).getByRole("button", { name: "Got it" }));
    expect(screen.queryByTestId("first-client-cheer")).toBeNull();
    unmount();
    render(<FirstClientCheer client="Claude" />);
    expect(screen.queryByTestId("first-client-cheer")).toBeNull();
  });
});

describe("Profile modes — leash icons", () => {
  it("each mode card: its leash, the product label first, the leash name second", () => {
    render(<ModeCards value="assist" onChange={() => {}} legend="Mode" />);
    const expected = [
      ["full", "Acts directly", "Lead dog"],
      ["assist", "Asks first", "Short leash"],
      ["memory", "Notes only", "Retriever"],
      ["read", "Read only", "Watchdog"],
    ];
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(4);
    radios.forEach((radio, i) => {
      const [mode, label, leash] = expected[i]!;
      const card = radio.closest("label")!;
      expect(card.querySelector(`svg[data-leash="${mode}"]`)).not.toBeNull();
      const text = card.textContent ?? "";
      expect(text.indexOf(label!)).toBeGreaterThanOrEqual(0);
      expect(text.indexOf(label!)).toBeLessThan(text.indexOf(leash!));
    });
    expect(screen.getByRole("radio", { name: /Asks first/ })).toBeChecked();
  });
});
