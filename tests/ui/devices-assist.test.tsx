/**
 * @vitest-environment jsdom
 */
/**
 * AGT-01 / AGT-03 / AGT-04 / AGT-06a — dashboard pieces of lot A1:
 *   - Devices tab: Suspend / Resume without touching the settings; the
 *     `assist` level is shown for a device that has it but cannot be picked;
 *   - invite modal: an explicit level, preselected on "memory";
 *   - consent form: `assist` is not offered, only kept for a client that has it;
 *   - API connections: a warning for tools whose method writes but that are
 *     stored as read-only.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DevicesTab } from "../../app/config/tabs/devices";
import { DeviceInviteModal } from "../../app/config/tabs/device-invite-modal";
import { AuthorizeForm } from "../../app/oauth/authorize/authorize-form";
import { ApiConnectionsSection } from "../../app/config/tabs/api-connections-section";

type Device = Record<string, unknown>;
let devices: Device[] = [];

function posts(): Record<string, unknown>[] {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);
}

function mockDevicesApi(): void {
  vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
    const body = init?.method === "POST" ? { ok: true } : { devices };
    return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
  });
}

const base: Device = {
  tokenId: "0a1b2c3d",
  label: "Agent",
  createdAt: "2026-11-01T00:00:00Z",
  lastSeenAt: null,
  connectors: null,
  skillTags: null,
  profile: null,
  kind: "token",
  access: "memory",
  suspendedAt: null,
  expiresAt: null,
};

describe("DevicesTab — AGT-06a suspend and resume", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("confirm", () => true);
    devices = [{ ...base }];
    mockDevicesApi();
  });

  it("AGT-06a — Suspend posts the action; a suspended device shows its state and a Resume button", async () => {
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Agent"));
    fireEvent.click(await screen.findByRole("button", { name: "Suspend" }));
    await waitFor(() => expect(posts()).toContainEqual({ action: "suspend", tokenId: "0a1b2c3d" }));
    // Nothing else was sent: the settings are not touched.
    expect(posts()).toHaveLength(1);
  });

  it("AGT-06a — Resume posts the action for a suspended device", async () => {
    devices = [{ ...base, suspendedAt: "2026-11-20T00:00:00Z" }];
    render(<DevicesTab />);
    expect(await screen.findByText("Suspended")).toBeTruthy();
    fireEvent.click(screen.getByText("Agent"));
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(posts()).toContainEqual({ action: "resume", tokenId: "0a1b2c3d" }));
    expect(screen.queryByRole("button", { name: "Suspend" })).toBeNull();
  });

  it("AGT-06a — an expired device is shown as expired", async () => {
    devices = [{ ...base, expiresAt: "2020-01-01T00:00:00Z" }];
    render(<DevicesTab />);
    expect(await screen.findByText("Expired")).toBeTruthy();
  });
});

// Lot A3 turned ASSIST_LEVEL_SELECTABLE on: these tests used to assert that
// `assist` was shown disabled, and not offered to other devices.
describe("DevicesTab — AGT-01 the assist level is selectable since lot A3", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDevicesApi();
  });

  // U7 (UX audit 2026-11): the level is a badge in the row and changes in
  // the opened row, after a confirmation.
  it("AGT-01 — a device that is assist shows its level", async () => {
    devices = [{ ...base, access: "assist" }];
    render(<DevicesTab />);
    expect(await screen.findByTestId("access-badge")).toHaveTextContent("Unattended assistant");
    fireEvent.click(screen.getByText("Agent"));
    const select = screen.getByLabelText("Change to") as HTMLSelectElement;
    // Its own level is not offered again; the others are.
    expect([...select.options].map((o) => o.value)).toEqual(["", "read", "memory", "full"]);
  });

  it("AGT-01 — any other device is offered assist, and the confirmed choice is posted", async () => {
    devices = [{ ...base, access: "full" }];
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Agent"));
    const select = screen.getByLabelText("Change to") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["", "read", "memory", "assist"]);
    fireEvent.change(select, { target: { value: "assist" } });
    fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
    fireEvent.click(screen.getByRole("button", { name: "Change to Unattended assistant" }));
    await waitFor(() =>
      expect(posts()).toContainEqual({
        action: "set-access",
        tokenId: "0a1b2c3d",
        access: "assist",
      })
    );
  });

  it("AGT-05 — the refusal message of the API is shown to the owner", async () => {
    devices = [{ ...base }];
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return {
          ok: false,
          status: 409,
          json: () =>
            Promise.resolve({
              error: "admin_token_assist",
              message: "This key also opens the dashboard. Set a separate ADMIN_AUTH_TOKEN.",
            }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({ devices }),
      } as unknown as Response;
    });
    render(<DevicesTab />);
    fireEvent.click(await screen.findByText("Agent"));
    fireEvent.change(screen.getByLabelText("Change to"), { target: { value: "full" } });
    fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
    fireEvent.click(screen.getByRole("button", { name: "Change to Everything" }));
    expect(await screen.findByText(/separate ADMIN_AUTH_TOKEN/)).toBeTruthy();
  });
});

describe("DeviceInviteModal — AGT-04 explicit level", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({ url: "/welcome/device-claim?token=x", expiresAt: Date.now() + 1000 }),
    } as unknown as Response);
  });

  it("AGT-04 — the level is preselected on memory and sent with the invite", async () => {
    render(<DeviceInviteModal baseUrl="https://kebab.test" onClose={() => undefined} />);
    const select = screen.getByLabelText("What it can do") as HTMLSelectElement;
    expect(select.value).toBe("memory");
    // Lot A3: an invite may also create an unattended assistant.
    expect([...select.options].map((o) => o.value)).toEqual(["read", "memory", "assist", "full"]);
    fireEvent.change(screen.getByPlaceholderText(/Claude Code on laptop/), {
      target: { value: "Laptop" },
    });
    fireEvent.click(screen.getByText("Generate invite URL"));
    await waitFor(() =>
      expect(posts()).toEqual([{ action: "invite", label: "Laptop", access: "memory" }])
    );
  });

  it("AGT-04 — the owner can pick another level", async () => {
    render(<DeviceInviteModal baseUrl="https://kebab.test" onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText("What it can do"), { target: { value: "read" } });
    fireEvent.change(screen.getByPlaceholderText(/Claude Code on laptop/), {
      target: { value: "Reader" },
    });
    fireEvent.click(screen.getByText("Generate invite URL"));
    await waitFor(() =>
      expect(posts()).toEqual([{ action: "invite", label: "Reader", access: "read" }])
    );
  });
});

describe("AuthorizeForm — AGT-01 assist on the consent page", () => {
  const props = {
    query: "client_id=kc_x",
    clientName: "Agent",
    clientId: "kc_x",
    clientKind: "dcr",
    redirectTarget: "agent.example",
    redirectIsApp: false,
    profiles: ["default"],
  };

  it("AGT-01 — a client that already is assist keeps seeing its level", () => {
    render(
      <AuthorizeForm
        {...props}
        existing={{ label: "Agent", profile: null, skillTags: null, access: "assist" }}
      />
    );
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual(["read", "memory", "assist", "full"]);
    expect(radios.find((r) => r.checked)?.value).toBe("assist");
    expect(screen.getByText("Unattended assistant")).toBeTruthy();
  });
});

describe("ApiConnectionsSection — AGT-03 inconsistent tools", () => {
  function mockApi(inconsistent: string[]): void {
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const body = String(url).includes("api-tools")
        ? { ok: true, tools: [], inconsistent }
        : { ok: true, connections: [] };
      return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
    });
  }

  it("AGT-03 — the editor flags the tools whose method writes but that are stored as read-only", async () => {
    mockApi(["create_ticket", "delete_ticket"]);
    render(<ApiConnectionsSection />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/2 custom tools change data but are marked as read-only/);
    expect(alert.textContent).toMatch(/create_ticket, delete_ticket/);
  });

  it("AGT-03 — no warning when every tool is consistent", async () => {
    mockApi([]);
    render(<ApiConnectionsSection />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
