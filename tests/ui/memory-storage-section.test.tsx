/**
 * Memory spec v2, lot 2 (MST-01..MST-04): Memory → Storage — where the
 * notes are stored and why (an environment variable wins and the screen
 * says so), GitHub setup (token never shown again, repository picked from
 * the list GitHub returns), Google Drive setup (folder browser), the copy
 * (report first, then progress until done), and the Obsidian help.
 */
/// <reference lib="dom" />
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemoryStorageSection } from "@/../app/config/tabs/memory-storage";
import { MemoryTab } from "@/../app/config/tabs/memory";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function storageState(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    active: { kind: "kv", reason: "default" },
    envOverride: null,
    setting: {
      kind: "kv",
      updatedAt: null,
      github: { repo: null, branch: null, root: "", tokenSaved: false },
      drive: null,
    },
    configured: { kv: true, github: false, drive: false },
    kv: { notes: 12, totalBytes: 4096 },
    google: { accounts: [{ slug: "me", name: "me@example.com" }] },
    job: null,
    ...over,
  };
}

const REPORT = {
  sourceNotes: 3,
  targetNotes: 1,
  toCopy: 2,
  bytesToCopy: 2048,
  conflicts: 1,
  toCompare: 0,
  unchanged: 0,
  skipped: 0,
  tooLarge: 0,
  samples: { conflicts: ["Projects/acme.md"], skipped: [], tooLarge: [] },
};

function job(phase: string, over: Record<string, unknown> = {}) {
  return {
    id: "j1",
    from: "kv",
    to: "github",
    switchAfter: true,
    phase,
    conflictFolder: "Conflicts/2026-11-30",
    finishedAt: null,
    report: REPORT,
    items: 3,
    progress: { done: 0, total: 3, copied: 0, replaced: 0, keptAside: 0, unchanged: 0, failed: 0 },
    failures: [],
    index: null,
    error: null,
    ...over,
  };
}

function stub(routes: (body: Record<string, unknown> | undefined) => Response | undefined) {
  const calls: Array<Record<string, unknown> | undefined> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      calls.push(body);
      return routes(body) ?? json({ ok: false, message: "unexpected" }, 500);
    })
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Memory → Storage", () => {
  it("shows the storage in use, and says when an environment variable decides", async () => {
    stub(() =>
      json(
        storageState({
          active: { kind: "github", reason: "github-credentials" },
          envOverride: { variable: "GITHUB_PAT", kind: "github" },
        })
      )
    );
    render(<MemoryStorageSection />);
    const now = await screen.findByRole("region", { name: "Where your notes live" });
    expect(within(now).getByText("GitHub repository")).toBeInTheDocument();
    expect(
      within(now).getByText(/environment variables GITHUB_PAT and GITHUB_REPO decide/)
    ).toBeInTheDocument();
    expect(within(now).getByText(/Settings → Environment Variables/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use without copying" })).not.toBeInTheDocument();
    // MST-04: the Obsidian help, with the warning about writing the same files.
    expect(
      screen.getByText(/Doggybrain and Obsidian then write the same files/)
    ).toBeInTheDocument();
    expect(screen.getByText("With a GitHub repository")).toBeInTheDocument();
    expect(screen.getByText("With Google Drive")).toBeInTheDocument();
  });

  it("GitHub: paste a token, pick a repository from GitHub's list, save; the token is never shown", async () => {
    let state = storageState();
    const calls = stub((body) => {
      if (!body) return json(state);
      if (body.action === "github-repos") {
        return json({
          ok: true,
          repos: [
            { fullName: "me/notes", private: true, defaultBranch: "main", canWrite: true },
            { fullName: "me/site", private: false, defaultBranch: "main", canWrite: false },
          ],
        });
      }
      if (body.action === "github-save") {
        state = storageState({
          setting: {
            ...storageState().setting,
            github: { repo: "me/notes", branch: "main", root: "vault", tokenSaved: true },
          },
          configured: { kv: true, github: true, drive: false },
        });
        return json(state);
      }
      if (body.action === "github-test") {
        return json({
          ok: true,
          check: {
            ok: true,
            message: "Doggybrain can read and write the folder vault of me/notes (3 notes found).",
          },
        });
      }
      return undefined;
    });
    render(<MemoryStorageSection />);
    const card = (await screen.findByRole("heading", { name: "GitHub repository" })).closest("div")!
      .parentElement as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Set up" }));
    const token = screen.getByLabelText("GitHub token");
    expect(token).toHaveAttribute("type", "password");
    fireEvent.change(token, { target: { value: "github_pat_SECRET" } });
    fireEvent.click(screen.getByRole("button", { name: "Show my repositories" }));
    const repo = await screen.findByLabelText("Repository");
    expect(within(repo).getByRole("option", { name: "me/site (read only)" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Folder in the repository (optional)"), {
      target: { value: "vault" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/can read and write the folder vault/)).toBeInTheDocument();
    expect(calls).toContainEqual({
      action: "github-save",
      repo: "me/notes",
      root: "vault",
      token: "github_pat_SECRET",
    });
    expect(screen.getByLabelText("GitHub token")).toHaveValue("");
    expect(document.body.textContent).not.toContain("github_pat_SECRET");
    expect(screen.getByText("A token is saved. It is never shown again.")).toBeInTheDocument();
    expect(within(card).getByText("Ready")).toHaveAttribute("data-tone", "neutral");
  });

  it("Google Drive: browse, create a folder, use it", async () => {
    let state = storageState();
    const calls = stub((body) => {
      if (!body) return json(state);
      if (body.action === "drive-folders") {
        return body.parent
          ? json({ ok: true, parent: { id: "f9", name: "Brain" }, folders: [] })
          : json({
              ok: true,
              parent: { id: "root", name: "My Drive" },
              folders: [{ id: "f1", name: "Work" }],
            });
      }
      if (body.action === "drive-create")
        return json({ ok: true, folder: { id: "f9", name: "Brain" } });
      if (body.action === "drive-save") {
        state = storageState({
          setting: {
            ...storageState().setting,
            drive: { account: "me", folderId: "f9", folderName: "Brain" },
          },
          configured: { kv: true, github: false, drive: true },
        });
        return json({ ...state, access: "full" });
      }
      if (body.action === "drive-test") {
        return json({
          ok: true,
          check: { ok: true, message: 'Doggybrain can read and write "Brain" (0 notes found).' },
        });
      }
      return undefined;
    });
    render(<MemoryStorageSection />);
    const heading = await screen.findByRole("heading", { name: "Google Drive" });
    const card = heading.closest("div")!.parentElement as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Set up" }));
    expect(
      screen.getByRole("link", { name: "connect Google with storage access" })
    ).toHaveAttribute("href", "/api/auth/google?storage=full");
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder" }));
    expect(await screen.findByRole("button", { name: "Work" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("New folder here"), { target: { value: "Brain" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use “Brain”" }));
    expect(await screen.findByText(/can read and write "Brain"/)).toBeInTheDocument();
    expect(calls).toContainEqual({ action: "drive-save", account: "me", folderId: "f9" });
  });

  it("move: report first, then the copy runs to the end and switches", async () => {
    let state = storageState({
      setting: {
        ...storageState().setting,
        github: { repo: "me/notes", branch: "main", root: "", tokenSaved: true },
      },
      configured: { kv: true, github: true, drive: false },
    });
    let steps = 0;
    const calls = stub((body) => {
      if (!body) return json(state);
      if (body.action === "move-report") return json({ ok: true, job: job("ready") });
      if (body.action === "move-start") {
        return json({
          ok: true,
          job: job("copy", { progress: { ...job("copy").progress, done: 1, copied: 1 } }),
        });
      }
      if (body.action === "move-step") {
        steps++;
        state = { ...state, active: { kind: "github", reason: "setting" } };
        return json({
          ok: true,
          job: job("done", {
            progress: {
              done: 3,
              total: 3,
              copied: 2,
              replaced: 1,
              keptAside: 0,
              unchanged: 0,
              failed: 0,
            },
            index: { started: true, finished: true, done: 3, total: 3 },
          }),
        });
      }
      return undefined;
    });
    render(<MemoryStorageSection />);
    fireEvent.change(await screen.findByLabelText("Copy to"), { target: { value: "github" } });
    fireEvent.click(screen.getByRole("button", { name: "Check what will be copied" }));
    expect(await screen.findByText(/2 new notes to copy \(2 KB\)/)).toBeInTheDocument();
    expect(screen.getByText(/the other one under Conflicts\/2026-11-30\//)).toBeInTheDocument();
    expect(
      screen.getByText(/Nothing is ever deleted or changed in Doggybrain database/)
    ).toBeInTheDocument();
    expect(calls).toContainEqual({
      action: "move-report",
      from: "kv",
      to: "github",
      switchAfter: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Copy my notes" }));
    expect(
      await screen.findByText("Done. Doggybrain now stores your notes in GitHub repository.")
    ).toBeInTheDocument();
    expect(steps).toBe(1);
    expect(screen.getByText(/2 notes copied/)).toBeInTheDocument();
  });

  it("is the third section of the Memory page", async () => {
    stub((body) => (body ? undefined : json(storageState())));
    window.history.replaceState(null, "", "/config?tab=memory&section=storage");
    render(<MemoryTab />);
    expect(screen.getByRole("tab", { name: "Storage" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByTestId("memory-storage")).toBeInTheDocument());
    window.history.replaceState(null, "", "/");
  });

  it("UX 2026-11: a repository saved in Connectors → Memory Vault — named, green In use, changeable here", async () => {
    let state = storageState({
      active: { kind: "github", reason: "github-connectors", notes: 842 },
      github: {
        repo: "me/brain",
        branch: "main",
        root: "",
        url: "https://github.com/me/brain",
        source: "connectors",
      },
      configured: { kv: true, github: true, drive: false },
    });
    const calls = stub((body) => {
      if (!body) return json(state);
      if (body.action === "github-repos") {
        return json({
          ok: true,
          repos: [{ fullName: "me/other", private: true, defaultBranch: "main", canWrite: true }],
        });
      }
      if (body.action === "github-save") {
        state = { ...state };
        return json(state);
      }
      if (body.action === "github-test")
        return json({ ok: true, check: { ok: true, message: "ok" } });
      return undefined;
    });
    render(<MemoryStorageSection />);
    const now = await screen.findByRole("region", { name: "Where your notes live" });
    expect(within(now).getByRole("link", { name: "me/brain" })).toHaveAttribute(
      "href",
      "https://github.com/me/brain"
    );
    expect(within(now).getByText(/branch main/)).toBeInTheDocument();
    expect(within(now).getByText("842 notes stored there.")).toBeInTheDocument();
    expect(within(now).getByText(/Set in Connectors → Memory Vault/)).toBeInTheDocument();
    expect(within(now).queryByText(/Set by your host/)).not.toBeInTheDocument();
    expect(within(now).getByText("In use")).toHaveAttribute("data-tone", "ok");

    const github = screen.getByTestId("storage-card-github");
    expect(within(github).getByText("In use")).toHaveAttribute("data-tone", "ok");
    expect(within(github).queryByText("Not set up")).not.toBeInTheDocument();
    expect(within(github).getByText(/saved in Connectors → Memory Vault/)).toBeInTheDocument();
    // Good for / Keep in mind on every card.
    expect(within(github).getByText("Good for")).toBeInTheDocument();
    expect(within(github).getByText("Needs a GitHub token")).toBeInTheDocument();
    const kv = screen.getByTestId("storage-card-kv");
    expect(within(kv).getByText("Ready")).toHaveAttribute("data-tone", "neutral");
    expect(within(kv).getByText("Obsidian cannot open these notes")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("storage-card-drive")).getByText("Not set up")
    ).toHaveAttribute("data-tone", "muted");
    // Not a host lock: another storage can be picked here.
    expect(within(kv).getByRole("button", { name: "Use without copying" })).toBeEnabled();

    // Another repository, from this screen: saving it makes it the one in use.
    fireEvent.click(within(github).getByRole("button", { name: "Use another repository" }));
    expect(
      screen.getByText(/replaces the repository of Connectors → Memory Vault/)
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("GitHub token"), { target: { value: "github_pat_X" } });
    fireEvent.click(screen.getByRole("button", { name: "Show my repositories" }));
    await screen.findByRole("option", { name: "me/other (private)" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({ action: "github-save", repo: "me/other", use: true })
      )
    );
  });

  it("UX 2026-11: Move your notes is disabled, with the reason, while only one storage is set up", async () => {
    stub(() => json(storageState()));
    render(<MemoryStorageSection />);
    const box = await screen.findByTestId("move-unavailable");
    const button = within(box).getByRole("button", { name: "Check what will be copied" });
    expect(button).toBeDisabled();
    const reason = document.getElementById(button.getAttribute("aria-describedby")!)!;
    expect(reason).toHaveTextContent(/Only one storage is set up \(Doggybrain database\)/);
  });
});
