/**
 * Settings → Your data: "Take your brain to go" (summary, notes choice,
 * secrets behind a passphrase) and "Bring your brain" (file → checks →
 * preview → strategy → passphrase → import in steps → result).
 */
/// <reference lib="dom" />
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { strToU8, zipSync } from "fflate";
import { TakeYourBrain, BringYourBrain } from "@/../app/config/tabs/brain-move";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SUMMARY = {
  counts: {
    about: 2,
    skills: 3,
    memory: 12,
    notes: 40,
    profiles: 2,
    customTools: 1,
    api: 1,
    connectors: 1,
    settings: 4,
    clients: 2,
    secrets: 3,
  },
  memoryNotes: 4,
  notes: { storage: "github", canReference: true, where: "alex/vault", bytes: 2048 },
  secretsAvailable: 3,
  secretNames: ["GITHUB_PAT", "NOTION_API_KEY", "SLACK_BOT_TOKEN"],
};

describe("Take your brain to go", () => {
  it("shows the counts, the notes choice, and asks a passphrase for secrets", async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
        });
        if ((init?.method ?? "GET") === "GET")
          return Promise.resolve(json({ ok: true, summary: SUMMARY }));
        return Promise.resolve(
          new Response(new Uint8Array([80, 75, 5, 6]), {
            status: 200,
            headers: {
              "Content-Disposition": 'attachment; filename="doggybrain-2026-11-30.dbrain"',
            },
          })
        );
      })
    );
    const createUrl = vi.fn(() => "blob:x");
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() })
    );
    render(<TakeYourBrain />);
    const summary = await screen.findByTestId("brain-summary");
    expect(summary).toHaveTextContent("Skills3");
    expect(summary).toHaveTextContent("Memory facts12");
    expect(summary).toHaveTextContent("Secretsnot included");

    fireEvent.click(screen.getByLabelText(/Keep my notes where they are/));
    expect(summary).toHaveTextContent("Notesstay in GitHub");

    fireEvent.click(screen.getByLabelText(/Include secrets/));
    const button = screen.getByRole("button", { name: "Download my brain (.dbrain)" });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Passphrase"), {
      target: { value: "bakery opens at seven" },
    });
    expect(screen.getByText(/Strength: Fair|Strength: Strong/)).toBeInTheDocument();
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type it again"), {
      target: { value: "bakery opens at seven" },
    });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(await screen.findByText(/Saved as doggybrain-2026-11-30.dbrain/)).toBeInTheDocument();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("/api/admin/brain/export");
    expect(post.body).toEqual({
      notes: "reference",
      includeSecrets: true,
      passphrase: "bakery opens at seven",
    });
    expect(createUrl).toHaveBeenCalled();
  });
});

function brainFile(withSecrets = false): File {
  const manifest = {
    format: "doggybrain-brain",
    version: 1,
    id: "ab".repeat(12),
    createdAt: "2026-11-30T10:00:00.000Z",
    app: { name: "Doggybrain", version: "0.1.29" },
    notes: { mode: "included", storage: "kv", github: null, drive: null, count: 1, parts: 1 },
    secrets: { included: withSecrets, count: withSecrets ? 2 : 0 },
    counts: {},
    files: {
      "brain/about.json": { sha256: "0".repeat(64), bytes: 2 },
      "notes/index.json": { sha256: "0".repeat(64), bytes: 2 },
      "notes/part-0001.json": { sha256: "0".repeat(64), bytes: 2 },
      ...(withSecrets ? { "secrets.json": { sha256: "0".repeat(64), bytes: 2 } } : {}),
    },
  };
  const zip = zipSync({
    "manifest.json": strToU8(JSON.stringify(manifest)),
    "brain/about.json": strToU8('{"items":[]}'),
    "notes/index.json": strToU8('{"notes":[]}'),
    "notes/part-0001.json": strToU8('{"notes":[]}'),
    ...(withSecrets ? { "secrets.json": strToU8("{}") } : {}),
  });
  return new File([zip], "doggybrain-2026-11-30.dbrain");
}

function report(category: string, label: string, added: number, unchanged = 0, conflicts = 0) {
  return {
    category,
    label,
    total: added + unchanged + conflicts,
    added,
    unchanged,
    conflicts,
    skipped: 0,
    samples: { added: [], conflicts: conflicts ? ["Notes/idea.md"] : [] },
    notes: [],
  };
}

function importApi(opts: { wrongPass?: boolean; rights?: boolean; storage?: boolean } = {}) {
  const calls: Call[] = [];
  const order = ["brain/about.json", "secrets.json", "notes/part-0001.json"];
  const done: string[] = [];
  const job = (phase: string) => ({
    id: "ab".repeat(12),
    strategy: "keep",
    phase,
    startedAt: "2026-11-30T10:00:00.000Z",
    done: [...done],
    cursor: null,
    results:
      phase === "done"
        ? {
            about: { added: 1, replaced: 0, kept: 0, unchanged: 0, failed: 0 },
            notes: { added: 3, replaced: 0, kept: 1, unchanged: 0, failed: 0 },
          }
        : {},
    reconnect: [],
    warnings: phase === "done" ? ["Add the GitHub token again."] : [],
    index: null,
    manifest: {},
    next: phase === "importing" ? (order.find((p) => !done.includes(p)) ?? null) : null,
  });
  let phase = "importing";
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ url: String(input), method: init?.method ?? "GET", body });
      if (!body) {
        return Promise.resolve(
          json({
            ok: true,
            job: null,
            storage: "kv",
            reconnect:
              phase === "done" ? [{ label: "Laptop", kind: "token", profileId: "default" }] : [],
          })
        );
      }
      switch (body.action) {
        case "inspect":
          if (body.path === "secrets.json") {
            return Promise.resolve(
              opts.wrongPass && body.passphrase !== "the right one!!"
                ? json(
                    {
                      ok: false,
                      error: "wrong_passphrase",
                      message: "This passphrase does not open the secrets.",
                    },
                    400
                  )
                : json({ ok: true, report: report("secrets", "Secrets", 2) })
            );
          }
          if (body.path === "brain/about.json") {
            return Promise.resolve(
              json({
                ok: true,
                report: {
                  ...report("about", "About you and instructions", 1, 0, 1),
                  ...(opts.storage
                    ? { storage: [{ name: "settings:vaultStorage", when: "always" }] }
                    : {}),
                  ...(opts.rights
                    ? {
                        rights: [
                          {
                            profile: "Work",
                            when: "replace",
                            changes: ["Mode: Read only → Acts directly"],
                          },
                        ],
                      }
                    : {}),
                },
              })
            );
          }
          if (body.path === "notes/index.json") {
            return Promise.resolve(json({ ok: true, report: report("notes", "Notes", 3, 2, 1) }));
          }
          return Promise.resolve(json({ ok: true, report: null }));
        case "start":
          return Promise.resolve(json({ ok: true, job: job("importing") }));
        case "apply":
          done.push(String(body.path));
          if (done.length === order.length) phase = "index";
          return Promise.resolve(json({ ok: true, job: job(phase) }));
        case "step":
          phase = "done";
          return Promise.resolve(json({ ok: true, job: job("done") }));
        default:
          return Promise.resolve(json({ ok: true }));
      }
    })
  );
  return calls;
}

describe("Bring your brain", () => {
  it("checks the file, shows the preview, imports in steps and shows the result", async () => {
    const calls = importApi();
    render(<BringYourBrain />);
    fireEvent.change(screen.getByLabelText("Your brain file (.dbrain)"), {
      target: { files: [brainFile(true)] },
    });
    const preview = await screen.findByTestId("brain-preview");
    expect(within(preview).getByRole("row", { name: /^Notes/ })).toHaveTextContent(/321$/);
    expect(preview).toHaveTextContent("Different: Notes/idea.md");
    // Notes parts and secrets are not sent for the preview.
    expect(calls.filter((c) => c.body?.action === "inspect").map((c) => c.body?.path)).toEqual([
      undefined,
      "brain/about.json",
      "notes/index.json",
    ]);

    const go = screen.getByRole("button", { name: "Bring my brain" });
    expect(go).toBeDisabled(); // the passphrase is not checked yet
    fireEvent.change(screen.getByLabelText("Passphrase chosen at export"), {
      target: { value: "the right one!!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByText(/Passphrase OK: 2 new/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Replace it with the version in the file"));
    fireEvent.click(go);

    expect(await screen.findByText("Your brain is here.")).toBeInTheDocument();
    const result = screen.getByTestId("brain-result");
    expect(result).toHaveTextContent("Notes3010");
    expect(screen.getByText("1 things to look at")).toBeInTheDocument();
    expect(calls.find((c) => c.body?.action === "start")?.body?.strategy).toBe("replace");
    const applies = calls.filter((c) => c.body?.action === "apply");
    expect(applies.map((c) => c.body?.path)).toEqual([
      "brain/about.json",
      "secrets.json",
      "notes/part-0001.json",
    ]);
    expect(applies[1]!.body?.passphrase).toBe("the right one!!");
    await waitFor(() => expect(screen.getByTestId("brain-reconnect")).toHaveTextContent("Laptop"));
    expect(screen.getByRole("link", { name: "Connect an AI client" })).toHaveAttribute(
      "href",
      "/config?tab=devices&connect=1"
    );
  });

  it("B-04 — replace asks the owner to confirm the rights a profile gains", async () => {
    const calls = importApi({ rights: true });
    render(<BringYourBrain />);
    fireEvent.change(screen.getByLabelText("Your brain file (.dbrain)"), {
      target: { files: [brainFile(false)] },
    });
    await screen.findByTestId("brain-preview");
    const go = screen.getByRole("button", { name: "Bring my brain" });
    // Keep: the profile here stays, nothing to confirm.
    expect(screen.queryByTestId("brain-rights")).toBeNull();
    expect(go).toBeEnabled();
    fireEvent.click(screen.getByLabelText("Replace it with the version in the file"));
    expect(screen.getByTestId("brain-rights")).toHaveTextContent("Mode: Read only → Acts directly");
    expect(go).toBeDisabled();
    fireEvent.click(screen.getByLabelText("I confirm these profiles get these rights"));
    expect(go).toBeEnabled();
    fireEvent.click(go);
    expect(await screen.findByText("Your brain is here.")).toBeInTheDocument();
    expect(calls.find((c) => c.body?.action === "start")?.body?.confirmRights).toBe(true);
  });

  it("2026-12 — storage changes of the file are shown and left out unless confirmed", async () => {
    let calls = importApi({ storage: true });
    const { unmount } = render(<BringYourBrain />);
    fireEvent.change(screen.getByLabelText("Your brain file (.dbrain)"), {
      target: { files: [brainFile(false)] },
    });
    await screen.findByTestId("brain-preview");
    expect(screen.getByTestId("brain-storage")).toHaveTextContent("settings:vaultStorage");
    const go = screen.getByRole("button", { name: "Bring my brain" });
    // Not blocking: by default the import runs without them.
    expect(go).toBeEnabled();
    fireEvent.click(go);
    expect(await screen.findByText("Your brain is here.")).toBeInTheDocument();
    expect(calls.find((c) => c.body?.action === "start")?.body?.confirmStorage).toBe(false);
    unmount();

    calls = importApi({ storage: true });
    render(<BringYourBrain />);
    fireEvent.change(screen.getByLabelText("Your brain file (.dbrain)"), {
      target: { files: [brainFile(false)] },
    });
    await screen.findByTestId("brain-preview");
    fireEvent.click(screen.getByLabelText("Also apply these storage settings"));
    fireEvent.click(screen.getByRole("button", { name: "Bring my brain" }));
    expect(await screen.findByText("Your brain is here.")).toBeInTheDocument();
    expect(calls.find((c) => c.body?.action === "start")?.body?.confirmStorage).toBe(true);
  });

  it("says when the passphrase is wrong, and can leave the secrets out", async () => {
    const calls = importApi({ wrongPass: true });
    render(<BringYourBrain />);
    fireEvent.change(screen.getByLabelText("Your brain file (.dbrain)"), {
      target: { files: [brainFile(true)] },
    });
    await screen.findByTestId("brain-preview");
    fireEvent.change(screen.getByLabelText("Passphrase chosen at export"), {
      target: { value: "not the right one" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByText(/does not open the secrets/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Leave them out/));
    fireEvent.click(screen.getByRole("button", { name: "Bring my brain" }));
    expect(await screen.findByText("Your brain is here.")).toBeInTheDocument();
    const secrets = calls.find((c) => c.body?.action === "apply" && c.body.path === "secrets.json");
    expect(secrets?.body).toMatchObject({ skip: true });
    expect(secrets?.body?.passphrase).toBeUndefined();
  });

  it("refuses a file that is not a brain file, in plain words", async () => {
    importApi();
    render(<BringYourBrain />);
    fireEvent.change(screen.getByLabelText("Your brain file (.dbrain)"), {
      target: { files: [new File(["not a zip"], "notes.txt")] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/cannot be opened/);
  });
});
