/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2, PRF-10) — the Profiles list,
 * the New profile modal and the profile editor: header, Instructions,
 * Permissions (group selector, rows, locks, search, save with the diff
 * confirmation), Accounts & data, Clients (move), Delete in use, and the
 * confirm-mode banner. The admin API is stubbed with the contract shapes.
 */
/// <reference lib="dom" />
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const nav = { params: new URLSearchParams("tab=profiles"), push: vi.fn() };
vi.mock("next/navigation", () => ({
  usePathname: () => "/config",
  useSearchParams: () => nav.params,
  useRouter: () => ({ push: nav.push, replace: vi.fn(), refresh: vi.fn() }),
}));

import { ProfilesTab } from "@/../app/config/tabs/profiles";
import { ProfileEditor } from "@/../app/config/tabs/profile-editor/editor";
import { moveChanges } from "@/../app/config/tabs/profile-editor/clients";
import { docNameFor } from "@/../app/config/tabs/profile-editor/instructions";
import { layoutGrid } from "@/../app/config/tabs/profile-editor/permissions";
import {
  clientDisplayName,
  localProfileSummary,
  profileModeTag,
  stateCountsLabel,
} from "@/../app/config/tabs/profile-editor/api";
import type {
  BrainProfile,
  ClientRef,
  DiffResult,
  PermissionsGrid,
  ProfileSummary,
} from "@/../app/config/tabs/profile-editor/api";

const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const claude: ClientRef = {
  id: "dev-claude",
  label: null,
  clientName: "Claude Desktop",
  kind: "oauth",
  lastSeenAt: "2026-11-29T10:00:00.000Z",
  suspended: false,
  mainKey: false,
};
const bot: ClientRef = {
  id: "dev-bot",
  label: "Railway bot",
  clientName: "railway-agent",
  kind: "token",
  lastSeenAt: null,
  suspended: false,
  mainKey: true,
};

function summaries(): ProfileSummary[] {
  return [
    {
      id: "default",
      name: "Main",
      role: "My everyday assistant",
      mode: "full",
      custom: false,
      origin: "migration",
      connectors: null,
      clients: [claude],
    },
    {
      id: "captain",
      name: "Captain",
      role: "Chief of staff",
      mode: "assist",
      custom: true,
      origin: "owner",
      connectors: ["gmail"],
      clients: [bot],
      summary: "6 always allowed · 2 ask you · 1 blocked",
    },
    {
      id: "reader",
      name: "Read only",
      role: null,
      mode: "read",
      custom: false,
      origin: "migration",
      connectors: null,
      clients: [],
    },
  ];
}

function captain(over: Partial<BrainProfile> = {}): BrainProfile {
  return {
    id: "captain",
    name: "Captain",
    role: "Chief of staff",
    mode: "assist",
    rules: { gmail_search: "allow" },
    tools: null,
    connectors: ["gmail"],
    accounts: {},
    skillTags: null,
    contextDocs: ["default", "captain"],
    vaultRead: null,
    vaultWrite: ["Agents/Captain/"],
    budgets: { outbound: 5 },
    approvalTtlSeconds: 3600,
    origin: "owner",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...over,
  };
}

const row = (
  name: string,
  title: string,
  state: "allow" | "approval" | "blocked",
  extra: Partial<PermissionsGrid["groups"][number]["read"][number]> = {}
) => ({
  name,
  title,
  description: `${title} — a longer one-line description`,
  state,
  rule: null,
  locked: false,
  lockReason: null,
  ownApproval: false,
  ...extra,
});

function grid(approvalMode: "link" | "confirm" = "link"): PermissionsGrid {
  return {
    approvalMode,
    groups: [
      {
        id: "gmail",
        label: "Gmail",
        enabled: true,
        configured: true,
        accountsSupported: true,
        accounts: [
          { id: "acc-perso", label: "me@example.com" },
          { id: "acc-work", label: "me@work.example" },
        ],
        read: [
          row("gmail_search", "Search emails", "allow"),
          row("gmail_read", "Read an email", "allow"),
        ],
        write: [
          row("gmail_send", "Send an email", "approval", { ownApproval: true }),
          row("gmail_delete", "Delete an email", "blocked", {
            locked: true,
            lockReason: "Asks first never deletes anything.",
          }),
        ],
      },
      {
        id: "vault",
        label: "Notes",
        category: "brain",
        section: "Memory",
        alwaysOn: false,
        enabled: true,
        configured: true,
        accountsSupported: false,
        accounts: [],
        read: [row("vault_read", "Read a note", "allow")],
        write: [row("vault_write", "Write a note", "approval")],
      },
      {
        id: "context",
        label: "About you",
        category: "brain",
        alwaysOn: true,
        enabled: true,
        configured: true,
        accountsSupported: false,
        accounts: [],
        read: [row("my_context", "Read About you", "allow")],
        write: [],
      },
      {
        id: "memory",
        label: "Facts",
        category: "brain",
        section: "Memory",
        alwaysOn: true,
        enabled: true,
        configured: true,
        accountsSupported: false,
        accounts: [],
        read: [],
        write: [
          row("memory_remember", "Save a fact", "approval", {
            unavailable: { allow: "Asks first proposes facts: you approve each one." },
          }),
          row("memory_forget", "Forget a fact", "approval"),
        ],
      },
      {
        id: "house",
        label: "Doggybrain views",
        category: "doggybrain",
        alwaysOn: true,
        enabled: true,
        configured: true,
        accountsSupported: false,
        accounts: [],
        read: [row("kebab_status", "Show the status", "allow")],
        write: [row("kebab_config", "Change a setting", "blocked")],
      },
      {
        id: "slack",
        label: "Slack",
        enabled: false,
        configured: true,
        accountsSupported: true,
        accounts: [],
        read: [row("slack_search", "Search Slack", "allow")],
        write: [row("slack_send", "Send a message", "approval")],
      },
      {
        id: "notion",
        label: "Notion",
        enabled: false,
        configured: false,
        accountsSupported: true,
        accounts: [],
        read: [],
        write: [],
      },
    ],
  };
}

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function stubApi(
  opts: {
    approvalMode?: "link" | "confirm";
    diff?: DiffResult;
    deleteStatus?: number;
    deleteBody?: unknown;
    profile?: BrainProfile;
  } = {}
) {
  const calls: Call[] = [];
  let profile = opts.profile ?? captain();
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    const method = init?.method ?? "GET";
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    expect(init?.credentials).toBe("include");

    if (url === "/api/admin/profiles" && method === "GET") {
      return Promise.resolve(
        json({
          profiles: summaries(),
          approvalMode: opts.approvalMode ?? "link",
          defaultProfileId: "default",
        })
      );
    }
    if (url === "/api/admin/profiles" && method === "POST") {
      const b = body as { name: string; mode: string };
      return Promise.resolve(json({ profile: captain({ id: "research", name: b.name }) }, 201));
    }
    if (
      url === "/api/admin/profiles/captain/permissions" ||
      url === "/api/admin/profiles/default/permissions"
    ) {
      return Promise.resolve(json(grid(opts.approvalMode)));
    }
    if (url === "/api/admin/profiles/captain/diff") {
      return Promise.resolve(json(opts.diff ?? { clients: [{ client: bot, changes: [] }] }));
    }
    if (url === "/api/admin/profiles/captain") {
      if (method === "PATCH") {
        profile = { ...profile, ...(body as Partial<BrainProfile>) };
        return Promise.resolve(json({ profile }));
      }
      if (method === "DELETE") {
        return Promise.resolve(json(opts.deleteBody ?? {}, opts.deleteStatus ?? 204));
      }
      return Promise.resolve(
        json({
          profile,
          clients: [bot],
          contextDocs: profile.contextDocs.map((name) => ({ name, exists: name !== "captain" })),
        })
      );
    }
    if (url === "/api/admin/devices") return Promise.resolve(json({ ok: true }));
    if (url.startsWith("/api/config/profiles")) {
      if (method === "PUT") return Promise.resolve(json({ ok: true }));
      if (url.includes("history=1")) return Promise.resolve(json({ history: [] }));
      if (url.includes("name=")) return Promise.resolve(json({ content: "" }));
      return Promise.resolve(
        json({
          profiles: [
            { name: "default", bytes: 10, updatedAt: null },
            { name: "work", bytes: 2048, updatedAt: null },
          ],
        })
      );
    }
    return Promise.resolve(json({}));
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

beforeEach(() => {
  nav.params = new URLSearchParams("tab=profiles");
  nav.push.mockReset();
  window.history.replaceState(null, "", "/config?tab=profiles&id=captain");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openEditor(
  view: "permissions" | "data" | "clients" | "instructions" = "permissions"
) {
  render(<ProfileEditor id="captain" />);
  await screen.findByRole("heading", { name: "Captain" });
  if (view !== "instructions") fireEvent.click(screen.getByRole("tab", { name: tabName(view) }));
}
const tabName = (v: string) =>
  v === "permissions" ? "Permissions" : v === "data" ? "Accounts & data" : /^Clients/;

describe("Profile words", () => {
  it("counts states with the right singular and plural", () => {
    expect(stateCountsLabel({ allow: 6, approval: 2, blocked: 1 })).toBe(
      "6 always allowed · 2 ask you · 1 blocked"
    );
    expect(stateCountsLabel({ allow: 1, approval: 1 })).toBe("1 always allowed · 1 asks you");
    expect(stateCountsLabel({})).toBe("");
  });

  it("a local summary and a mode tag that never repeats the name", () => {
    expect(localProfileSummary({ mode: "read", rules: {}, tools: null })).toMatch(/^Reads/);
    expect(localProfileSummary({ mode: "full", rules: { a: "blocked" }, tools: ["a"] })).toBe(
      "2 changes from Acts directly: 1 blocked · limited to a tool list"
    );
    expect(profileModeTag({ name: "Read only", mode: "read", custom: false })).toBeNull();
    expect(clientDisplayName({ ...bot, label: "unnamed" })).toBe("Main key");
    expect(clientDisplayName(bot)).toBe("Railway bot");
    expect(profileModeTag({ name: "Read only", mode: "read", custom: true })).toBe(
      "Custom · based on Read only"
    );
  });
});

describe("Profiles list", () => {
  it("shows one card per profile with mode, role, summary, clients and Default", async () => {
    stubApi();
    render(<ProfilesTab />);
    // The page subtitle explains profiles: no second paragraph in the tab.
    expect(screen.queryByText(/A profile is the brief an AI gets from your brain/)).toBeNull();
    const list = await screen.findByRole("list", { name: "Profiles" });
    const cards = within(list)
      .getAllByRole("listitem")
      .filter((li) => li.parentElement === list);
    expect(cards).toHaveLength(3);
    const main = cards[0]!;
    expect(within(main).getByRole("link", { name: "Main" })).toHaveAttribute(
      "href",
      "/config?tab=profiles&id=default"
    );
    expect(within(main).getByText("Default")).toBeInTheDocument();
    expect(within(main).getByTestId("profile-mode")).toHaveTextContent("Acts directly");
    // Redesign 2026-11: each row shows its mode's leash (Lead dog: the longest).
    expect(main.querySelector('svg[data-leash="full"]')).toHaveAttribute("aria-hidden", "true");
    expect(within(main).getByText("Claude Desktop")).toBeInTheDocument();
    const cap = cards[1]!;
    expect(within(cap).getByTestId("profile-mode")).toHaveTextContent("Asks first");
    expect(within(cap).getByTestId("profile-clients")).toHaveTextContent(/^Custom · \d+ clients?$/);
    expect(cap.querySelector('svg[data-leash="assist"]')).not.toBeNull();
    expect(within(cap).getByText("Chief of staff")).toBeInTheDocument();
    expect(within(cap).getByText("Railway bot")).toBeInTheDocument();
    expect(within(cap).queryByText("Default")).toBeNull();
    expect(within(cap).getByTestId("profile-summary")).toHaveTextContent(
      "6 always allowed · 2 ask you · 1 blocked"
    );
    // No server summary: the mode's sentence.
    expect(within(main).getByTestId("profile-summary")).toHaveTextContent(/Uses every tool/);
    // A migrated profile named like its mode shows the mode once.
    const reader = cards[2]!;
    expect(within(reader).getAllByText("Read only")).toHaveLength(1);
    expect(within(reader).queryByTestId("profile-mode")).toBeNull();
    expect(screen.queryByTestId("confirm-mode-banner")).toBeNull();
  });

  it("shows the confirm-mode banner when Needs approval cannot work", async () => {
    stubApi({ approvalMode: "confirm" });
    render(<ProfilesTab />);
    expect(await screen.findByTestId("confirm-mode-banner")).toHaveTextContent(
      "Needs approval does not work on this hub."
    );
  });

  it("New profile: a name and one of four modes of the same rank, then opens it", async () => {
    const calls = stubApi();
    render(<ProfilesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "New profile" }));
    const dialog = screen.getByRole("dialog", { name: "New profile" });
    const radios = within(dialog).getAllByRole("radio");
    expect(
      radios.map((r) => (r.closest("label") as HTMLElement).querySelector("span span")!.textContent)
    ).toEqual(["Acts directly", "Asks first", "Notes only", "Read only"]);
    expect(within(dialog).getByText(/For a client nobody watches/)).toBeInTheDocument();
    const create = within(dialog).getByRole("button", { name: "Create profile" });
    expect(create).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Research" } });
    expect(create).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("radio", { name: /Read only/ }));
    fireEvent.click(create);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/config?tab=profiles&id=research"));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      name: "Research",
      mode: "read",
    });
  });

  it("opens the editor for ?id=", async () => {
    stubApi();
    nav.params = new URLSearchParams("tab=profiles&id=captain");
    render(<ProfilesTab />);
    expect(
      await screen.findByRole("heading", { name: "Captain" }, { timeout: 5000 })
    ).toBeInTheDocument();
  });
});

describe("Profile editor — tabs on a phone", () => {
  it("a fade shows that more tabs are off to the side, and every tab stays reachable", async () => {
    const sw = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
    const cw = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true,
      get: () => 600,
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 360,
    });
    try {
      stubApi();
      render(<ProfileEditor id="captain" />);
      await screen.findByRole("heading", { name: "Captain" });
      expect(await screen.findByTestId("tabs-fade-end")).toHaveAttribute("aria-hidden", "true");
      expect(screen.getByRole("tab", { name: /^Clients/ })).toBeInTheDocument();
    } finally {
      if (sw) Object.defineProperty(HTMLElement.prototype, "scrollWidth", sw);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth;
      if (cw) Object.defineProperty(HTMLElement.prototype, "clientWidth", cw);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    }
  });
});

describe("Profile editor — header", () => {
  it("shows name, role, mode and clients count, and stages a rename", async () => {
    const calls = stubApi();
    await openEditor("instructions");
    expect(screen.getByText("Chief of staff")).toBeInTheDocument();
    expect(screen.getByTestId("profile-meta")).toHaveTextContent(
      "Custom · based on Asks first · 1 client"
    );
    expect(screen.getByRole("link", { name: "All profiles" })).toHaveAttribute(
      "href",
      "/config?tab=profiles"
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit name and role" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Captain Doggybrain" } });
    expect(screen.getByTestId("save-bar")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    // No client changes what it can do: saved without a confirmation.
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ name: "Captain Doggybrain" });
    expect(await screen.findByText("Changes saved")).toBeInTheDocument();
  });

  it("Delete refused while clients use it: lists them and points to Clients", async () => {
    stubApi({ deleteStatus: 409, deleteBody: { error: "profile_in_use", clients: [bot] } });
    await openEditor("instructions");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete the profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Captain is still in use" });
    expect(within(dialog).getByTestId("in-use-clients")).toHaveTextContent("Railway bot");
    fireEvent.click(within(dialog).getByRole("button", { name: "Show its clients" }));
    expect(screen.getByRole("tab", { name: /^Clients/ })).toHaveAttribute("aria-selected", "true");
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("says the profile includes About you, links to it, and how its instructions add on top", async () => {
    stubApi();
    await openEditor("permissions");
    const line = screen.getByTestId("about-you-line");
    expect(line).toHaveTextContent("Includes About you, then its own instructions on top.");
    expect(within(line).getByRole("link", { name: "About you" })).toHaveAttribute(
      "href",
      "/config?tab=profile"
    );
    fireEvent.click(within(line).getByRole("button", { name: "Edit instructions" }));
    expect(screen.getByRole("tab", { name: "Instructions" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  it("an empty document list reads About you: shown included, and it cannot be left out alone", async () => {
    stubApi({ profile: captain({ contextDocs: [] }) });
    await openEditor("instructions");
    expect(screen.getByTestId("about-you-line")).toHaveTextContent(
      "Includes About you, no instructions of its own yet."
    );
    const about = screen.getByRole("checkbox", { name: /Include About you/ });
    expect(about).toBeChecked();
    expect(about).toBeDisabled();
  });

  it("a profile without About you says so", async () => {
    stubApi({ profile: captain({ contextDocs: ["captain"] }) });
    await openEditor("instructions");
    expect(screen.getByTestId("about-you-line")).toHaveTextContent(
      "Does not read About you: only its own instructions."
    );
  });

  it("Delete goes back to the list when it works", async () => {
    stubApi();
    await openEditor("instructions");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete the profile" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/config?tab=profiles"));
  });
});

describe("Profile editor — Instructions", () => {
  it("orders About you then the profile's own docs, and stages the About you toggle", async () => {
    const calls = stubApi();
    await openEditor("instructions");
    const about = screen.getByRole("checkbox", { name: /Include About you/ });
    expect(about).toBeChecked();
    expect(screen.getByRole("list", { name: "Instructions for this profile" })).toHaveTextContent(
      "captain"
    );
    expect(screen.getByText("Not written yet")).toBeInTheDocument();
    // The editor of a single doc is open: it saves its text on its own.
    fireEvent.change(await screen.findByLabelText("Text of captain"), {
      target: { value: "# Role" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save text" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      name: "captain",
      content: "# Role",
    });
    // An existing doc can be added; the list is staged.
    fireEvent.change(screen.getByLabelText("Or use an existing document"), {
      target: { value: "work" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(about);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({
      contextDocs: ["captain", "work"],
    });
  });

  it("names a new instructions doc after the profile", () => {
    expect(docNameFor("Captain", [])).toBe("captain");
    expect(docNameFor("captain", ["captain"])).toBe("captain-2");
    expect(docNameFor("default", [])).toBe("default-brief");
    expect(docNameFor("Équipe ventes!", [])).toBe("quipe-ventes");
  });
});

describe("Profile editor — Permissions", () => {
  it("groups the tools like the sidebar: Your brain, Connectors, Doggybrain (folded), then Not connected", async () => {
    stubApi();
    await openEditor();
    const sections = Array.from(document.querySelectorAll("[data-section]")).map((el) =>
      el.getAttribute("data-section")
    );
    expect(sections).toEqual(["brain", "connector", "doggybrain"]);
    const brain = screen.getByRole("region", { name: "Your brain" });
    // About you, then Memory (Notes and Facts), whatever the server's order.
    expect(
      Array.from(brain.querySelectorAll("[data-brain-section]")).map((el) =>
        el.getAttribute("data-brain-section")
      )
    ).toEqual(["About you", "Memory"]);
    expect(
      Array.from(brain.querySelectorAll("[data-connector]")).map((el) =>
        el.getAttribute("data-connector")
      )
    ).toEqual(["context", "vault", "memory"]);
    // Always-on brain parts have no switch; the vault has one.
    expect(screen.queryByRole("switch", { name: /About you/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Facts/ })).toBeNull();
    expect(screen.getByRole("switch", { name: "Use Notes in this profile" })).toBeInTheDocument();
    // Connectors: set-up apps only, each with its switch.
    const apps = screen.getByRole("region", { name: "Connectors" });
    expect(
      Array.from(apps.querySelectorAll("[data-connector]")).map((el) =>
        el.getAttribute("data-connector")
      )
    ).toEqual(["gmail", "slack"]);
    expect(screen.getByRole("switch", { name: "Use Slack in this profile" })).toHaveAttribute(
      "aria-checked",
      "false"
    );
    expect(screen.getByText("Not used by this profile")).toBeInTheDocument();
    // Doggybrain is folded.
    const dog = screen.getByRole("region", { name: "Doggybrain" });
    const dogToggle = within(dog).getByRole("button", { name: /^Doggybrain/ });
    expect(dogToggle).toHaveAttribute("aria-expanded", "false");
    expect(dog.querySelector('[data-connector="house"]')).toBeNull();
    fireEvent.click(dogToggle);
    expect(dog.querySelector('[data-connector="house"]')).not.toBeNull();
    // Not connected, folded at the bottom.
    fireEvent.click(screen.getByRole("button", { name: "Not connected (1)" }));
    expect(screen.getByText("Notion")).toBeInTheDocument();
  });

  it("layoutGrid: sections by category, Your brain by sub-section, Not connected apart", () => {
    const groups = grid().groups;
    const legacy = { ...groups[0]!, id: "brain", label: "Your brain" };
    const old = { ...groups[0]!, id: "linear", label: "Linear", category: undefined };
    const unset = { ...groups[3]!, id: "slackless", category: "brain" as const, configured: false };
    const { sections, notConnected } = layoutGrid([legacy, ...groups, old, unset]);
    expect(sections.brain.map((g) => g.id)).toEqual(["context", "vault", "memory"]);
    // No category (an older server) = a connector; the old "brain" pseudo-group is dropped.
    expect(sections.connector.map((g) => g.id)).toEqual(["gmail", "slack", "linear"]);
    expect(sections.doggybrain.map((g) => g.id)).toEqual(["house"]);
    expect(notConnected.map((g) => g.id)).toEqual(["notion", "slackless"]);
  });

  it("each group sums up its rules over the apps this profile uses", async () => {
    stubApi();
    await openEditor();
    const summaryOf = (name: string) =>
      within(screen.getByRole("region", { name })).getAllByTestId("section-summary")[0];
    // Your brain: Read a note, Read About you (allow) · Write a note, Save/Forget a fact (ask).
    expect(summaryOf("Your brain")).toHaveTextContent("2 always allowed · 3 ask you");
    // Connectors: Gmail only (Slack is off) — 2 allowed, 1 asks, 1 blocked; 1 off.
    expect(summaryOf("Connectors")).toHaveTextContent(
      "2 always allowed · 1 asks you · 1 blocked · 1 off"
    );
    expect(summaryOf("Doggybrain")).toHaveTextContent("1 always allowed · 1 blocked");
  });

  it("shows a locked row with its reason and the Review before sending note", async () => {
    stubApi();
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: /^Gmail/ }));
    const locked = document.querySelector('[data-tool="gmail_delete"]') as HTMLElement;
    expect(within(locked).getByTestId("lock-reason")).toHaveTextContent(
      "Asks first never deletes anything."
    );
    expect(within(locked).queryByRole("button")).toBeNull();
    expect(within(locked).getByText("Blocked")).toBeInTheDocument();
    const send = document.querySelector('[data-tool="gmail_send"]') as HTMLElement;
    expect(
      within(send).getByText("Emails and messages also follow Review before sending")
    ).toBeInTheDocument();
  });

  it("group selector shows Mixed or the common state and sets every unlocked row", async () => {
    stubApi();
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: /^Gmail/ }));
    expect(
      screen.getByRole("button", { name: "All read-only tools of Gmail: Always allow" })
    ).toBeInTheDocument();
    // Write tools: send (approval) is the only unlocked one → its state.
    const write = screen.getByRole("button", { name: "All write tools of Gmail: Needs approval" });
    fireEvent.click(
      screen.getByRole("button", { name: "Permission for Search emails: Always allow" })
    );
    fireEvent.click(screen.getByRole("radio", { name: /Blocked/ }));
    expect(
      screen.getByRole("button", { name: "All read-only tools of Gmail: Mixed" })
    ).toBeInTheDocument();
    fireEvent.click(write);
    const panel = document.getElementById(write.getAttribute("aria-controls")!)!;
    expect(within(panel).getByText("Runs without asking")).toBeInTheDocument();
    expect(
      within(panel).getByText(
        "Each call waits until you approve it in Inbox. The AI is told to ask you."
      )
    ).toBeInTheDocument();
    expect(within(panel).getByText("Hidden from clients using this profile")).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("radio", { name: /Always allow/ }));
    expect(
      screen.getByRole("button", { name: "Permission for Send an email: Always allow" })
    ).toBeInTheDocument();
    // The locked delete row did not move.
    expect(
      within(document.querySelector('[data-tool="gmail_delete"]') as HTMLElement).getByText(
        "Blocked"
      )
    ).toBeInTheDocument();
    expect(screen.getAllByText("Changed")).toHaveLength(2);
  });

  it("a group selector also saves the group's rule, for tools the app adds later", async () => {
    const calls = stubApi();
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: /^Gmail/ }));
    const write = screen.getByRole("button", { name: "All write tools of Gmail: Needs approval" });
    fireEvent.click(write);
    const panel = document.getElementById(write.getAttribute("aria-controls")!)!;
    fireEvent.click(within(panel).getByRole("radio", { name: /Blocked/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/diff"))).toBe(true));
    const patch = (
      calls.find((c) => c.url.endsWith("/diff"))!.body as { patch: Record<string, unknown> }
    ).patch;
    expect(patch.groupRules).toEqual({ "gmail:write": "blocked" });
    expect(patch.rules).toMatchObject({ gmail_send: "blocked" });
  });

  it("disables the states a tool cannot take and shows why; a group skips those rows", async () => {
    stubApi();
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: /^Facts/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Permission for Save a fact: Needs approval" })
    );
    expect(screen.getByRole("radio", { name: /Always allow/ })).toBeDisabled();
    expect(
      screen.getByText("Asks first proposes facts: you approve each one.")
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Blocked/ })).toBeEnabled();
    fireEvent.keyDown(screen.getByRole("radio", { name: /Needs approval/ }), { key: "Escape" });
    // The Facts write group: Always allow stays possible (Forget a fact can take it).
    fireEvent.click(
      screen.getByRole("button", { name: "All write tools of Facts: Needs approval" })
    );
    const allow = screen.getByRole("radio", { name: /Always allow/ });
    expect(allow).toBeEnabled();
    fireEvent.click(allow);
    expect(
      screen.getByRole("button", { name: "Permission for Forget a fact: Always allow" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Permission for Save a fact: Needs approval" })
    ).toBeInTheDocument();
  });

  it("search filters tools across connectors", async () => {
    stubApi();
    await openEditor();
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "send an" } });
    expect(
      screen.getByRole("button", { name: /Permission for Send an email/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Permission for Search emails/ })).toBeNull();
    expect(screen.queryByText("Your brain")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "zzz" } });
    expect(screen.getByRole("status")).toHaveTextContent("No tool matches");
  });

  it("save: posts the draft to /diff, lists what clients gain and lose, then PATCHes", async () => {
    const diff: DiffResult = {
      clients: [
        {
          client: bot,
          changes: [
            { tool: "gmail_send", from: "approval", to: "allow" },
            { tool: "gmail_search", from: "allow", to: "blocked" },
            { tool: "gmail_read", from: "allow", to: "approval" },
          ],
        },
      ],
    };
    const calls = stubApi({ diff });
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: /^Gmail/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Permission for Send an email: Needs approval" })
    );
    fireEvent.click(screen.getByRole("radio", { name: /Always allow/ }));
    fireEvent.click(screen.getByRole("switch", { name: "Use Slack in this profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = await screen.findByRole("dialog", { name: "Save these changes?" });
    const summary = within(dialog).getByTestId("diff-summary");
    expect(summary).toHaveTextContent("Railway bot");
    // Grouped by where each tool goes, by title.
    const group = (to: string) => summary.querySelector(`[data-change="${to}"]`) as HTMLElement;
    expect(group("approval")).toHaveTextContent("Will ask you first:Read an email");
    expect(group("blocked")).toHaveTextContent("Can no longer:Search emails");
    expect(group("allow")).toHaveTextContent("Can now:Send an email");
    expect(summary).not.toHaveTextContent("gmail_");
    const expected = {
      // Always-on parts (About you, Facts, Doggybrain views) never enter the list.
      connectors: ["gmail", "vault", "slack"],
      rules: { gmail_search: "allow", gmail_send: "allow" },
    };
    expect(calls.find((c) => c.url.endsWith("/diff"))!.body).toEqual({ patch: expected });
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual(expected);
    await waitFor(() => expect(screen.queryByTestId("save-bar")).toBeNull());
  });

  it("choosing a mode asks first (it resets the permissions) and saves it alone", async () => {
    const calls = stubApi();
    await openEditor();
    fireEvent.click(screen.getByRole("radio", { name: /Read only/ }));
    const dialog = screen.getByRole("dialog", { name: "Switch to Read only?" });
    expect(within(dialog).getByText("This resets the permissions below.")).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "Switch to Read only" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ mode: "read" });
  });

  it("a Custom profile says how far it is from its mode and can reset to it", async () => {
    const calls = stubApi({
      profile: captain({
        rules: { gmail_search: "allow", gmail_send: "blocked" },
        groupRules: { "slack:write": "approval" },
        tools: ["gmail_search"],
      }),
    });
    await openEditor();
    const note = screen.getByTestId("custom-note");
    expect(note).toHaveTextContent("Custom: 4 tools changed from Asks first.");
    fireEvent.click(within(note).getByRole("button", { name: "Reset to Asks first" }));
    const dialog = screen.getByRole("dialog", { name: "Reset to Asks first?" });
    expect(within(dialog).getByText("This resets the permissions below.")).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "Reset to Asks first" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ mode: "assist" });
  });

  it("rows show the title with the raw tool id under it; summaries count each state", async () => {
    stubApi();
    await openEditor();
    const notes = document.querySelector('[data-connector="vault"]') as HTMLElement;
    expect(notes).toHaveTextContent("1 always allowed · 1 asks you");
    fireEvent.click(within(notes).getByRole("button", { name: /^Notes/ }));
    const row = document.querySelector('[data-tool="vault_write"]') as HTMLElement;
    expect(within(row).getByText("Write a note")).toBeInTheDocument();
    expect(within(row).getByTestId("tool-id")).toHaveTextContent("vault_write");
  });

  it("in confirm mode, Needs approval cannot be chosen and the banner says why", async () => {
    stubApi({ approvalMode: "confirm" });
    await openEditor();
    expect(screen.getByTestId("confirm-mode-banner")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^About you/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Permission for Read About you: Always allow" })
    );
    expect(screen.getByRole("radio", { name: /Needs approval/ })).toBeDisabled();
  });
});

describe("Profile editor — Accounts & data", () => {
  it("stages accounts, note folders, skill tags and limits (Asks first)", async () => {
    const calls = stubApi();
    await openEditor("data");
    fireEvent.click(screen.getByRole("radio", { name: "Only…" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "me@work.example" }));
    fireEvent.click(screen.getByRole("radio", { name: "Only these folders" }));
    fireEvent.change(screen.getByLabelText("Folders"), {
      target: { value: "Projects/, Clients/" },
    });
    fireEvent.change(screen.getByLabelText("Work folder"), { target: { value: "Agents/Cap/" } });
    fireEvent.click(screen.getByRole("radio", { name: "Only skills with these tags" }));
    fireEvent.change(screen.getByLabelText("Tags"), { target: { value: "work" } });
    fireEvent.change(screen.getByLabelText("Sends or invites per day"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("An approval stays valid for"), {
      target: { value: "900" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({
      accounts: { gmail: ["acc-work"] },
      vaultRead: ["Projects/", "Clients/"],
      vaultWrite: ["Agents/Cap/"],
      skillTags: ["work"],
      budgets: { outbound: 3 },
      approvalTtlSeconds: 900,
    });
  });

  it("other modes have no Limits and their notes write follows the mode", async () => {
    stubApi({ profile: captain({ mode: "full" }) });
    await openEditor("data");
    expect(screen.queryByRole("heading", { name: "Limits" })).toBeNull();
    expect(screen.getByText(/Same as the mode \(Acts directly\)/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Work folder")).toBeNull();
  });
});

describe("Profile editor — Clients", () => {
  it("moves a client after a confirmation that says what it gains and loses", async () => {
    const calls = stubApi();
    await openEditor("clients");
    expect(
      screen.getByText(/This is your main key: it also opens your dashboard/)
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Move Railway bot to another profile"), {
      target: { value: "default" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    const dialog = await screen.findByRole("dialog", { name: "Move Railway bot to Main?" });
    const confirm = within(dialog).getByRole("button", { name: "Move the client" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(calls.find((c) => c.url === "/api/admin/devices")?.body).toEqual({
        action: "set-profile-id",
        id: "dev-bot",
        profileId: "default",
      })
    );
  });

  it("compares two grids, a connector off counting as blocked", () => {
    const a = grid().groups;
    const b = grid().groups.map((g) => (g.id === "slack" ? { ...g, enabled: true } : g));
    expect(moveChanges(a, b)).toEqual([
      { tool: "Search Slack", from: "blocked", to: "allow" },
      { tool: "Send a message", from: "blocked", to: "approval" },
    ]);
  });
});
