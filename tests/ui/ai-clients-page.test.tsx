/**
 * @vitest-environment jsdom
 */
/**
 * AI clients (2026-11) — the "AI clients" page (app/config/tabs/devices.tsx):
 *   - the main key first: name (editable), the clients detected on it and
 *     its last call, full access, Rotate behind a warning that names them;
 *   - dedicated keys and OAuth sign-ins, each with detected clients and
 *     last call at first glance, everything else in the opened row;
 *   - one "Connect a client" button and its three paths in plain words;
 *   - the chief-of-staff flow ends on concrete hand-off instructions;
 *   - a calm callout when an assistant seems to use the main key.
 * Profiles v3 (PRF-11): each row names its profile (a link) with its mode;
 * "Change profile" confirms old and new profile then posts set-profile-id;
 * per-client settings only for "Custom settings" rows; the main key and a
 * shared key say their profile's limits need a connection of their own;
 * Connect a client asks "Which profile".
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DevicesTab } from "../../app/config/tabs/devices";
import { DevicePresetModal } from "../../app/config/tabs/device-preset-modal";
import { usedByLine } from "../../app/config/tabs/device-clients";

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const H = 3_600_000;

const mainRow = {
  tokenId: "b007b007",
  label: "unnamed",
  createdAt: "unknown",
  lastSeenAt: null,
  connectors: null,
  kind: "token",
  access: "full",
  main: true,
  source: "bootstrap",
  profileId: "default",
  profileName: "Assistant",
  lastActivityAt: ago(2 * H),
  clients: [
    {
      name: "Claude Desktop",
      kind: "app",
      calls: 40,
      firstSeen: ago(90 * H),
      lastSeen: ago(2 * H),
    },
    { name: "ChatGPT", kind: "app", calls: 5, firstSeen: ago(50 * H), lastSeen: ago(5 * H) },
    { name: "Claude Code", kind: "cli", calls: 80, firstSeen: ago(80 * H), lastSeen: ago(9 * H) },
  ],
};
const deviceRow = {
  tokenId: "0a1b2c3d",
  label: "Laptop Cursor",
  createdAt: "2026-11-01T00:00:00Z",
  lastSeenAt: null,
  connectors: null,
  kind: "token",
  access: "full",
  profileId: "default",
  profileName: "Assistant",
  lastActivityAt: ago(30 * 60_000),
  clients: [
    { name: "Cursor", kind: "app", calls: 7, firstSeen: ago(H), lastSeen: ago(30 * 60_000) },
  ],
};
const oauthRow = {
  tokenId: "0e0e0e0e",
  label: "ChatGPT",
  createdAt: "2026-11-02T00:00:00Z",
  lastSeenAt: null,
  connectors: null,
  kind: "oauth",
  access: "memory",
  lastActivityAt: null,
  clients: [],
  profileId: "notes",
  profileName: "Notes",
};
const customRow = {
  tokenId: "0c0c0c0c",
  label: "Old script",
  createdAt: "2026-10-02T00:00:00Z",
  lastSeenAt: null,
  connectors: ["github"],
  kind: "token",
  access: "read",
  lastActivityAt: null,
  clients: [],
  profileId: null,
  profileName: null,
};
const summary = (id: string, name: string, mode: string) => ({
  id,
  name,
  role: null,
  mode,
  custom: false,
  origin: id === "default" ? "builtin" : "owner",
  connectors: null,
  clients: [],
});
const PROFILES = [
  summary("default", "Assistant", "full"),
  summary("notes", "Notes", "memory"),
  summary("captain", "Captain", "assist"),
];
const grid = (state: string) => ({
  approvalMode: "link",
  groups: [
    {
      id: "google",
      label: "Google",
      enabled: true,
      configured: true,
      accountsSupported: true,
      accounts: [],
      read: [],
      write: [
        {
          name: "gmail_send",
          title: "Send an email",
          description: "",
          state,
          rule: null,
          locked: false,
          lockReason: null,
          ownApproval: true,
        },
      ],
    },
  ],
});

let unattended: { client: string; reason: string } | null = null;
let postBodies: Record<string, unknown>[] = [];
const NEW_KEY = "kbm_" + "5".repeat(64);

beforeEach(() => {
  unattended = null;
  postBodies = [];
  vi.stubGlobal("confirm", () => true);
  vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
    if (init?.method === "POST") {
      const b = JSON.parse(String(init.body)) as Record<string, unknown>;
      postBodies.push(b);
      const body =
        b.action === "rotate"
          ? { newToken: "f".repeat(64), newTokenId: "12345678" }
          : b.action === "create-key"
            ? { token: NEW_KEY, tokenId: "deadbeef" }
            : b.name
              ? { profile: { id: "work", name: b.name, mode: b.mode } }
              : { ok: true };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    }
    const u = String(url);
    const body = u.includes("/api/admin/devices")
      ? { devices: [mainRow, deviceRow, oauthRow, customRow], main: { ...mainRow, unattended } }
      : u.endsWith("/permissions")
        ? grid(u.includes("/captain/") ? "approval" : "allow")
        : u.includes("/api/admin/profiles")
          ? { profiles: PROFILES, approvalMode: "link", defaultProfileId: "default" }
          : {};
    return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
  });
});

describe("AI clients page — first glance", () => {
  it("the main key first: its clients, last call and full access; no separate add buttons", async () => {
    render(<DevicesTab baseUrl="https://house.example.org" />);
    const main = await screen.findByTestId("main-key");
    expect(within(main).getByRole("heading", { name: "Main key" })).toBeTruthy();
    expect(within(main).getByTestId("main-key-clients")).toHaveTextContent(
      "Used by Claude Desktop, ChatGPT and Claude Code · last call 2h ago"
    );
    // Profiles v3: its profile instead of a level, and the main-key note.
    expect(await within(main).findByTestId("device-profile")).toHaveTextContent(
      "Profile Assistant · Acts directly"
    );
    expect(within(main).getByRole("link", { name: "Assistant" })).toHaveAttribute(
      "href",
      "/config?tab=profiles&id=default"
    );
    expect(within(main).getByTestId("shared-key-note")).toHaveTextContent(
      "This is your main key: it also opens your dashboard, so it can undo its profile's limits. Give this client its own connection to make them stick."
    );
    expect(within(main).queryByTestId("access-badge")).toBeNull();
    expect(screen.getByRole("heading", { name: "Keys and sign-ins" })).toBeTruthy();
    // Redesign 2026-11: "Connect an AI client" is the page header's primary
    // button (app/config/page.tsx), a link to ?connect=1.
    expect(screen.queryByRole("button", { name: "Connect a client" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add device/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Chief of staff/ })).toBeNull();
  });

  it("dedicated keys and sign-ins: name, type, clients and last call; details behind the row", async () => {
    render(<DevicesTab />);
    await screen.findByText("Laptop Cursor");
    const lines = screen.getAllByTestId("device-line").map((l) => l.textContent);
    expect(lines).toEqual([
      "Key · Used by Cursor · last call 30m ago",
      "Signed in · Not used yet",
      "Key · Not used yet",
    ]);
    await waitFor(() =>
      expect(screen.getAllByTestId("device-profile").map((l) => l.textContent)).toEqual([
        "Profile Assistant · Acts directly",
        "Profile Assistant · Acts directly",
        "Profile Notes · Notes only",
        "Custom settings",
      ])
    );
    expect(screen.getByText("Dedicated keys")).toBeTruthy();
    expect(screen.getByText("Signed in with your Doggybrain URL")).toBeTruthy();
    // Lifecycle only once the row is open.
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
    fireEvent.click(screen.getByText("Laptop Cursor"));
    const row = within(screen.getByText("Laptop Cursor").closest("li")!);
    expect(row.getByRole("button", { name: "Revoke" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Suspend" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Rotate" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Rename" })).toBeTruthy();
    expect(screen.getByText(/Cursor \(7 calls\)/)).toBeTruthy();
    // No per-client permission settings on a client with a profile.
    expect(row.queryByLabelText("Change to")).toBeNull();
    expect(row.queryByRole("button", { name: "Save scope" })).toBeNull();
    expect(row.queryByText("Allowed tools")).toBeNull();
    expect(row.queryByTestId("access-badge")).toBeNull();
    expect(row.getByRole("button", { name: "Change profile…" })).toBeTruthy();
    // One action, no select on the row.
    expect(row.queryByRole("combobox")).toBeNull();
  });

  it("the main key is named once", async () => {
    render(<DevicesTab />);
    const main = await screen.findByTestId("main-key");
    expect(main.textContent).not.toMatch(/Main key\s*Main key/);
    expect(within(main).getAllByRole("heading")).toHaveLength(1);
  });

  it("renames the main key in place", async () => {
    render(<DevicesTab />);
    const main = await screen.findByTestId("main-key");
    fireEvent.click(within(main).getByRole("button", { name: "Rename" }));
    const input = screen.getByLabelText("New name for the main key");
    fireEvent.change(input, { target: { value: "Owner key" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(postBodies).toContainEqual({
        action: "rename",
        tokenId: "b007b007",
        label: "Owner key",
      })
    );
  });

  it("Rotate warns that every client must be updated, names them, then shows the new key once", async () => {
    render(<DevicesTab />);
    const main = await screen.findByTestId("main-key");
    fireEvent.click(within(main).getByRole("button", { name: "Rotate" }));
    const warning = within(main).getByRole("alertdialog", { name: "Rotate the main key?" });
    expect(warning).toHaveTextContent("Every client that uses it must be updated");
    expect(warning).toHaveTextContent("Claude Desktop, ChatGPT and Claude Code");
    expect(postBodies).toEqual([]);
    fireEvent.click(within(warning).getByRole("button", { name: "Rotate the main key" }));
    await waitFor(() =>
      expect(postBodies).toContainEqual({ action: "rotate", tokenId: "b007b007" })
    );
    expect(await within(main).findByDisplayValue("f".repeat(64))).toBeTruthy();
  });
});

describe("AI clients page — Connect a client", () => {
  // The page header's "Connect an AI client" links to ?connect=1.
  async function openChooser() {
    window.history.replaceState(null, "", "/config?tab=devices&connect=1");
    render(<DevicesTab baseUrl="https://house.example.org" />);
    const dialog = await screen.findByRole("dialog", { name: "Connect a client" });
    window.history.replaceState(null, "", "/");
    return dialog;
  }

  it("offers three choices in plain words", async () => {
    const dialog = await openChooser();
    const choices = within(within(dialog).getByTestId("connect-choices")).getAllByRole("button");
    expect(choices.map((c) => c.querySelector("span")?.textContent)).toEqual([
      "Claude or ChatGPT (signs in with your Doggybrain URL)",
      "A tool that needs a key (Claude Code, Cursor, scripts)",
      "An assistant that works without you (chief of staff)",
    ]);
  });

  it("(a) sign in: which profile, then the MCP URL to copy and the steps, no key created", async () => {
    const dialog = await openChooser();
    fireEvent.click(within(dialog).getByRole("button", { name: /Claude or ChatGPT/ }));
    const choice = await within(dialog).findByTestId("profile-choice");
    // The default profile is preselected; each profile shows its mode.
    await waitFor(() =>
      expect((within(choice).getByLabelText(/^Assistant/) as HTMLInputElement).checked).toBe(true)
    );
    expect(within(choice).getByText("Notes only")).toBeTruthy();
    expect(within(choice).getByText("Asks first")).toBeTruthy();
    fireEvent.click(within(choice).getByLabelText(/^Notes/));
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(
      await within(dialog).findByText(/On the consent page, pick the profile/)
    ).toHaveTextContent("On the consent page, pick the profile Notes (Notes only), then Allow.");
    expect(within(dialog).getByDisplayValue("https://house.example.org/api/mcp")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Copy URL" })).toBeTruthy();
    expect(within(dialog).getByText(/Add custom connector/)).toBeTruthy();
    expect(within(dialog).getByText(/Developer mode/)).toBeTruthy();
    expect(postBodies).toEqual([]);
  });

  it("(b) a tool that needs a key: named, bound to the chosen profile, shown once with how to paste it", async () => {
    const dialog = await openChooser();
    fireEvent.click(within(dialog).getByRole("button", { name: /A tool that needs a key/ }));
    fireEvent.change(within(dialog).getByLabelText("Name it after the tool"), {
      target: { value: "Cursor laptop" },
    });
    await within(dialog).findByTestId("profile-choice");
    // Nothing is done before the key exists: Cancel, not Done.
    expect(within(dialog).queryByRole("button", { name: "Done" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create the key" }));
    await waitFor(() =>
      expect(postBodies).toEqual([
        { action: "create-key", label: "Cursor laptop", profileId: "default" },
        // The server did not say it bound the key: the page binds it.
        { action: "set-profile-id", id: "deadbeef", profileId: "default" },
      ])
    );
    expect(await within(dialog).findByDisplayValue(NEW_KEY)).toBeTruthy();
    expect(within(dialog).getByText(/You won.t see it again/)).toBeTruthy();
    expect(within(dialog).getByText(/claude mcp add --transport http doggybrain/)).toBeTruthy();
    expect(within(dialog).getByText(/It uses the profile/)).toHaveTextContent(
      "It uses the profile Assistant (Acts directly)."
    );
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("(b) a new profile inline: name and mode, created before the key", async () => {
    const dialog = await openChooser();
    fireEvent.click(within(dialog).getByRole("button", { name: /A tool that needs a key/ }));
    const choice = await within(dialog).findByTestId("profile-choice");
    fireEvent.click(within(choice).getByLabelText(/^New profile/));
    const create = within(dialog).getByRole("button", { name: "Create the key" });
    expect(create).toBeDisabled();
    fireEvent.change(within(choice).getByLabelText("Profile name"), { target: { value: "Work" } });
    fireEvent.change(within(choice).getByLabelText("Mode"), {
      target: { value: "memory" },
    });
    fireEvent.click(create);
    await waitFor(() =>
      expect(postBodies.slice(0, 2)).toEqual([
        { name: "Work", mode: "memory" },
        { action: "create-key", label: "Claude Code", profileId: "work" },
      ])
    );
    expect(await within(dialog).findByDisplayValue(NEW_KEY)).toBeTruthy();
  });

  it("(c) an assistant: opens the chief-of-staff flow", async () => {
    const dialog = await openChooser();
    fireEvent.click(
      within(dialog).getByRole("button", { name: /An assistant that works without you/ })
    );
    expect(await screen.findByText("New chief of staff")).toBeTruthy();
    expect(screen.getByText(/Step 1 of 3/)).toBeTruthy();
  });
});

describe("AI clients page — an assistant on the main key", () => {
  it("no callout without a clear signal", async () => {
    render(<DevicesTab />);
    await screen.findByTestId("main-key");
    expect(screen.queryByTestId("unattended-hint")).toBeNull();
  });

  it("a calm callout that opens the chief-of-staff flow, which then says to replace the key", async () => {
    unattended = { client: "Claude Code", reason: "schedule" };
    render(<DevicesTab />);
    const hint = await screen.findByTestId("unattended-hint");
    expect(hint).toHaveTextContent(
      "A bot seems to use your main key, which also opens your dashboard. Give it its own profile and key."
    );
    expect(hint).toHaveTextContent(
      "Claude Code looks like one (it calls at the same times every day)"
    );
    fireEvent.click(within(hint).getByRole("button", { name: "Give it its own key" }));
    expect(await screen.findByText("New chief of staff")).toBeTruthy();
  });
});

describe("Chief of staff — hand-off instructions", () => {
  const settings = {
    label: "Captain",
    access: "assist",
    tools: ["gmail_inbox"],
    vaultWrite: ["Agents/captain/"],
    approvalTtlSeconds: 14_400,
    budgets: { outbound: 30 },
    profiles: ["default", "cos-rules"],
  };

  function mockPreset() {
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      const b =
        init?.method === "POST" ? (JSON.parse(String(init.body)) as { action: string }) : null;
      const body =
        b?.action === "preset-settings"
          ? { preset: "chief-of-staff", settings }
          : b?.action === "create-preset"
            ? { token: NEW_KEY, tokenId: "deadbeef" }
            : String(url) === "/api/admin/profiles" && b
              ? { profile: { id: "captain", name: "Captain", mode: "assist" } }
              : {};
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    });
  }

  async function toLastStep(replaceClient: string | null) {
    mockPreset();
    render(
      <DevicePresetModal
        baseUrl="https://house.example.org"
        onClose={() => undefined}
        replaceClient={replaceClient}
      />
    );
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByDisplayValue("Agents/captain/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    // Step 2 already says where the key goes, next to it.
    expect(within(dialog).getByRole("note")).toHaveTextContent(
      "Paste this key in the variable KEBAB_TOKEN of your assistant's host (Railway: project → Variables), then redeploy."
    );
    fireEvent.click(within(dialog).getByRole("button", { name: /I saved it/ }));
    return dialog;
  }

  it("the last step: KEBAB_TOKEN on the host (Railway: Variables), the MCP URL, redeploy", async () => {
    const dialog = await toLastStep(null);
    expect(within(dialog).getByText(/Step 3 of 3 · Hand it over/)).toBeTruthy();
    const steps = within(dialog).getByTestId("handoff");
    expect(steps).toHaveTextContent(
      "Paste this key in the variable KEBAB_TOKEN of your assistant's host (Railway: project → Variables), then redeploy."
    );
    expect(steps).toHaveTextContent("KEBAB_MCP_URL");
    expect(steps).toHaveTextContent("https://house.example.org/api/mcp");
    expect(within(dialog).queryByTestId("replace-note")).toBeNull();
    expect(document.body.textContent).not.toContain(NEW_KEY);
  });

  it("says to replace the key it uses today when the main key shows an assistant", async () => {
    const dialog = await toLastStep("Claude Code");
    expect(within(dialog).getByTestId("replace-note")).toHaveTextContent(
      "Replace the key it uses today. Your main key is used by Claude Code"
    );
  });
});

describe("AI clients page — profiles v3", () => {
  it("Change profile names the old and new profile with their modes, then posts set-profile-id", async () => {
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Laptop Cursor"));
    const control = screen
      .getAllByTestId("change-profile")
      .find((c) => c.closest("li")?.textContent?.includes("Laptop Cursor"))!;
    fireEvent.click(within(control).getByRole("button", { name: "Change profile…" }));
    const chooser = screen.getByRole("dialog", { name: "Change the profile of Laptop Cursor" });
    const select = within(chooser).getByLabelText("New profile") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Choose a profile…",
      "Notes (Notes only)",
      "Captain (Asks first)",
    ]);
    expect(within(chooser).getByRole("button", { name: "Change profile" })).toBeDisabled();
    fireEvent.change(select, { target: { value: "captain" } });
    const dialog = await screen.findByRole("dialog", { name: "Move Laptop Cursor to Captain?" });
    expect(within(dialog).getByTestId("change-profile-summary")).toHaveTextContent(
      "From Assistant (Acts directly) to Captain (Asks first)."
    );
    // What it gains and loses, from the two profiles' grids.
    expect(await within(dialog).findByTestId("move-summary")).toHaveTextContent(
      "Send an email: Always allow → Needs approval"
    );
    expect(postBodies).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Change profile" }));
    await waitFor(() =>
      expect(postBodies).toEqual([
        { action: "set-profile-id", id: "0a1b2c3d", profileId: "captain" },
      ])
    );
  });

  it("a client with custom settings keeps its settings, under Custom settings, with Move to a profile", async () => {
    render(<DevicesTab />);
    const section = await screen.findByTestId("custom-settings");
    expect(within(section).getByRole("heading", { name: "Custom settings" })).toBeTruthy();
    fireEvent.click(within(section).getByText("Old script"));
    expect(within(section).getAllByTestId("access-badge")[0]).toHaveTextContent("Read only");
    expect(within(section).getByLabelText("Change to")).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Save scope" })).toBeTruthy();
    fireEvent.click(within(section).getByRole("button", { name: "Move to a profile…" }));
    const select = screen.getByLabelText("New profile") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "default" } });
    const dialog = await screen.findByRole("dialog", { name: "Move Old script to Assistant?" });
    expect(within(dialog).getByTestId("change-profile-summary")).toHaveTextContent(
      "From its custom settings to Assistant (Acts directly)."
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Change profile" }));
    await waitFor(() =>
      expect(postBodies).toEqual([
        { action: "set-profile-id", id: "0c0c0c0c", profileId: "default" },
      ])
    );
  });

  it("a key several clients share says so, with Give it its own connection", async () => {
    const shared = {
      ...deviceRow,
      clients: [
        ...deviceRow.clients,
        { name: "Windsurf", kind: "app", calls: 2, firstSeen: ago(H), lastSeen: ago(H) },
      ],
    };
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const u = String(url);
      const body = u.includes("/api/admin/devices")
        ? { devices: [shared], main: null }
        : { profiles: PROFILES, approvalMode: "link", defaultProfileId: "default" };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    });
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Laptop Cursor"));
    const note = screen.getByTestId("shared-key-note");
    expect(note).toHaveTextContent("Several clients share this key");
    fireEvent.click(within(note).getByRole("button", { name: "Give it its own connection" }));
    expect(screen.getByRole("dialog", { name: "Connect a client" })).toBeTruthy();
  });
});

describe("usedByLine", () => {
  it("names up to three clients, newest first, then 'and N more'", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    const c = (name: string, h: number) => ({
      name,
      calls: 1,
      firstSeen: "2026-11-01T00:00:00Z",
      lastSeen: new Date(now - h * H).toISOString(),
    });
    expect(
      usedByLine(
        [c("A", 3), c("B", 1), c("C", 2), c("D", 4), c("E", 5)],
        new Date(now - H).toISOString(),
        now
      )
    ).toBe("Used by B, C, A and 2 more · last call 1h ago");
    expect(usedByLine([], null, now)).toBe("Not used yet");
    expect(usedByLine([], new Date(now - 2 * H).toISOString(), now)).toBe("Last call 2h ago");
  });
});
