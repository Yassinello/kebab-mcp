/**
 * @vitest-environment jsdom
 */
/**
 * AGT-11 / COS-01 — Devices tab, lot A3:
 *   - per device: level, number of allowed tools, zones, last call, today's
 *     budget usage, expiry (Suspend / Resume are tested in
 *     devices-assist.test.tsx);
 *   - "Chief of staff": the preset is prepared for the name as soon as the
 *     flow opens (UX audit U11, step 1), edit the tool list, create, and
 *     see the key once (step 2); the API's refusal is shown.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DevicesTab } from "../../app/config/tabs/devices";

type Device = Record<string, unknown>;
let devices: Device[] = [];
let postHandler: (body: Record<string, unknown>) => { status: number; body: unknown } = () => ({
  status: 200,
  body: { ok: true },
});

function posts(): Record<string, unknown>[] {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);
}

const cos: Device = {
  tokenId: "0a1b2c3d",
  label: "Cos",
  createdAt: "2026-11-01T00:00:00Z",
  lastSeenAt: null,
  connectors: null,
  skillTags: null,
  profile: null,
  kind: "token",
  access: "assist",
  tools: ["gmail_inbox", "gmail_send", "calendar_create"],
  vaultWrite: ["Agents/cos/"],
  vaultRead: null,
  expiresAt: "2027-01-01T00:00:00Z",
  suspendedAt: null,
  activity: {
    lastCallAt: "2026-11-29T09:00:00Z",
    budget: [
      { kind: "outbound", used: 3, limit: 30 },
      { kind: "proposals", used: 0, limit: 100 },
      { kind: "external", used: 1, limit: 100 },
      { kind: "egress", used: 0, limit: 200 },
      { kind: "vaultWrites", used: 12, limit: 500 },
    ],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("confirm", () => true);
  devices = [{ ...cos }];
  postHandler = () => ({ status: 200, body: { ok: true } });
  vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
    if (init?.method === "POST") {
      const r = postHandler(JSON.parse(String(init.body)) as Record<string, unknown>);
      return {
        ok: r.status < 400,
        status: r.status,
        json: () => Promise.resolve(r.body),
      } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      json: () => Promise.resolve({ devices }),
    } as unknown as Response;
  });
});

describe("DevicesTab — AGT-11 what each device may do and did today", () => {
  it("AGT-11 — level, allowed tools, zones, last call, today's budget and expiry", async () => {
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Cos"));
    const panel = await screen.findByTestId("device-agent-summary");
    expect(within(panel).getByText("Asks first")).toBeTruthy();
    expect(within(panel).getByText("3 listed")).toBeTruthy();
    expect(within(panel).getByText("Agents/cos/")).toBeTruthy();
    expect(within(panel).getByText("everything")).toBeTruthy();
    expect(within(panel).getByText("Last call").nextSibling?.textContent).not.toBe("never");
    expect(within(panel).getByText("Expires").nextSibling?.textContent).not.toBe("never");
    expect(panel.querySelector('[data-budget="outbound"]')?.textContent).toBe("3 / 30");
    expect(panel.querySelector('[data-budget="vaultWrites"]')?.textContent).toBe("12 / 500");
    // Suspend / Resume sit in the same row.
    expect(screen.getByRole("button", { name: "Suspend" })).toBeTruthy();
  });

  it("AGT-11 — a device without a list or a budget says so", async () => {
    devices = [
      { ...cos, access: "full", tools: null, vaultWrite: null, activity: null, expiresAt: null },
    ];
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Cos"));
    const panel = await screen.findByTestId("device-agent-summary");
    expect(within(panel).getByText("All tools of its level")).toBeTruthy();
    expect(within(panel).getByText("Expires").nextSibling?.textContent).toBe("never");
    expect(panel.querySelector("[data-budget]")).toBeNull();
  });
});

describe("DevicesTab — the work folder of an unattended assistant", () => {
  /** Open the row of Cos and start editing its work folder, in its summary. */
  async function edit() {
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Cos"));
    const panel = within(await screen.findByTestId("device-agent-summary"));
    fireEvent.click(panel.getByRole("button", { name: "Edit the work folder of Cos" }));
    return {
      field: panel.getByLabelText("Work folder") as HTMLInputElement,
      review: () => panel.getByRole("button", { name: "Review the change" }),
    };
  }

  it("Edit changes it through set-vault-zones, after a confirmation that says what it loses", async () => {
    const { field, review } = await edit();
    expect(field.value).toBe("Agents/cos/");
    // Nothing to review until the folder changes.
    expect(review()).toBeDisabled();
    fireEvent.change(field, { target: { value: "Captain" } });
    fireEvent.click(review());

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Change the work folder of Cos to “Captain/”?");
    expect(within(dialog).getByTestId("folder-loses")).toHaveTextContent(
      "It will no longer be able to write in Agents/cos/."
    );
    expect(dialog).toHaveTextContent("Its notes are not moved");
    // Rule 8: outside Agents/, the other clients' searches still see its notes.
    expect(within(dialog).getByTestId("folder-visible-hint")).toHaveTextContent(
      "Outside Agents/, its notes stay visible to your other AI clients' searches"
    );
    expect(posts()).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Change the folder" }));
    await waitFor(() =>
      expect(posts()).toEqual([
        { action: "set-vault-zones", tokenId: "0a1b2c3d", vaultWrite: ["Captain/"] },
      ])
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancelling the confirmation changes nothing; a folder under Agents/ has no visibility hint", async () => {
    const { field, review } = await edit();
    fireEvent.change(field, { target: { value: "Agents/captain/" } });
    fireEvent.click(review());
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByTestId("folder-visible-hint")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts()).toEqual([]);
  });

  it("a folder that cannot be one is refused in place; the server's refusal is shown", async () => {
    postHandler = () => ({
      status: 409,
      body: { error: "reserved_vault_zone", message: "It can never write Memory/." },
    });
    const { field, review } = await edit();
    fireEvent.change(field, { target: { value: "../Captain" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Path cannot contain '.' or '..' segments");
    expect(review()).toBeDisabled();
    fireEvent.change(field, { target: { value: "Memory/" } });
    fireEvent.click(review());
    fireEvent.click(screen.getByRole("button", { name: "Change the folder" }));
    expect(await screen.findByText("It can never write Memory/.")).toBeTruthy();
  });

  it("only an unattended assistant gets the Edit control", async () => {
    devices = [{ ...cos, access: "full", activity: null }];
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Cos"));
    const panel = await screen.findByTestId("device-agent-summary");
    expect(within(panel).getByText("Agents/cos/")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Edit the work folder/ })).toBeNull();
  });
});

describe("DevicesTab — U8 / U9 / U10 scope, tool list and last activity", () => {
  const connectors = [
    {
      id: "google",
      label: "Google Workspace",
      tools: [
        { name: "gmail_inbox", destructive: false },
        { name: "gmail_send", destructive: true, effect: "outbound" as const },
        { name: "calendar_create", destructive: true, effect: "external" as const },
        { name: "gmail_draft", destructive: true, effect: "external" as const },
      ],
    },
  ];

  it("U8 — a device with a tool list reads 'Selected tools (N)', never 'All connectors (full access)'", async () => {
    render(<DevicesTab connectors={connectors} />);
    // AI clients (2026-11): the scope moved into the opened row.
    fireEvent.click(await screen.findByText("Cos"));
    expect(screen.getAllByText(/^Selected tools \(3\)/).length).toBeGreaterThan(0);
    const scope = await screen.findByTestId("scope-tools");
    expect(scope).toHaveTextContent("Selected tools (3)");
    expect(screen.queryByText("All connectors (full access)")).toBeNull();
  });

  it("U8 — an unattended assistant without a list is not shown as full access either", async () => {
    devices = [{ ...cos, tools: null }];
    render(<DevicesTab connectors={connectors} />);
    fireEvent.click(await screen.findByText("Cos"));
    expect(await screen.findByTestId("scope-tools")).toHaveTextContent("No tool list");
    expect(screen.queryByText("All connectors (full access)")).toBeNull();
  });

  it("U10 — the tool list, by connector, with each tool's effect; remove and add after a confirmation", async () => {
    const asked: string[] = [];
    vi.stubGlobal("confirm", (m: string) => {
      asked.push(m);
      return true;
    });
    render(<DevicesTab connectors={connectors} />);
    fireEvent.click(await screen.findByText("Cos"));
    const list = await screen.findByTestId("device-tool-list");
    expect(list).toHaveTextContent("Google Workspace (3)");
    const send = within(list).getByText("gmail_send").closest("li")!;
    expect(send).toHaveTextContent("Sends messages (after your approval)");
    expect(within(list).getByText("gmail_inbox").closest("li")).toHaveTextContent("Reads");
    fireEvent.click(within(list).getByRole("button", { name: "Remove gmail_send" }));
    await waitFor(() =>
      expect(posts()).toContainEqual({
        action: "set-tools",
        tokenId: "0a1b2c3d",
        tools: ["gmail_inbox", "calendar_create"],
      })
    );
    fireEvent.change(within(list).getByLabelText("Tool to add"), {
      target: { value: "gmail_draft" },
    });
    fireEvent.click(within(list).getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(posts()).toContainEqual({
        action: "set-tools",
        tokenId: "0a1b2c3d",
        tools: ["gmail_inbox", "gmail_send", "calendar_create", "gmail_draft"],
      })
    );
    expect(asked).toHaveLength(2);
  });

  it("U9 — the row and the detail show the same last activity", async () => {
    devices = [{ ...cos, lastSeenAt: null, lastActivityAt: "2026-11-29T09:24:00Z" }];
    render(<DevicesTab connectors={connectors} />);
    // AI clients (2026-11): the row reads "<type> · <clients> · last call …".
    const row = await screen.findByTestId("device-line");
    expect(row).toHaveTextContent("Assistant key · Last call");
    expect(row).not.toHaveTextContent("Not used yet");
    fireEvent.click(screen.getByText("Cos"));
    const panel = await screen.findByTestId("device-agent-summary");
    expect(within(panel).getByText("Last call").nextSibling?.textContent).toBe(
      new Date("2026-11-29T09:24:00Z").toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    );
  });
});

describe("DevicesTab — COS-01 the Chief of staff preset", () => {
  const settings = {
    label: "Chief of staff",
    access: "assist",
    tools: ["calendar_create", "gmail_draft", "gmail_inbox", "gmail_send"],
    vaultWrite: ["Agents/chief-of-staff/"],
    approvalTtlSeconds: 14_400,
    budgets: { outbound: 30, proposals: 100, external: 100, egress: 200, vaultWrites: 500 },
    profiles: ["default", "cos-rules"],
  };

  it("COS-01 — the bot path: a new Asks first profile, then its key, shown once", async () => {
    postHandler = (b) =>
      b.action === "preset-settings"
        ? { status: 200, body: { preset: "chief-of-staff", settings } }
        : b.name === "Captain"
          ? { status: 201, body: { profile: { id: "captain", name: "Captain", mode: "assist" } } }
          : b.action === "create-preset"
            ? {
                status: 200,
                body: { token: "kbm_" + "9".repeat(64), tokenId: "deadbeef", profileId: "captain" },
              }
            : { status: 200, body: { ok: true } };
    // The page header's "Connect an AI client" links to ?connect=1, path (c).
    window.history.replaceState(null, "", "/config?tab=devices&connect=1");
    render(<DevicesTab />);
    await screen.findByRole("dialog", { name: "Connect a client" });
    window.history.replaceState(null, "", "/");
    fireEvent.click(screen.getByRole("button", { name: /An assistant that works without you/ }));
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByDisplayValue("Agents/chief-of-staff/")).toBeTruthy();
    // Profiles v3: no tool list to edit at creation.
    expect(within(dialog).queryByText(/Tools it may use/)).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(posts()).toContainEqual({
        action: "create-preset",
        label: "Captain",
        profileId: "captain",
      })
    );
    expect(await screen.findByDisplayValue(new RegExp("kbm_9{8}"))).toBeTruthy();
  });

  it("COS-01 — the refusal of the API (a key that opens the dashboard) is shown", async () => {
    postHandler = (b) =>
      b.action === "preset-settings"
        ? { status: 200, body: { preset: "chief-of-staff", settings } }
        : {
            status: 409,
            body: {
              error: "admin_token_assist",
              message: "This key also opens the dashboard. Set a separate ADMIN_AUTH_TOKEN.",
            },
          };
    // The page header's "Connect an AI client" links to ?connect=1, path (c).
    window.history.replaceState(null, "", "/config?tab=devices&connect=1");
    render(<DevicesTab />);
    await screen.findByRole("dialog", { name: "Connect a client" });
    window.history.replaceState(null, "", "/");
    fireEvent.click(screen.getByRole("button", { name: /An assistant that works without you/ }));
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByDisplayValue("Agents/chief-of-staff/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/separate ADMIN_AUTH_TOKEN/)).toBeTruthy();
  });
});
