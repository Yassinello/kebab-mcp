/**
 * @vitest-environment jsdom
 */
/**
 * PRP-04 / PRP-07 — the Proposals tab: list by type, diff, source,
 * author, date; accept, reject, edit then accept; conflict state;
 * agent content as plain text with hidden characters made visible.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ProposalsTab } from "../../app/config/tabs/proposals";
import { lineDiff, revealSegments } from "@/core/proposal-text";

type Row = Record<string, unknown>;
let rows: Row[] = [];
let postReply: { status: number; body: Record<string, unknown> } = {
  status: 200,
  body: { ok: true },
};

function profileRow(over: Partial<Record<string, unknown>> = {}): Row {
  return {
    proposal: {
      id: "prp_0000000000000001",
      type: "profile",
      author: { deviceId: "dev-cos", label: "Chief of staff" },
      source: "the user said so",
      target: { kind: "profile", profile: "work", storage: "inline" },
      payload: { mode: "append", content: "Likes tea.", text: "# Work\n\nLikes tea." },
      payloadDigest: "d".repeat(64),
      base: "b".repeat(64),
      createdAt: "2026-11-28T09:00:00Z",
    },
    decision: null,
    status: "pending",
    current: { digest: "b".repeat(64), text: "# Work" },
    conflict: false,
    ...over,
  };
}

function skillRow(): Row {
  return {
    proposal: {
      id: "prp_0000000000000002",
      type: "skill",
      author: { deviceId: "dev-cos", label: "Chief of staff" },
      source: "conversation",
      target: { kind: "skill", name: "meeting-prep", skillId: null },
      payload: {
        name: "meeting-prep",
        body: "Do it.",
        skillMd: "---\nname: meeting-prep\ndescription: Prep\n---\nDo it.",
        files: { "references/style.md": "Be brief." },
      },
      payloadDigest: "e".repeat(64),
      base: "a".repeat(64),
      createdAt: "2026-11-28T10:00:00Z",
    },
    decision: null,
    status: "pending",
    current: { digest: "a".repeat(64), text: "", files: {} },
    conflict: false,
  };
}

const STATS = {
  total: 4,
  pending: 2,
  accepted: 1,
  acceptedEdited: 0,
  rejected: 1,
  processedRate: 0.5,
};

function posts(): { url: string; body: Record<string, unknown> }[] {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([url, init]) => ({
      url: String(url),
      body: JSON.parse(String(init!.body)) as Record<string, unknown>,
    }));
}

beforeEach(() => {
  vi.clearAllMocks();
  rows = [profileRow(), skillRow()];
  postReply = { status: 200, body: { ok: true } };
  vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
    if (init?.method === "POST") {
      return {
        ok: postReply.status < 400,
        status: postReply.status,
        json: () => Promise.resolve(postReply.body),
      } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      json: () => Promise.resolve({ proposals: rows, stats: STATS }),
    } as unknown as Response;
  });
});

async function renderTab() {
  render(<ProposalsTab />);
  return screen.findByRole("list", { name: "Proposals" });
}

describe("PRP-04 — Proposals tab", () => {
  it("PRP-04 — lists pending proposals with type, author, date, the source claimed by the agent and a diff", async () => {
    const list = await renderTab();
    const card = within(list).getByRole("listitem", { name: "Proposal prp_0000000000000001" });
    expect(card).toHaveTextContent('Profile "work"');
    expect(card).toHaveTextContent("from Chief of staff");
    expect(card).toHaveTextContent("Source, claimed by the agent: the user said so");
    const diff = within(card).getByRole("region", { name: "Profile diff" });
    expect(diff.querySelectorAll('[data-diff="add"]')).toHaveLength(2);
    expect(diff.querySelector('[data-diff="same"]')).toHaveTextContent("# Work");
    // The skill shows its SKILL.md and each file.
    const skill = within(list).getByRole("listitem", { name: "Proposal prp_0000000000000002" });
    expect(within(skill).getByRole("region", { name: "SKILL.md diff" })).toHaveTextContent(
      "name: meeting-prep"
    );
    expect(
      within(skill).getByRole("region", { name: "File references/style.md diff" })
    ).toHaveTextContent("Be brief.");
  });

  it("PRP-04 — filters by type", async () => {
    await renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    const list = screen.getByRole("list", { name: "Proposals" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent('New skill "meeting-prep"');
  });

  it("PRP-04 — Accept sends the digests of what is shown", async () => {
    const list = await renderTab();
    const card = within(list).getByRole("listitem", { name: "Proposal prp_0000000000000001" });
    fireEvent.click(within(card).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: "/api/config/proposals/prp_0000000000000001",
      body: { decision: "accept", payloadDigest: "d".repeat(64), base: "b".repeat(64) },
    });
  });

  it("PRP-04 — Reject, and Edit then accept with the edited text", async () => {
    const list = await renderTab();
    const card = within(list).getByRole("listitem", { name: "Proposal prp_0000000000000001" });
    fireEvent.click(within(card).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toMatchObject({ decision: "reject" });

    fireEvent.click(within(card).getByRole("button", { name: "Edit, then accept" }));
    const box = within(card).getByLabelText("Profile to apply") as HTMLTextAreaElement;
    expect(box.value).toBe("# Work\n\nLikes tea.");
    fireEvent.change(box, { target: { value: "# Work\n\nLikes green tea." } });
    fireEvent.click(within(card).getByRole("button", { name: "Accept edited version" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]!.body).toEqual({
      decision: "accept",
      payloadDigest: "d".repeat(64),
      base: "b".repeat(64),
      editedText: "# Work\n\nLikes green tea.",
    });
  });

  it("PRP-04 — a conflict disables Accept and diffs against the current version", async () => {
    rows = [
      profileRow({ conflict: true, current: { digest: "c".repeat(64), text: "# Work changed" } }),
    ];
    const list = await renderTab();
    const card = within(list).getByRole("listitem", { name: "Proposal prp_0000000000000001" });
    expect(within(card).getByRole("alert")).toHaveTextContent(/Conflict/);
    expect(within(card).getByRole("button", { name: "Accept" })).toBeDisabled();
    expect(within(card).getByRole("button", { name: "Reject" })).toBeEnabled();
    expect(within(card).getByRole("region", { name: "Profile diff" })).toHaveTextContent(
      "# Work changed"
    );
  });

  it("PRP-04 — a conflict answered by the server switches the card to the conflict state", async () => {
    postReply = {
      status: 409,
      body: {
        ok: false,
        error: "conflict",
        message: "The target changed since this proposal was made.",
        current: { digest: "c".repeat(64), text: "# Work by the owner" },
      },
    };
    const list = await renderTab();
    const card = within(list).getByRole("listitem", { name: "Proposal prp_0000000000000001" });
    fireEvent.click(within(card).getByRole("button", { name: "Accept" }));
    await within(card).findByText("The target changed since this proposal was made.");
    expect(within(card).getByRole("button", { name: "Accept" })).toBeDisabled();
    expect(card).toHaveTextContent("# Work by the owner");
  });

  it("PRP-04 — rendering: a link, a tag and a zero-width character are shown as text", async () => {
    rows = [
      profileRow({
        proposal: {
          ...(profileRow().proposal as Record<string, unknown>),
          source: "see [docs](https://evil.example) <b>now</b>",
          payload: {
            mode: "replace",
            content: "x",
            text: "Visit https://evil.example\n<img src=x onerror=alert(1)>\nok\u200Bhidden <!-- secret -->\n\u202Eevil",
          },
        },
      }),
    ];
    const list = await renderTab();
    const card = within(list).getByRole("listitem", { name: "Proposal prp_0000000000000001" });
    expect(card.querySelector("a")).toBeNull();
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector("b")).toBeNull();
    expect(card).toHaveTextContent("see [docs](https://evil.example) <b>now</b>");
    expect(card).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(card).toHaveTextContent("ok[U+200B]hidden");
    expect(card).toHaveTextContent("[U+202E]evil");
    expect(card.textContent).not.toContain("\u200B");
    const comment = card.querySelector('mark[data-mark="comment"]');
    expect(comment).toHaveTextContent("<!-- secret -->");
    expect(within(card).getAllByRole("alert")[0]).toHaveTextContent(/Hidden content: 2 invisible/);
  });

  it("PRP-07 — shows the processed-proposal rate", async () => {
    await renderTab();
    expect(screen.getByTestId("proposal-stats")).toHaveTextContent("2 of 4 processed (50%)");
  });
});

describe("PRP-04 — plain-text helpers", () => {
  it("PRP-04 — revealSegments marks invisible and bidi characters and HTML comments", () => {
    expect(revealSegments("a\u200Bb")).toEqual([
      { text: "a" },
      { text: "[U+200B]", mark: "invisible" },
      { text: "b" },
    ]);
    expect(revealSegments("x <!-- y --> z")).toEqual([
      { text: "x " },
      { text: "<!-- y -->", mark: "comment" },
      { text: " z" },
    ]);
    expect(revealSegments("\u2066\uFEFF\u{E0041}")).toEqual([
      { text: "[U+2066]", mark: "invisible" },
      { text: "[U+FEFF]", mark: "invisible" },
      { text: "[U+E0041]", mark: "invisible" },
    ]);
  });

  it("PRP-04 — lineDiff keeps common lines and marks additions and removals", () => {
    expect(lineDiff("a\nb\nc", "a\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "same", text: "c" },
      { kind: "add", text: "d" },
    ]);
    expect(lineDiff("", "x")).toEqual([{ kind: "add", text: "x" }]);
  });
});
