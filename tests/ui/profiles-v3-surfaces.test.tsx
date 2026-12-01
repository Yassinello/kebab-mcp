/**
 * @vitest-environment jsdom
 */
/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2, PRF-13) — the surfaces that
 * name a client's profile and the post-update and setup steps:
 *   - Overview: the one-time "Your AI clients now use profiles" card (name +
 *     role, PATCH of `default`; the bot-on-main-key line opens the bot
 *     flow); the name typed in the setup wizard is saved on `default`;
 *     assistant cards read "Captain · Railway bot";
 *   - Activity and Inbox: "Captain · Railway bot";
 *   - Setup wizard: "Name your assistant" leaves the name for the dashboard.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { OverviewTab } from "../../app/config/tabs/overview";
import { ActivityTab } from "../../app/config/tabs/activity";
import { InboxTab } from "../../app/config/tabs/inbox";
import { NameAssistantPanel } from "../../app/welcome/steps/test";
import { UPGRADE_DISMISS_KEY } from "../../app/config/tabs/overview/profiles-upgrade";
import { PENDING_ASSISTANT_KEY } from "../../app/components/pending-assistant";

interface Call {
  method: string;
  url: string;
  body: unknown;
}
let calls: Call[] = [];
let unattended: { client: string; reason: string } | null = null;
let profilesStatus = 200;
let defaultOverride: Record<string, unknown> = {};
let extraDevices: Record<string, unknown>[] = [];

const bot = {
  tokenId: "0a1b2c3d",
  deviceId: "dev_bot",
  label: "Railway bot",
  profileId: "captain",
  profileName: "Captain",
};
const defaultProfile = {
  id: "default",
  name: "Assistant",
  role: null,
  mode: "full",
  custom: false,
  origin: "builtin",
  connectors: null,
  clients: [],
};

function reply(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: () => Promise.resolve(body) } as unknown as Response;
}

beforeEach(() => {
  calls = [];
  unattended = null;
  profilesStatus = 200;
  defaultOverride = {};
  extraDevices = [];
  localStorage.clear();
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (method !== "GET") return reply(200, { ok: true, profile: defaultProfile });
    if (url.includes("/api/admin/profiles")) {
      return reply(profilesStatus, {
        profiles: [{ ...defaultProfile, ...defaultOverride }],
        approvalMode: "link",
        defaultProfileId: "default",
      });
    }
    if (url.includes("/api/admin/devices")) {
      return reply(200, { devices: [bot, ...extraDevices], main: { unattended } });
    }
    if (url.includes("/api/admin/assistants")) {
      return reply(200, {
        assistants: [
          {
            id: "dev_bot",
            name: "Railway bot",
            state: "active",
            lastCallAt: null,
            today: {},
            waiting: {},
            budget: [],
          },
        ],
      });
    }
    if (url.includes("/api/admin/audit/devices")) {
      return reply(200, {
        events: [
          {
            id: "0000000000001-aaaaaaaa",
            deviceId: "dev_bot",
            at: new Date().toISOString(),
            kind: "tool_call",
            tool: "memory_remember",
            effect: "memory",
            outcome: "proposed",
          },
        ],
      });
    }
    if (url.includes("/api/admin/approvals")) {
      return reply(200, {
        pending: [
          {
            id: "a".repeat(32),
            tool: "gmail_send",
            deviceId: "dev_bot",
            requestedBy: "Railway bot",
            tenant: null,
            status: "pending",
            createdAt: Date.now(),
            expiresAt: Date.now() + 900_000,
            preview: { recipient: "Jane", text: "Hi" },
          },
        ],
        history: [],
      });
    }
    if (url.includes("/api/config/proposals")) return reply(200, { proposals: [], stats: null });
    return reply(404, {});
  });
});

const patches = () => calls.filter((c) => c.method === "PATCH");

describe("Overview — after the update", () => {
  it("asks to name the main profile once; Save patches default and hides the card for good", async () => {
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const card = await screen.findByTestId("profiles-upgrade");
    expect(
      within(card).getByRole("heading", {
        name: "Your AI clients now use profiles. Name your main profile.",
      })
    ).toBeTruthy();
    expect(within(card).getByLabelText("Name")).toHaveValue("Assistant");
    fireEvent.change(within(card).getByLabelText(/Role/), { target: { value: "chief of staff" } });
    fireEvent.change(within(card).getByLabelText("Name"), { target: { value: "Captain" } });
    fireEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(patches()).toEqual([
        {
          method: "PATCH",
          url: "/api/admin/profiles/default",
          body: { name: "Captain", role: "chief of staff" },
        },
      ])
    );
    await waitFor(() => expect(screen.queryByTestId("profiles-upgrade")).toBeNull());
    expect(localStorage.getItem(UPGRADE_DISMISS_KEY)).toBe("1");
  });

  it("stays hidden once dismissed, and when the server has no profiles", async () => {
    localStorage.setItem(UPGRADE_DISMISS_KEY, "1");
    const { unmount } = render(<OverviewTab baseUrl="https://house.example.org" />);
    await screen.findByTestId("assistant-card");
    expect(screen.queryByTestId("profiles-upgrade")).toBeNull();
    unmount();
    localStorage.clear();
    profilesStatus = 404;
    render(<OverviewTab baseUrl="https://house.example.org" />);
    await screen.findByTestId("assistant-card");
    expect(screen.queryByTestId("profiles-upgrade")).toBeNull();
  });

  it("Not now hides it", async () => {
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const card = await screen.findByTestId("profiles-upgrade");
    fireEvent.click(within(card).getByRole("button", { name: "Not now" }));
    expect(screen.queryByTestId("profiles-upgrade")).toBeNull();
    expect(patches()).toEqual([]);
  });

  it("a bot on the main key: its own profile and key, through the bot flow", async () => {
    unattended = { client: "Claude Code", reason: "schedule" };
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const line = await screen.findByTestId("profiles-upgrade-bot");
    expect(line).toHaveTextContent(
      "Your bot shares your main key. Give it its own profile and key. Claude Code looks like one."
    );
    fireEvent.click(within(line).getByRole("button", { name: "Give it its own key" }));
    expect(await screen.findByText("New chief of staff")).toBeTruthy();
  });

  it("hidden once the main profile has its own name or a role; the bot line stays alone", async () => {
    defaultOverride = { name: "Captain" };
    const { unmount } = render(<OverviewTab baseUrl="https://house.example.org" />);
    await screen.findByTestId("assistant-card");
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes("/api/admin/profiles"))).toBe(true)
    );
    expect(screen.queryByTestId("profiles-upgrade")).toBeNull();
    unmount();
    defaultOverride = { role: "chief of staff" };
    unattended = { client: "night-runner", reason: "server" };
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const card = await screen.findByTestId("profiles-upgrade");
    expect(within(card).queryByLabelText("Name")).toBeNull();
    expect(within(card).getByTestId("profiles-upgrade-bot")).toHaveTextContent(
      "night-runner looks like one."
    );
    fireEvent.click(within(card).getByRole("button", { name: "Not now" }));
    expect(screen.queryByTestId("profiles-upgrade")).toBeNull();
  });

  it("no bot line without the server's main-key signal", async () => {
    unattended = { client: "e2e" } as unknown as { client: string; reason: string };
    render(<OverviewTab baseUrl="https://house.example.org" />);
    await screen.findByTestId("profiles-upgrade");
    await waitFor(() => expect(calls.some((c) => c.url.includes("/api/admin/devices"))).toBe(true));
    expect(screen.queryByTestId("profiles-upgrade-bot")).toBeNull();
  });

  it("saves the name typed in the setup wizard on default, and skips the card", async () => {
    localStorage.setItem(PENDING_ASSISTANT_KEY, JSON.stringify({ name: "Jarvis", role: "" }));
    render(<OverviewTab baseUrl="https://house.example.org" />);
    await waitFor(() =>
      expect(patches()).toEqual([
        {
          method: "PATCH",
          url: "/api/admin/profiles/default",
          body: { name: "Jarvis", role: "" },
        },
      ])
    );
    expect(localStorage.getItem(PENDING_ASSISTANT_KEY)).toBeNull();
    await screen.findByTestId("assistant-card");
    expect(screen.queryByTestId("profiles-upgrade")).toBeNull();
  });

  it("names the profile with the client on an assistant card", async () => {
    localStorage.setItem(UPGRADE_DISMISS_KEY, "1");
    render(<OverviewTab baseUrl="https://house.example.org" />);
    const card = await screen.findByTestId("assistant-card");
    await waitFor(() =>
      expect(within(card).getByRole("heading")).toHaveTextContent("Captain · Railway bot")
    );
    expect(within(card).getByTestId("assistant-profile")).toHaveTextContent(
      "Uses the profile Captain"
    );
    expect(within(card).getByRole("link", { name: "Captain" })).toHaveAttribute(
      "href",
      "/config?tab=profiles&id=captain"
    );
    expect(within(card).getByTestId("assistant-last-call")).toHaveTextContent("Not connected yet");
  });

  it("an Asks first client missing from the assistants list, never called: Not connected yet", async () => {
    localStorage.setItem(UPGRADE_DISMISS_KEY, "1");
    extraDevices = [
      { tokenId: "0e0e0e0e", deviceId: "dev_new", label: "New bot", access: "assist" },
    ];
    render(<OverviewTab baseUrl="https://house.example.org" />);
    await waitFor(() => expect(screen.getAllByTestId("assistant-card")).toHaveLength(2));
    const card = screen.getAllByTestId("assistant-card")[1]!;
    expect(card).toHaveTextContent("New bot");
    expect(card).toHaveTextContent("Not connected yet");
  });
});

describe("Activity and Inbox name the profile with the client", () => {
  it("Activity: 'Captain · Railway bot proposed a fact'", async () => {
    render(<ActivityTab />);
    const item = await screen.findByTestId("activity-item");
    expect(item.querySelector("p")?.textContent).toBe("Captain · Railway bot proposed a fact");
  });

  it("Inbox: 'Captain · Railway bot asked to …'", async () => {
    render(<InboxTab />);
    const list = await screen.findByRole("list", { name: "Inbox" });
    await waitFor(() => expect(list).toHaveTextContent("Captain · Railway bot asked to"));
  });
});

describe("Setup wizard — Name your assistant", () => {
  it("leaves the name and role for the dashboard to save on the default profile", () => {
    render(<NameAssistantPanel />);
    const panel = screen.getByRole("region", { name: "Name your assistant" });
    expect(within(panel).getByLabelText("Name")).toHaveValue("Chief of Staff");
    fireEvent.change(within(panel).getByLabelText("Name"), { target: { value: "Captain" } });
    fireEvent.change(within(panel).getByLabelText(/Role/), { target: { value: "chief of staff" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Save the name" }));
    expect(JSON.parse(localStorage.getItem(PENDING_ASSISTANT_KEY)!)).toEqual({
      name: "Captain",
      role: "chief of staff",
    });
    expect(within(panel).getByRole("status")).toHaveTextContent(
      "Saved. Your dashboard applies it when you open it."
    );
  });
});
