/**
 * @vitest-environment jsdom
 */
/**
 * AGT-11 / COS-01 — Devices tab, lot A3:
 *   - per device: level, number of allowed tools, zones, last call, today's
 *     budget usage, expiry (Suspend / Resume are tested in
 *     devices-assist.test.tsx);
 *   - "Chief of staff": prepare the preset for a name, edit the tool list,
 *     create, and see the key once; the API's refusal is shown.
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
    expect(within(panel).getByText("Unattended assistant")).toBeTruthy();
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

  it("COS-01 — prepare, edit the tool list, create; the key is shown once", async () => {
    postHandler = (b) =>
      b.action === "preset-settings"
        ? { status: 200, body: { preset: "chief-of-staff", settings } }
        : { status: 200, body: { token: "kbm_" + "9".repeat(64), tokenId: "deadbeef" } };
    render(<DevicesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Chief of staff" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Prepare" }));
    expect(await within(dialog).findByText("Agents/chief-of-staff/")).toBeTruthy();
    expect(within(dialog).getByText(/default \+ cos-rules/)).toBeTruthy();
    expect(within(dialog).getByText("Tools (4 of 4)")).toBeTruthy();
    fireEvent.click(within(dialog).getByLabelText("gmail_draft"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(posts()).toContainEqual({
        action: "create-preset",
        label: "Chief of staff",
        tools: ["calendar_create", "gmail_inbox", "gmail_send"],
      })
    );
    expect(await screen.findByText(new RegExp("kbm_9{8}"))).toBeTruthy();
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
    render(<DevicesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Chief of staff" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Prepare" }));
    await within(dialog).findByText("Agents/chief-of-staff/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/separate ADMIN_AUTH_TOKEN/)).toBeTruthy();
  });
});
