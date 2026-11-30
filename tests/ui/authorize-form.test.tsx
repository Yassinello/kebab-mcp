/**
 * @vitest-environment jsdom
 */
/**
 * OAuth consent form, profiles v3 (docs/specs/profiles-cdc.md §6.2,
 * PRF-11): "Claude will connect to your brain with the profile [▾] — <mode
 * label>", the mode's subtitle, Allow / Deny. No name, skill tags or access
 * level any more; the POST carries `profileId`. Audit 2026-11 (A3): a clear
 * redirect target for native apps.
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthorizeForm } from "../../app/oauth/authorize/authorize-form";
import { ACCESS_LEVEL_SUBTITLES } from "@/core/access-levels";

const base = {
  query: "client_id=kc_x",
  clientName: "Claude",
  clientId: "kc_x",
  clientKind: "dcr",
  redirectTarget: "claude.ai",
  redirectIsApp: false,
  profiles: [
    { id: "default", name: "Assistant", mode: "full" as const },
    { id: "captain", name: "Captain", mode: "assist" as const },
  ],
};

function sentBody(): Record<string, unknown> {
  const call = vi.mocked(globalThis.fetch).mock.calls[0]!;
  return JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;
}

describe("AuthorizeForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ message: "stop here" }),
    } as unknown as Response);
  });

  it("one sentence: the client, the profile (default preselected) and its mode", async () => {
    render(<AuthorizeForm {...base} />);
    const box = screen.getByTestId("consent-profile");
    expect(box).toHaveTextContent(
      "Claude will connect to your brain with the profile ProfileAssistantCaptain — Acts directly"
    );
    expect(screen.getByText(ACCESS_LEVEL_SUBTITLES.full)).toBeTruthy();
    const select = screen.getByLabelText("Profile") as HTMLSelectElement;
    expect(select.value).toBe("default");
    expect(select).toHaveAttribute("aria-describedby");
    // The old fields are gone.
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.queryByText(/Name in your Devices list/)).toBeNull();
    expect(screen.queryByText(/Skills this client sees/)).toBeNull();
    expect(screen.queryByText("Everything")).toBeNull();

    fireEvent.click(screen.getByText("Allow"));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).toEqual({
      query: "client_id=kc_x",
      decision: "approve",
      profileId: "default",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("stop here");
  });

  it("sends the profile the owner picks, and shows its mode and subtitle", async () => {
    render(<AuthorizeForm {...base} />);
    fireEvent.change(screen.getByLabelText("Profile"), { target: { value: "captain" } });
    expect(screen.getByTestId("consent-mode")).toHaveTextContent("Asks first");
    expect(screen.getByText(ACCESS_LEVEL_SUBTITLES.assist)).toBeTruthy();
    fireEvent.click(screen.getByText("Deny"));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ decision: "deny", profileId: "captain" });
  });

  it("a Custom profile shows 'Custom · based on <mode>' and its summary, not the mode's subtitle", () => {
    render(
      <AuthorizeForm
        {...base}
        profiles={[
          {
            id: "default",
            name: "Assistant",
            mode: "full",
            custom: true,
            summary: "2 changes from Acts directly: 1 asks you · 1 blocked",
          },
        ]}
      />
    );
    expect(screen.getByTestId("consent-mode")).toHaveTextContent("Custom · based on Acts directly");
    expect(screen.getByText("2 changes from Acts directly: 1 asks you · 1 blocked")).toBeTruthy();
    expect(screen.queryByText(ACCESS_LEVEL_SUBTITLES.full)).toBeNull();
  });

  it("shows the full redirect target of a native app", () => {
    render(
      <AuthorizeForm
        {...base}
        redirectTarget="cursor://anysphere.cursor-mcp/oauth/callback"
        redirectIsApp
      />
    );
    expect(screen.getByText("cursor://anysphere.cursor-mcp/oauth/callback")).toBeTruthy();
    expect(screen.getByText(/this app on your computer/)).toBeTruthy();
  });

  it("preselects the client's own profile on re-authorization", () => {
    render(<AuthorizeForm {...base} existing={{ label: "Claude perso", profileId: "captain" }} />);
    expect((screen.getByLabelText("Profile") as HTMLSelectElement).value).toBe("captain");
    expect(screen.getByText(/already in your AI clients as “Claude perso”/)).toBeTruthy();
  });
});
