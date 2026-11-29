/**
 * @vitest-environment jsdom
 */
/**
 * UX audit 2026-11 (U11, U13) — "+ Chief of staff" is a three-step flow:
 *   1. name + the tools grouped by connector, with what each one does (the
 *      glossary's words); "Create" says why when it cannot be used; the
 *      work folder is a field: prefilled, replaced by an existing folder
 *      named like the assistant, and the server's refusal shows under it;
 *   2. the token, shown once, with a copy button and "you won't see it
 *      again";
 *   3. next steps: the kit recipe and the CLAUDE.md projection URL.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DevicePresetModal } from "../../app/config/tabs/device-preset-modal";
import { EFFECTS_GLOSSARY } from "../../app/components/glossary";

const TOKEN = "kbm_" + "7".repeat(64);
const settings = {
  label: "Chief of staff",
  access: "assist",
  tools: ["gmail_inbox", "gmail_send", "gmail_draft", "vault_write", "notion_search"],
  vaultWrite: ["Agents/chief-of-staff/"],
  approvalTtlSeconds: 14_400,
  budgets: { outbound: 30, proposals: 100, external: 100, egress: 200, vaultWrites: 500 },
  profiles: ["default"],
};
const catalog = {
  connectors: [
    {
      label: "Google Workspace",
      tools: [
        { name: "gmail_inbox", effect: "read", egress: false, assist: "read" },
        { name: "gmail_send", effect: "outbound", egress: false, assist: "approval" },
        { name: "gmail_draft", effect: "external", egress: false, assist: "list-only" },
      ],
    },
    {
      label: "Obsidian Vault",
      tools: [{ name: "vault_write", effect: "memory", egress: false, assist: "own-folder" }],
    },
    {
      label: "Notion",
      tools: [{ name: "notion_search", effect: "read", egress: false, assist: "read" }],
    },
  ],
};

let posts: Record<string, unknown>[] = [];
let createStatus = 200;
/** What "preset-settings" adds to its answer (`existingFolder`). */
let presetExtra: Record<string, unknown> = {};
let refusal: Record<string, unknown> = {};

beforeEach(() => {
  posts = [];
  createStatus = 200;
  presetExtra = {};
  refusal = { message: "This key also opens the dashboard." };
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(body);
      const out =
        body.action === "preset-settings"
          ? { status: 200, json: { preset: "chief-of-staff", settings, ...presetExtra } }
          : createStatus === 200
            ? { status: 200, json: { token: TOKEN, tokenId: "deadbeef" } }
            : { status: createStatus, json: refusal };
      return {
        ok: out.status < 400,
        status: out.status,
        json: () => Promise.resolve(out.json),
      } as unknown as Response;
    }
    const url = String(input);
    return {
      ok: true,
      status: 200,
      json: () => Promise.resolve(url.includes("connector-status") ? catalog : {}),
    } as unknown as Response;
  });
});

function open() {
  const onClose = vi.fn();
  render(<DevicePresetModal baseUrl="https://house.example.org" onClose={onClose} />);
  return { onClose, dialog: screen.getByRole("dialog") };
}

describe("Chief of staff — step 1: name and tools", () => {
  it("prepares the preset without a Prepare click and groups tools by connector", async () => {
    const { dialog } = open();
    expect(within(dialog).getByText(/Step 1 of 3/)).toBeTruthy();
    expect(await within(dialog).findByDisplayValue("Agents/chief-of-staff/")).toBeTruthy();
    await within(dialog).findByText("Google Workspace");
    const google = dialog.querySelector('[data-connector="Google Workspace"]') as HTMLElement;
    expect(within(google).getByText("gmail_send")).toBeTruthy();
    // Effects in the glossary's words.
    expect(within(google).getByText(`· ${EFFECTS_GLOSSARY.outbound.label}`)).toBeTruthy();
    expect(within(google).getByText(`· ${EFFECTS_GLOSSARY.external.label}`)).toBeTruthy();
    expect(within(google).getByText("Asks you first")).toBeTruthy();
    expect(within(google).getByText("Only if listed")).toBeTruthy();
    const vault = dialog.querySelector('[data-connector="Obsidian Vault"]') as HTMLElement;
    expect(within(vault).getByText("Own folder only")).toBeTruthy();
    expect(posts[0]).toEqual({ action: "preset-settings", label: "Chief of staff" });
  });

  it("never shows a disabled Create without saying why", async () => {
    const { dialog } = open();
    await within(dialog).findByDisplayValue("Agents/chief-of-staff/");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "  " } });
    const create = within(dialog).getByRole("button", { name: "Create" });
    expect(create).toBeDisabled();
    expect(within(dialog).getByText("Give it a name first.")).toBeTruthy();
    expect(create).toHaveAttribute("aria-describedby", "preset-blocker");
  });

  it("unticking every tool explains why Create is off", async () => {
    const { dialog } = open();
    await within(dialog).findByDisplayValue("Agents/chief-of-staff/");
    for (const t of settings.tools) fireEvent.click(within(dialog).getByLabelText(new RegExp(t)));
    expect(within(dialog).getByRole("button", { name: "Create" })).toBeDisabled();
    expect(within(dialog).getByText("Tick at least one tool.")).toBeTruthy();
  });

  it("shows the server's refusal as is", async () => {
    createStatus = 409;
    const { dialog } = open();
    await within(dialog).findByDisplayValue("Agents/chief-of-staff/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This key also opens the dashboard."
    );
    expect(within(dialog).getByText(/Step 1 of 3/)).toBeTruthy();
  });
});

describe("Chief of staff — step 1: the work folder", () => {
  const HINT = /Outside Agents\/, its notes stay visible to your other AI clients' searches/;

  it("is a field prefilled with Agents/<name>/, with no visibility hint under Agents/", async () => {
    const { dialog } = open();
    const field = (await within(dialog).findByLabelText("Work folder")) as HTMLInputElement;
    expect(field.value).toBe("Agents/chief-of-staff/");
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(within(dialog).getByText("The only vault folder where it can write its notes.")).toBe(
      document.getElementById(field.getAttribute("aria-describedby")!)!.firstElementChild
    );
    expect(within(dialog).queryByText(/Found an existing folder/)).toBeNull();
    expect(within(dialog).queryByText(HINT)).toBeNull();
  });

  it("is prefilled with an existing folder named like the assistant, and says so", async () => {
    presetExtra = { existingFolder: "Captain/" };
    const { dialog } = open();
    const field = (await within(dialog).findByLabelText("Work folder")) as HTMLInputElement;
    expect(field.value).toBe("Captain/");
    expect(
      within(dialog).getByText(
        "Found an existing folder Captain/ — the assistant will keep writing there."
      )
    ).toBeTruthy();
    // Rule 8: only notes under Agents/ leave the other clients' searches.
    expect(within(dialog).getByText(HINT)).toHaveTextContent(
      "they are still marked agent: and framed as untrusted when read."
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    expect(posts.at(-1)).toEqual({
      action: "create-preset",
      label: "Chief of staff",
      tools: settings.tools,
      workFolder: "Captain/",
    });
  });

  it("sends the folder the owner typed, and asks for one when the field is empty", async () => {
    presetExtra = { existingFolder: "Captain/" };
    const { dialog } = open();
    const field = await within(dialog).findByLabelText("Work folder");
    fireEvent.change(field, { target: { value: " " } });
    expect(within(dialog).getByRole("button", { name: "Create" })).toBeDisabled();
    expect(within(dialog).getByText("Choose a work folder.")).toBeTruthy();
    fireEvent.change(field, { target: { value: " Agents/captain " } });
    // The owner's own folder: no "found" line, and no hint under Agents/.
    expect(within(dialog).queryByText(/Found an existing folder/)).toBeNull();
    expect(within(dialog).queryByText(HINT)).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    expect(posts.at(-1)).toMatchObject({ action: "create-preset", workFolder: "Agents/captain" });
  });

  it("shows the server's refusal of the folder under the field, until it is edited", async () => {
    createStatus = 409;
    refusal = {
      error: "reserved_vault_zone",
      message:
        'Invalid vault write folder "Memory/": an unattended assistant can never write Memory/ or the profile note.',
    };
    const { dialog } = open();
    const field = await within(dialog).findByLabelText("Work folder");
    fireEvent.change(field, { target: { value: "Memory/" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("an unattended assistant can never write Memory/");
    expect(posts.at(-1)).toMatchObject({ action: "create-preset", workFolder: "Memory/" });
    // Next to the field, and tied to it; nothing was created.
    expect(document.getElementById(field.getAttribute("aria-describedby")!)).toContainElement(
      alert
    );
    expect(field).toHaveAttribute("aria-invalid", "true");
    // One message at a time: the refusal replaces the visibility hint.
    expect(within(dialog).queryByText(HINT)).toBeNull();
    expect(within(dialog).getByText(/Step 1 of 3/)).toBeTruthy();
    fireEvent.change(field, { target: { value: "Captain/" } });
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).getByText(HINT)).toBeTruthy();
    expect(field).not.toHaveAttribute("aria-invalid");
  });
});

describe("Chief of staff — steps 2 and 3", () => {
  it("shows the token once with a copy button, then the next steps", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { dialog, onClose } = open();
    await within(dialog).findByDisplayValue("Agents/chief-of-staff/");
    fireEvent.click(within(dialog).getByLabelText(/gmail_draft/));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));

    expect(await within(dialog).findByText(/Step 2 of 3/)).toBeTruthy();
    expect(posts.at(-1)).toEqual({
      action: "create-preset",
      label: "Chief of staff",
      tools: ["gmail_inbox", "gmail_send", "vault_write", "notion_search"],
    });
    expect(within(dialog).getByDisplayValue(TOKEN)).toBeTruthy();
    expect(within(dialog).getByText(/You won.t see it again/)).toBeTruthy();
    // No close button while the token is on screen: the owner moves on explicitly.
    expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy token" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(TOKEN));
    expect(await within(dialog).findByText("Copied ✓")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: /I saved it/ }));
    expect(within(dialog).getByText(/Step 3 of 3/)).toBeTruthy();
    // The token is gone from the screen.
    expect(within(dialog).queryByDisplayValue(TOKEN)).toBeNull();
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(
      within(dialog)
        .getByRole("link", { name: /Open the kit recipe/ })
        .getAttribute("href")
    ).toBe("https://github.com/Yassinello/kebab-mcp/blob/main/docs/CHIEF-OF-STAFF.md");
    expect(
      within(dialog).getByText(/https:\/\/house\.example\.org\/api\/projections\/claude-md/)
    ).toBeTruthy();
    expect(within(dialog).getByText("https://house.example.org/api/mcp")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });
});
