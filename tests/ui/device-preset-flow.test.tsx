/**
 * @vitest-environment jsdom
 */
/**
 * The bot path of Connect a client ("+ Chief of staff"), profiles v3
 * (docs/specs/profiles-cdc.md §6.2, PRF-11) — a three-step flow:
 *   1. name (default "Captain") and profile: an existing Asks first profile
 *      is preselected; else a new Asks first profile named after the bot,
 *      with its work folder (prefilled, replaced by an existing folder named
 *      like the bot, checked by the server before anything is created, then
 *      set on the profile with PATCH vaultWrite). No tool list, no level;
 *      "Create" says why when it cannot be used;
 *   2. the managed key, bound to the profile (set-profile-id when the server
 *      did not bind it), shown once with a copy button;
 *   3. next steps: the kit recipe and the CLAUDE.md projection URL.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DevicePresetModal } from "../../app/config/tabs/device-preset-modal";

const TOKEN = "kbm_" + "7".repeat(64);

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}
let calls: Call[] = [];
let profiles: Record<string, unknown>[] = [];
let presetExtra: Record<string, unknown> = {};
/** Answer of preset-settings when it checks a `workFolder`. */
let folderRefusal: Record<string, unknown> | null = null;
let createStatus = 200;
let createBody: Record<string, unknown> = {};
let bindStatus = 200;

const full = (id: string, name: string) => ({
  id,
  name,
  role: null,
  mode: "full",
  custom: false,
  origin: "builtin",
  connectors: null,
  clients: [],
});
const assist = (id: string, name: string) => ({ ...full(id, name), mode: "assist" });

function reply(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: () => Promise.resolve(body) } as unknown as Response;
}

beforeEach(() => {
  calls = [];
  profiles = [full("default", "Assistant")];
  presetExtra = {};
  folderRefusal = null;
  createStatus = 200;
  createBody = { token: TOKEN, tokenId: "deadbeef" };
  bindStatus = 200;
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method, url, body });
    if (url === "/api/admin/profiles" && method === "GET") {
      return reply(200, { profiles, approvalMode: "link", defaultProfileId: "default" });
    }
    if (url === "/api/admin/profiles" && method === "POST") {
      return reply(201, { profile: { id: "captain", name: body?.name, mode: body?.mode } });
    }
    if (url.startsWith("/api/admin/profiles/") && method === "PATCH") {
      return reply(200, { profile: { id: "captain" } });
    }
    if (url.startsWith("/api/admin/devices") && method === "DELETE") return reply(200, {});
    if (body?.action === "preset-settings") {
      if (body.workFolder !== undefined && folderRefusal) return reply(409, folderRefusal);
      return reply(200, {
        preset: "chief-of-staff",
        settings: { vaultWrite: [`Agents/${String(body.label).toLowerCase()}/`] },
        ...presetExtra,
      });
    }
    if (body?.action === "create-preset") {
      return createStatus === 200
        ? reply(200, createBody)
        : reply(createStatus, { message: "This key also opens the dashboard." });
    }
    if (body?.action === "set-profile-id") {
      return bindStatus === 200 ? reply(200, { ok: true }) : reply(bindStatus, { error: "x" });
    }
    return reply(200, {});
  });
});

const writes = () => calls.filter((c) => c.method !== "GET");

function open() {
  const onClose = vi.fn();
  render(<DevicePresetModal baseUrl="https://house.example.org" onClose={onClose} />);
  return { onClose, dialog: screen.getByRole("dialog") };
}

describe("Bot — step 1: name and profile", () => {
  it("without an Asks first profile: a new one named after the bot, with its work folder", async () => {
    const { dialog } = open();
    expect(within(dialog).getByText(/Step 1 of 3 · Name and profile/)).toBeTruthy();
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Captain");
    expect(await within(dialog).findByDisplayValue("Agents/captain/")).toBeTruthy();
    expect(within(dialog).getByTestId("preset-new-profile")).toHaveTextContent(
      "It gets a new profile, Captain, in Asks first"
    );
    // No tool list and no level to choose any more.
    expect(within(dialog).queryByText(/Tools it may use/)).toBeNull();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(within(dialog).queryByTestId("preset-profile")).toBeNull();
  });

  it("creates the profile, sets its folder, then the key bound to it", async () => {
    const { dialog } = open();
    await within(dialog).findByDisplayValue("Agents/captain/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    expect(writes().map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "/api/admin/devices", { action: "preset-settings", label: "Captain" }],
      [
        "POST",
        "/api/admin/devices",
        { action: "preset-settings", label: "Captain", workFolder: "Agents/captain/" },
      ],
      ["POST", "/api/admin/profiles", { name: "Captain", mode: "assist" }],
      ["PATCH", "/api/admin/profiles/captain", { vaultWrite: ["Agents/captain/"] }],
      [
        "POST",
        "/api/admin/devices",
        { action: "create-preset", label: "Captain", profileId: "captain" },
      ],
      [
        "POST",
        "/api/admin/devices",
        { action: "set-profile-id", id: "deadbeef", profileId: "captain" },
      ],
    ]);
    expect(within(dialog).getByText(/with the profile/)).toHaveTextContent("Captain");
  });

  it("does not bind again when the server bound the key at creation", async () => {
    createBody = { token: TOKEN, tokenId: "deadbeef", profileId: "captain" };
    const { dialog } = open();
    await within(dialog).findByDisplayValue("Agents/captain/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    expect(writes().some((c) => c.body?.action === "set-profile-id")).toBe(false);
  });

  it("revokes the key and says so when it cannot be bound", async () => {
    bindStatus = 500;
    const { dialog } = open();
    await within(dialog).findByDisplayValue("Agents/captain/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "could not be given its profile, so it was removed"
    );
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      url: "/api/admin/devices?tokenId=deadbeef",
    });
    expect(within(dialog).queryByDisplayValue(TOKEN)).toBeNull();
    expect(within(dialog).getByText(/Step 1 of 3/)).toBeTruthy();
  });

  it("preselects an existing Asks first profile: no new profile, no folder", async () => {
    profiles = [full("default", "Assistant"), assist("night", "Night shift")];
    const { dialog } = open();
    const group = await within(dialog).findByTestId("preset-profile");
    // The preselection lands once the profile list is in: wait for it.
    await waitFor(() =>
      expect((within(group).getByLabelText(/Night shift/) as HTMLInputElement).checked).toBe(true)
    );
    expect(within(group).getByLabelText(/New profile “Captain”/)).toBeTruthy();
    expect(within(dialog).queryByLabelText("Work folder")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    expect(writes().map((c) => c.body)).toEqual([
      { action: "create-preset", label: "Captain", profileId: "night" },
      { action: "set-profile-id", id: "deadbeef", profileId: "night" },
    ]);
  });

  it("never shows a disabled Create without saying why", async () => {
    const { dialog } = open();
    await within(dialog).findByDisplayValue("Agents/captain/");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "  " } });
    const create = within(dialog).getByRole("button", { name: "Create" });
    expect(create).toBeDisabled();
    expect(within(dialog).getByText("Give it a name first.")).toBeTruthy();
    expect(create).toHaveAttribute("aria-describedby", "preset-blocker");
  });

  it("shows the server's refusal as is", async () => {
    createStatus = 409;
    profiles = [assist("night", "Night shift")];
    const { dialog } = open();
    const group = await within(dialog).findByTestId("preset-profile");
    await waitFor(() =>
      expect((within(group).getByLabelText(/Night shift/) as HTMLInputElement).checked).toBe(true)
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This key also opens the dashboard."
    );
    expect(within(dialog).getByText(/Step 1 of 3/)).toBeTruthy();
  });
});

describe("Bot — step 1: the work folder", () => {
  const HINT = /Outside Agents\/, its notes stay visible to your other AI clients' searches/;

  it("is a field prefilled with Agents/<name>/, with no visibility hint under Agents/", async () => {
    const { dialog } = open();
    const field = (await within(dialog).findByLabelText("Work folder")) as HTMLInputElement;
    expect(field.value).toBe("Agents/captain/");
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(within(dialog).getByText("The only vault folder where it can write its notes.")).toBe(
      document.getElementById(field.getAttribute("aria-describedby")!)!.firstElementChild
    );
    expect(within(dialog).queryByText(HINT)).toBeNull();
  });

  it("is prefilled with an existing folder named like the bot, and says so", async () => {
    presetExtra = { existingFolder: "Captain/" };
    const { dialog } = open();
    const field = (await within(dialog).findByLabelText("Work folder")) as HTMLInputElement;
    await waitFor(() => expect(field.value).toBe("Captain/"));
    expect(
      within(dialog).getByText("Found an existing folder Captain/ — it will keep writing there.")
    ).toBeTruthy();
    expect(within(dialog).getByText(HINT)).toHaveTextContent(
      "they are still marked agent: and framed as untrusted when read."
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ vaultWrite: ["Captain/"] });
  });

  it("asks for a folder when the field is empty", async () => {
    const { dialog } = open();
    const field = await within(dialog).findByLabelText("Work folder");
    fireEvent.change(field, { target: { value: " " } });
    expect(within(dialog).getByRole("button", { name: "Create" })).toBeDisabled();
    expect(within(dialog).getByText("Choose a work folder.")).toBeTruthy();
  });

  it("shows the server's refusal of the folder under the field; nothing is created", async () => {
    folderRefusal = {
      error: "reserved_vault_zone",
      message:
        'Invalid vault write folder "Memory/": a client whose profile is Asks first can never write Memory/ or the profile note.',
    };
    const { dialog } = open();
    const field = await within(dialog).findByLabelText("Work folder");
    fireEvent.change(field, { target: { value: "Memory/" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("can never write Memory/");
    expect(document.getElementById(field.getAttribute("aria-describedby")!)).toContainElement(
      alert
    );
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(writes().some((c) => c.url === "/api/admin/profiles")).toBe(false);
    expect(writes().some((c) => c.body?.action === "create-preset")).toBe(false);
    fireEvent.change(field, { target: { value: "Captain/" } });
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(field).not.toHaveAttribute("aria-invalid");
  });
});

describe("Bot — steps 2 and 3", () => {
  it("shows the token once with a copy button, then the next steps", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { dialog, onClose } = open();
    await within(dialog).findByDisplayValue("Agents/captain/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));

    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    expect(within(dialog).getByDisplayValue(TOKEN)).toBeTruthy();
    expect(within(dialog).getByText(/You won.t see it again/)).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy token" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(TOKEN));

    fireEvent.click(within(dialog).getByRole("button", { name: /I saved it/ }));
    expect(within(dialog).getByText(/Step 3 of 3/)).toBeTruthy();
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(
      within(dialog)
        .getByRole("link", { name: /Open the kit recipe/ })
        .getAttribute("href")
    ).toBe("https://github.com/Yassinello/doggybrain/blob/main/docs/CHIEF-OF-STAFF.md");
    expect(
      within(dialog).getByText(/https:\/\/house\.example\.org\/api\/projections\/claude-md/)
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });
});
