/**
 * @vitest-environment jsdom
 */
/**
 * UX audit 2026-11, chantier 2 — the owner's Inbox: one list, newest first,
 * mixing outgoing actions (previews) and brain proposals; a segmented type
 * control and a separate "Show decided" switch (U17); the dismissible
 * bookmark reminder (U6); decisions through the existing routes only.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { InboxTab } from "../../app/config/tabs/inbox";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const PREVIEW = "a".repeat(32);
const SIG = "0".repeat(64);

const pendingApproval = {
  id: PREVIEW,
  tool: "gmail_send",
  deviceId: "dev_cos",
  requestedBy: "AI client 0a1b2c3d",
  tenant: null,
  status: "pending",
  createdAt: NOW,
  expiresAt: NOW + 900_000,
  approvalUrl: `https://kebab.test/approve/${PREVIEW}?sig=${SIG}`,
  preview: { account: "me@example.com", recipient: "Jane", text: "Hi <b>Jane</b>" },
};
const decidedApproval = {
  id: "b".repeat(32),
  tool: "slack_send",
  deviceId: "dev_cos",
  requestedBy: null,
  tenant: null,
  status: "rejected",
  createdAt: NOW - 7_200_000,
  expiresAt: NOW,
};

function factRow(n: number, createdAt: string) {
  return {
    proposal: {
      id: `prp_${String(n).padStart(16, "0")}`,
      type: "fact",
      author: { deviceId: "dev_cos", label: "AI client 0a1b2c3d" },
      source: "Telegram",
      target: { kind: "fact", subject: "Maria", path: "Memory/maria.md", replaces: null },
      payload: { fact: `Fact ${n}`, line: `- [note] Fact ${n} (source: Telegram, 2026-11-29)` },
      payloadDigest: String(n).repeat(64),
      base: "f".repeat(64),
      createdAt,
    },
    decision: null,
    status: "pending",
    current: { digest: "f".repeat(64), text: "", facts: [] },
    conflict: false,
  };
}

let proposals: unknown[] = [];

function posts() {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init!.body)) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  proposals = [factRow(1, "2026-11-29T09:00:00Z"), factRow(2, "2026-11-29T11:00:00Z")];
  vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
    const u = String(url);
    const body =
      init?.method === "POST"
        ? { ok: true, status: "approved" }
        : u.includes("/api/admin/approvals")
          ? { pending: [pendingApproval], history: [decidedApproval] }
          : u.includes("/api/admin/devices")
            ? { devices: [{ tokenId: "0a1b2c3d", deviceId: "dev_cos", label: "Chief of staff" }] }
            : { proposals, stats: null };
    return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
  });
});

describe("Inbox", () => {
  it("one list, newest first, mixing outgoing actions and proposals, named by device", async () => {
    render(<InboxTab />);
    const list = await screen.findByRole("list", { name: "Inbox" });
    await within(list).findByRole("listitem", { name: `Outgoing action ${PREVIEW}` });
    const items = within(list).getAllByTestId("inbox-item");
    expect(items.map((i) => i.getAttribute("aria-label"))).toEqual([
      "Proposal prp_0000000000000002",
      `Outgoing action ${PREVIEW}`,
      "Proposal prp_0000000000000001",
    ]);
    // Decided items are hidden until "Show decided".
    expect(within(list).queryByRole("listitem", { name: /bbbbbbbb/ })).toBeNull();
    // U12: the device's label, never "AI client <id>".
    expect(list).toHaveTextContent("Chief of staff asked to gmail send");
    expect(list).toHaveTextContent("Asked by Chief of staff");
    expect(list.textContent).not.toContain("AI client");
    const card = items[1]!;
    expect(card).toHaveTextContent("gmail_send to Jane");
    // Agent text stays plain text.
    expect(within(card).getByTestId("approval-text")).toHaveTextContent("Hi <b>Jane</b>");
    expect(card.querySelector("b")).toBeNull();
  });

  it("Approve and Refuse on an outgoing action use POST /api/approvals/<id> with the link signature", async () => {
    render(<InboxTab />);
    const card = await screen.findByRole("listitem", { name: `Outgoing action ${PREVIEW}` });
    // Redesign 2026-11: a pending approval is a signature card, César sits by it.
    expect(card.className).toContain("sig-card");
    expect(card.querySelector('svg[data-cesar="sit"]')).toHaveAttribute("aria-hidden", "true");
    expect(within(card).getByRole("link", { name: "Open the full preview" })).toHaveAttribute(
      "href",
      `/approve/${PREVIEW}?sig=${SIG}`
    );
    fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: `/api/approvals/${PREVIEW}`,
      body: { decision: "approve", sig: SIG, tenant: null },
    });
    fireEvent.click(within(card).getByRole("button", { name: "Refuse" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]!.body).toEqual({ decision: "reject", sig: SIG, tenant: null });
  });

  it("U17 — a segmented type control and a separate Show decided switch", async () => {
    render(<InboxTab />);
    const list = await screen.findByRole("list", { name: "Inbox" });
    await within(list).findByRole("listitem", { name: `Outgoing action ${PREVIEW}` });
    const types = screen.getByRole("radiogroup", { name: "Type" });
    expect(
      within(types)
        .getAllByRole("radio")
        .map((r) => r.textContent)
    ).toEqual(["All3", "Needs your OK1", "Profile", "Facts2", "Skills"]);
    fireEvent.click(within(types).getByRole("radio", { name: /^Needs your OK/ }));
    expect(within(list).getAllByTestId("inbox-item")).toHaveLength(1);
    const decided = screen.getByRole("switch", { name: "Show decided" });
    expect(types).not.toContainElement(decided);
    fireEvent.click(decided);
    const items = within(list).getAllByTestId("inbox-item");
    expect(items).toHaveLength(2);
    expect(items[1]).toHaveTextContent("Refused");
    // A decided item is flat, without César.
    expect(items[1]!.className).not.toContain("sig-card");
    expect(items[1]!.querySelector("svg[data-cesar]")).toBeNull();
    expect(within(items[1]!).queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("batch acceptance is offered for fact additions only, through the batch route", async () => {
    render(<InboxTab />);
    const bar = await screen.findByTestId("fact-batch");
    const list = screen.getByRole("list", { name: "Inbox" });
    await within(list).findByRole("listitem", { name: `Outgoing action ${PREVIEW}` });
    expect(within(list).getAllByRole("checkbox")).toHaveLength(2);
    const outgoing = within(list).getByRole("listitem", { name: `Outgoing action ${PREVIEW}` });
    expect(within(outgoing).queryByRole("checkbox")).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Select all new facts" }));
    fireEvent.click(within(bar).getByRole("button", { name: "Accept 2 selected facts" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.url).toBe("/api/config/proposals/batch");
    expect(posts()[0]!.body.items.map((i: { id: string }) => i.id)).toEqual([
      "prp_0000000000000002",
      "prp_0000000000000001",
    ]);
  });

  it("U6 — the bookmark reminder is a callout that can be dismissed for good", async () => {
    const { unmount } = render(<InboxTab />);
    const note = await screen.findByRole("note", { name: "Safety reminder" });
    expect(note).toHaveTextContent("Open this page from your own bookmark.");
    fireEvent.click(within(note).getByRole("button", { name: "Dismiss the reminder" }));
    expect(screen.queryByRole("note", { name: "Safety reminder" })).toBeNull();
    unmount();
    render(<InboxTab />);
    await screen.findByRole("list", { name: "Inbox" });
    expect(screen.queryByRole("note", { name: "Safety reminder" })).toBeNull();
  });

  it("U4 — ?item=<id> highlights the item, showing decided items when needed", async () => {
    window.history.replaceState(null, "", `/config?tab=inbox&item=${"b".repeat(32)}`);
    render(<InboxTab />);
    const card = await screen.findByRole("listitem", { name: `Outgoing action ${"b".repeat(32)}` });
    expect(card.className).toContain("outline-accent");
    expect(screen.getByRole("switch", { name: "Show decided" })).toBeChecked();
    window.history.replaceState(null, "", "/");
  });

  it("Profiles v3 — names the profile and client, and a non-send approval sits under Needs your OK", async () => {
    const generic = {
      ...pendingApproval,
      id: "c".repeat(32),
      tool: "vault_write",
      deviceId: "f5f5aaaa",
      requestedBy: null,
      createdAt: NOW + 1000,
      effect: "write",
      profileName: "Captain",
      clientName: "Railway bot",
      preview: { account: null, recipient: "vault_write (Memory Vault)", text: 'path: "a.md"' },
    };
    const mainUnnamed = {
      ...pendingApproval,
      id: "d".repeat(32),
      deviceId: "mainkey1",
      createdAt: NOW + 2000,
      effect: "outbound",
    };
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const u = String(url);
      const body = u.includes("approvals")
        ? { pending: [generic, mainUnnamed], history: [] }
        : u.includes("devices")
          ? { devices: [{ tokenId: "mainkey1", label: "unnamed", main: true }] }
          : { proposals: [], stats: null };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    });
    render(<InboxTab />);
    const card = await screen.findByRole("listitem", {
      name: `Approval request ${"c".repeat(32)}`,
    });
    expect(card).toHaveTextContent("Captain · Railway bot asked to vault write");
    expect(card).not.toHaveTextContent("Unnamed device");
    const main = screen.getByRole("listitem", { name: `Outgoing action ${"d".repeat(32)}` });
    expect(main).toHaveTextContent("Main key asked to gmail send");
    const types = screen.getByRole("radiogroup", { name: "Type" });
    fireEvent.click(within(types).getByRole("radio", { name: /^Needs your OK/ }));
    expect(screen.getAllByTestId("inbox-item")).toHaveLength(2);
  });

  it("an empty Inbox says so in one sentence, with one action", async () => {
    proposals = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const u = String(url);
      const body = u.includes("approvals")
        ? { pending: [], history: [] }
        : u.includes("devices")
          ? { devices: [] }
          : { proposals: [], stats: null };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    });
    render(<InboxTab />);
    const empty = await screen.findByTestId("inbox-empty");
    // Redesign 2026-11: César asleep, and a friendly line.
    expect(within(empty).getByRole("heading", { name: "Nothing waiting. Good boy." })).toBeTruthy();
    expect(empty).toHaveTextContent(/Nothing waits for you/);
    expect(empty.querySelector('svg[data-cesar="sleep"]')).toHaveAttribute("aria-hidden", "true");
    expect(within(empty).getAllByRole("link")).toHaveLength(1);
  });
});
