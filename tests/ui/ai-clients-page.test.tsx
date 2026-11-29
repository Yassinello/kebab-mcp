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
};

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
            : { ok: true };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    }
    const u = String(url);
    const body = u.includes("/api/admin/devices")
      ? { devices: [mainRow, deviceRow, oauthRow], main: { ...mainRow, unattended } }
      : {};
    return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
  });
});

describe("AI clients page — first glance", () => {
  it("the main key first: its clients, last call and full access; no separate add buttons", async () => {
    render(<DevicesTab baseUrl="https://house.example.org" />);
    const main = await screen.findByTestId("main-key");
    expect(within(main).getByText("Main key", { selector: "p" })).toBeTruthy();
    expect(within(main).getByTestId("main-key-clients")).toHaveTextContent(
      "Used by Claude Desktop, ChatGPT and Claude Code · last call 2h ago"
    );
    expect(within(main).getByTestId("access-badge")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Keys and sign-ins" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect a client" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add device/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Chief of staff/ })).toBeNull();
  });

  it("dedicated keys and sign-ins: name, type, clients and last call; details behind the row", async () => {
    render(<DevicesTab />);
    await screen.findByText("Laptop Cursor");
    const lines = screen.getAllByTestId("device-line").map((l) => l.textContent);
    expect(lines).toEqual(["Key · Used by Cursor · last call 30m ago", "Signed in · Not used yet"]);
    expect(screen.getByText("Dedicated keys")).toBeTruthy();
    expect(screen.getByText("Signed in with your Kebab URL")).toBeTruthy();
    // Per-device settings only once the row is open.
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
    fireEvent.click(screen.getByText("Laptop Cursor"));
    expect(screen.getByRole("button", { name: "Revoke" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Suspend" })).toBeTruthy();
    expect(screen.getByLabelText("Change to")).toBeTruthy();
    expect(screen.getByText(/Cursor \(7 calls\)/)).toBeTruthy();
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
  async function openChooser() {
    render(<DevicesTab baseUrl="https://house.example.org" />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect a client" }));
    return screen.getByRole("dialog", { name: "Connect a client" });
  }

  it("offers three choices in plain words", async () => {
    const dialog = await openChooser();
    const choices = within(within(dialog).getByTestId("connect-choices")).getAllByRole("button");
    expect(choices.map((c) => c.querySelector("span")?.textContent)).toEqual([
      "Claude or ChatGPT (signs in with your Kebab URL)",
      "A tool that needs a key (Claude Code, Cursor, scripts)",
      "An assistant that works without you (chief of staff)",
    ]);
  });

  it("(a) sign in: the MCP URL to copy and the steps, no key created", async () => {
    const dialog = await openChooser();
    fireEvent.click(within(dialog).getByRole("button", { name: /Claude or ChatGPT/ }));
    expect(within(dialog).getByDisplayValue("https://house.example.org/api/mcp")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Copy URL" })).toBeTruthy();
    expect(within(dialog).getByText(/Add custom connector/)).toBeTruthy();
    expect(within(dialog).getByText(/Developer mode/)).toBeTruthy();
    expect(postBodies).toEqual([]);
  });

  it("(b) a tool that needs a key: named, created with full access, shown once with how to paste it", async () => {
    const dialog = await openChooser();
    fireEvent.click(within(dialog).getByRole("button", { name: /A tool that needs a key/ }));
    fireEvent.change(within(dialog).getByLabelText("Name it after the tool"), {
      target: { value: "Cursor laptop" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create the key" }));
    await waitFor(() =>
      expect(postBodies).toContainEqual({ action: "create-key", label: "Cursor laptop" })
    );
    expect(await within(dialog).findByDisplayValue(NEW_KEY)).toBeTruthy();
    expect(within(dialog).getByText(/You won.t see it again/)).toBeTruthy();
    expect(within(dialog).getByText(/claude mcp add --transport http kebab/)).toBeTruthy();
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
      "An assistant seems to use your main key: it has full access. Give it its own key."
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
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const b =
        init?.method === "POST" ? (JSON.parse(String(init.body)) as { action: string }) : null;
      const body =
        b?.action === "preset-settings"
          ? { preset: "chief-of-staff", settings }
          : b?.action === "create-preset"
            ? { token: NEW_KEY, tokenId: "deadbeef" }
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
