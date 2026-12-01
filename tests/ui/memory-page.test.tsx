/**
 * 2026-11 audit (C1.3): the Memory page — folders with counts, notes,
 * search, reading a note as text (never as HTML), provenance, delete with
 * confirmation, and the empty state.
 */
/// <reference lib="dom" />
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemoryTab } from "@/../app/config/tabs/memory";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const HOSTILE = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';

function stubMemory(totalNotes = 3) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (method === "DELETE") return Promise.resolve(json({ ok: true, path: "Inbox/idea.md" }));
      if (url.includes("view=folders")) {
        return Promise.resolve(
          json({
            backend: "kv",
            totalNotes,
            folders:
              totalNotes === 0
                ? []
                : [
                    { path: "Inbox", count: 2 },
                    { path: "Projects", count: 1 },
                  ],
          })
        );
      }
      if (url.includes("folder=Inbox")) {
        return Promise.resolve(
          json({
            total: 2,
            notes: [
              { path: "Inbox/idea.md", name: "idea.md", size: 40, updatedAt: null },
              { path: "Inbox/link.md", name: "link.md", size: 20, updatedAt: null },
            ],
          })
        );
      }
      if (url.includes("q=")) {
        return Promise.resolve(
          json({
            totalCount: 1,
            truncated: false,
            results: [
              {
                path: "Projects/plan.md",
                name: "plan.md",
                snippet: "the kebab plan",
                provenance: "user",
              },
            ],
          })
        );
      }
      if (url.includes("path=")) {
        return Promise.resolve(
          json({
            path: "Inbox/idea.md",
            name: "idea.md",
            size: 120,
            content: `# Idea\n${HOSTILE}`,
            provenance: "external",
            updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
            change: { message: "Saved from a web page", author: "Doggybrain" },
          })
        );
      }
      return Promise.resolve(json({}));
    })
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as unknown as { __pwned?: number }).__pwned;
});

describe("<MemoryTab />", () => {
  it("shows the empty state when the storage has no note: no notes, no facts, where to look", async () => {
    stubMemory(0);
    render(<MemoryTab />);
    const empty = await screen.findByTestId("memory-empty");
    expect(empty).toHaveTextContent("No notes in your storage yet.");
    expect(empty).toHaveTextContent("Doggybrain reads this instance's database");
    expect(screen.getByTestId("memory-facts-empty")).toHaveTextContent(
      "No facts remembered yet either: say “remember that…” in any connected AI client."
    );
    // The storage screen stays loading here: only the switch is checked.
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("/api/config/memory") ? base(input, init) : new Promise(() => {})
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Memory → Storage" }));
    expect(screen.getByRole("tab", { name: "Storage" })).toHaveAttribute("aria-selected", "true");
    window.history.replaceState(null, "", "/");
  });

  it("UX 2026-12 — notes but no fact: the notes are listed, the facts say they are empty", async () => {
    const base = (stubMemory(), globalThis.fetch);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/config/memory?view=subjects") {
          return Promise.resolve(json({ subjects: [], totalFacts: 0, truncated: false }));
        }
        if (url.includes("view=folders")) {
          return Promise.resolve(
            json({ backend: "github", totalNotes: 472, folders: [{ path: "Inbox", count: 2 }] })
          );
        }
        return base(input, init);
      })
    );
    render(<MemoryTab />);
    expect(await screen.findByText("idea.md")).toBeInTheDocument();
    expect(screen.queryByTestId("memory-empty")).toBeNull();
    expect(screen.getByText("472 notes")).toBeInTheDocument();
    expect(screen.getByTitle("Stored in your GitHub repository")).toHaveTextContent("GitHub");
    expect(await screen.findByTestId("memory-facts-empty")).toHaveTextContent(
      "No facts remembered yet."
    );
  });

  it("lists folders with counts and opens the first one", async () => {
    stubMemory();
    render(<MemoryTab />);
    expect(await screen.findByText("3 notes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Projects\s*1/ })).toBeInTheDocument();
    expect(await screen.findByText("idea.md")).toBeInTheDocument();
    expect(screen.getByText("link.md")).toBeInTheDocument();
  });

  it("reads a note as plain text with its provenance and last change", async () => {
    stubMemory();
    render(<MemoryTab />);
    fireEvent.click(await screen.findByText("idea.md"));
    const pre = await screen.findByTestId("note-content");
    // The hostile markup is shown as text, never parsed into elements.
    expect(pre.textContent).toContain(HOSTILE);
    expect(pre.querySelector("img, script")).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(screen.getByText("From the web")).toBeInTheDocument();
    expect(screen.getByText(/Last changed 5m ago · Saved from a web page/)).toBeInTheDocument();
  });

  it("searches through the API", async () => {
    const calls = stubMemory();
    render(<MemoryTab />);
    await screen.findByText("idea.md");
    fireEvent.change(screen.getByLabelText("Search your notes"), { target: { value: "kebab" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("the kebab plan")).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith("/api/config/memory?q=kebab"))).toBe(true);
  });

  it("deletes a note only after confirmation", async () => {
    const calls = stubMemory();
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    render(<MemoryTab />);
    fireEvent.click(await screen.findByText("idea.md"));
    await screen.findByTestId("note-content");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(calls.find((c) => c.method === "DELETE")!.url).toBe(
      "/api/config/memory?path=Inbox%2Fidea.md"
    );
    expect(await screen.findByText("Deleted Inbox/idea.md.")).toBeInTheDocument();
  });

  it("MEM-07 / U19 — shows the subjects of Memory/ with their number of facts; a subject shows its facts, then opens its note", async () => {
    const calls = stubMemory();
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === "/api/config/memory?view=subjects") {
          calls.push({ url: String(input), method: "GET" });
          return Promise.resolve(
            json({
              subjects: [
                {
                  subject: "Maria Dupont",
                  path: "Memory/maria-dupont.md",
                  facts: 4,
                  items: [
                    {
                      id: "abcd1234",
                      category: "role",
                      text: "CTO <b>now</b>",
                      tags: ["work"],
                      source: "Telegram",
                      date: "2026-11-29",
                    },
                  ],
                },
                { subject: "Project Atlas", path: "Memory/project-atlas.md", facts: 2 },
              ],
              totalFacts: 6,
              truncated: false,
            })
          );
        }
        return base(input, init);
      })
    );
    render(<MemoryTab />);
    const panel = await screen.findByRole("region", { name: "Facts by subject" });
    expect(panel).toHaveTextContent("Facts · 2 subjects · 6 facts");
    const maria = screen.getByRole("button", { name: /Maria Dupont/ });
    expect(maria).toHaveTextContent("4");
    expect(screen.getByLabelText("2 facts")).toBeInTheDocument();
    fireEvent.click(maria);
    // U19: the facts in place, with source and date, as plain text.
    const facts = screen.getByTestId("subject-facts");
    expect(facts).toHaveTextContent("CTO <b>now</b>");
    expect(facts.querySelector("b")).toBeNull();
    expect(facts).toHaveTextContent("Source: Telegram · 2026-11-29");
    expect(facts).toHaveTextContent("3 more in the note.");
    expect(maria).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Open the note" }));
    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/config/memory?path=Memory%2Fmaria-dupont.md")).toBe(
        true
      )
    );
  });

  it("MEM-07 — without facts (or an older server), no subjects panel", async () => {
    stubMemory();
    render(<MemoryTab />);
    await screen.findByText("idea.md");
    expect(screen.queryByRole("region", { name: "Facts by subject" })).toBeNull();
  });

  it("U19 — notes under Agents/ carry an assistant tag", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("view=folders")) {
          return Promise.resolve(
            json({
              totalNotes: 2,
              folders: [
                { path: "Agents/cos", count: 1 },
                { path: "Inbox", count: 1 },
              ],
            })
          );
        }
        if (url.includes("folder=Agents")) {
          return Promise.resolve(
            json({
              total: 1,
              notes: [{ path: "Agents/cos/daily.md", name: "daily.md", updatedAt: null }],
            })
          );
        }
        return Promise.resolve(json({}));
      })
    );
    render(<MemoryTab />);
    const note = await screen.findByRole("button", { name: /daily\.md/ });
    expect(note).toHaveTextContent("assistant");
    expect(screen.getByRole("button", { name: /^Inbox/ })).not.toHaveTextContent("assistant");
  });
});
