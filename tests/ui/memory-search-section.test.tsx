/**
 * Memory spec v2 (MSR-07): Memory → Search — the active engine and index
 * figures, the opt-in notice for search by meaning (the switch stays
 * disabled until the notice is accepted and the connection is saved),
 * credentials never shown again, "Test a search" with the engine that found
 * each note and "Nothing relevant found" with weak leads, and the last
 * measure.
 */
/// <reference lib="dom" />
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemorySearchSection, formatEta, isStale } from "@/../app/config/tabs/memory-search";
import { MemoryTab } from "@/../app/config/tabs/memory";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const LEXICAL = {
  state: "ready",
  ready: true,
  notes: 120,
  passages: 410,
  syncedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  builtAt: null,
  job: null,
};

function semanticState(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    settings: { enabled: false, provider: "upstash", acceptedAt: null },
    credentials: { upstash: false, workersAi: false },
    index: null,
    configProblem: null,
    lexical: LEXICAL,
    vector: null,
    thresholds: { minCoverage: 0.35, minSimilarity: 0.7 },
    lastEval: null,
    ...over,
  };
}

function stub(routes: (url: string, init?: RequestInit) => Response | undefined) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return routes(url, init) ?? json({ ok: false, message: "unexpected" }, 500);
    })
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Memory → Search (MSR-07)", () => {
  it("off: Keywords engine, index figures, the notice gates the switch", async () => {
    let state = semanticState();
    const calls = stub((url, init) => {
      if (url.startsWith("/api/admin/vault/semantic")) {
        if (init?.method === "POST") {
          const b = JSON.parse(String(init.body)) as { action: string };
          if (b.action === "credentials") {
            state = semanticState({ credentials: { upstash: true, workersAi: false } });
          }
          return json({ ok: true });
        }
        return json(state);
      }
      return undefined;
    });
    render(<MemorySearchSection />);
    expect(await screen.findByText("Keywords")).toBeInTheDocument();
    expect(screen.getByText("120")).toBeInTheDocument();
    expect(screen.getByText("410")).toBeInTheDocument();
    const notice = screen.getByTestId("semantic-notice");
    expect(within(notice).getByText(/OpenAI does not train/)).toBeInTheDocument();
    const turnOn = screen.getByRole("button", { name: "Turn on search by meaning" });
    expect(turnOn).toBeDisabled();

    // Save the connection: the token field is a password field, emptied after saving.
    fireEvent.change(screen.getByLabelText(/Upstash Vector REST URL/), {
      target: { value: "https://x.upstash.io" },
    });
    const token = screen.getByLabelText(/Upstash Vector REST token/);
    expect(token).toHaveAttribute("type", "password");
    fireEvent.change(token, { target: { value: "secret-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByLabelText(/REST token \(saved\)/)).toHaveValue(""));
    const save = calls.find((c) => c.method === "POST")!;
    expect(save.body).toEqual({
      action: "credentials",
      vars: {
        UPSTASH_VECTOR_REST_URL: "https://x.upstash.io",
        UPSTASH_VECTOR_REST_TOKEN: "secret-token",
      },
    });
    // Still off until the notice is accepted.
    expect(screen.getByRole("button", { name: "Turn on search by meaning" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/I understand/));
    expect(screen.getByRole("button", { name: "Turn on search by meaning" })).toBeEnabled();
  });

  it("Cloudflare: the notice names Cloudflare and its retention, and asks for its keys", async () => {
    stub((url) =>
      url.startsWith("/api/admin/vault/semantic") ? json(semanticState()) : undefined
    );
    render(<MemorySearchSection />);
    fireEvent.click(await screen.findByLabelText("Cloudflare Workers AI (bge-m3)"));
    expect(
      within(screen.getByTestId("semantic-notice")).getByText(/keeps neither the text/)
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Cloudflare account ID/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Cloudflare API token/)).toHaveAttribute("type", "password");
  });

  it("on: Keywords + meaning, progress with ETA, test a search with engines and weak leads", async () => {
    const on = semanticState({
      settings: { enabled: true, provider: "upstash", acceptedAt: new Date().toISOString() },
      credentials: { upstash: true, workersAi: false },
      vector: {
        ...LEXICAL,
        state: "building",
        notes: 60,
        passages: 200,
        syncedAt: null,
        provider: "upstash",
        model: "openai/text-embedding-3-small (hosted by Upstash)",
        etaMs: 2 * 86_400_000,
        quota: { used: 9000, budget: 9000, day: "2026-11-30" },
        lastError: null,
        job: {
          phase: "read",
          done: 60,
          total: 120,
          finished: false,
          pausedUntil: Date.now() + 3600_000,
        },
      },
      lastEval: {
        at: new Date().toISOString(),
        questions: 30,
        suggestedMinSimilarity: 0.73,
        engines: [
          {
            engine: "keywords",
            overall: { n: 25, r1: 0.6, r5: 0.8, r10: 0.84, mrr: 0.68 },
            negatives: 5,
            falsePositives: 1,
            latency: { p50: 80, p95: 140 },
          },
        ],
      },
    });
    let q = 0;
    stub((url) => {
      if (url.startsWith("/api/admin/vault/semantic")) return json(on);
      if (url.startsWith("/api/admin/vault/search-test")) {
        q++;
        return q === 1
          ? json({
              ok: true,
              relevant: true,
              mode: "relevant",
              engine: "keywords+meaning",
              vector: "on",
              vectorError: null,
              ms: 120,
              results: [
                {
                  path: "Health/knee.md",
                  title: "Knee",
                  heading: "Exercises",
                  passage: "Three sets",
                  foundBy: ["meaning"],
                },
              ],
              weakLeads: [],
            })
          : json({
              ok: true,
              relevant: false,
              mode: "nothing",
              engine: "keywords+meaning",
              vector: "on",
              vectorError: null,
              ms: 90,
              results: [],
              weakLeads: [
                {
                  path: "Inbox/todo.md",
                  title: "todo",
                  heading: null,
                  passage: null,
                  foundBy: ["keywords"],
                },
              ],
            });
      }
      return undefined;
    });
    render(<MemorySearchSection />);
    expect(await screen.findByText("Keywords + meaning")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Meaning indexing" })).toHaveAttribute(
      "aria-valuenow",
      "50"
    );
    expect(screen.getByText(/Paused for today/)).toHaveTextContent("about 2 days");
    expect(screen.getByTestId("search-last-eval")).toHaveTextContent("80 %");

    fireEvent.change(screen.getByLabelText("A question to test"), { target: { value: "genou" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    const results = await screen.findByTestId("search-test-results");
    expect(within(results).getByText("Health/knee.md")).toBeInTheDocument();
    expect(within(results).getByText("by meaning")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("A question to test"), { target: { value: "wifi" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText(/Nothing relevant found/)).toBeInTheDocument();
    expect(screen.getByText("weak lead")).toBeInTheDocument();
  });

  it("keywords only, below the threshold: the results with a low-confidence warning", async () => {
    stub((url) => {
      if (url.startsWith("/api/admin/vault/semantic")) return json(semanticState());
      if (url.startsWith("/api/admin/vault/search-test")) {
        return json({
          ok: true,
          relevant: false,
          mode: "low",
          engine: "keywords",
          vector: "off",
          vectorError: null,
          ms: 12,
          results: [
            { path: "Notes/a.md", title: "a", heading: null, passage: null, foundBy: ["keywords"] },
          ],
          weakLeads: [
            { path: "Notes/a.md", title: "a", heading: null, passage: null, foundBy: ["keywords"] },
          ],
        });
      }
      return undefined;
    });
    render(<MemorySearchSection />);
    fireEvent.change(await screen.findByLabelText("A question to test"), {
      target: { value: "réunion" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText(/no note matches most words/)).toBeInTheDocument();
    expect(screen.queryByText(/Nothing relevant found/)).not.toBeInTheDocument();
    expect(screen.getByText("Notes/a.md")).toBeInTheDocument();
    expect(screen.getByText("low confidence")).toBeInTheDocument();
  });

  it("the Memory page has Notes and Search sections", async () => {
    stub((url) => {
      if (url.startsWith("/api/admin/vault/semantic")) return json(semanticState());
      if (url.includes("view=folders")) return json({ totalNotes: 0, folders: [] });
      if (url.includes("view=subjects")) return json({ subjects: [] });
      return undefined;
    });
    render(<MemoryTab />);
    expect(await screen.findByTestId("memory-empty")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Search" }));
    expect(await screen.findByTestId("memory-search")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Search" })).toHaveAttribute("aria-selected", "true");
  });

  it("formats the time left", () => {
    expect(formatEta(null)).toBeNull();
    expect(formatEta(30_000)).toBe("about a minute");
    expect(formatEta(10 * 60_000)).toBe("about 10 minutes");
    expect(formatEta(3 * 86_400_000)).toBe("about 3 days");
  });

  it("UX 2026-11: an index not built yet is built when the screen opens, with its progress", async () => {
    const EMPTY = {
      ...LEXICAL,
      state: "empty",
      ready: false,
      notes: 0,
      passages: 0,
      syncedAt: null,
    };
    let step = 0;
    const calls = stub((url) => {
      if (url.startsWith("/api/admin/vault/semantic")) {
        return json(semanticState({ lexical: EMPTY }));
      }
      if (url === "/api/admin/vault/reindex") {
        step++;
        const finished = step === 3;
        const job = finished
          ? null
          : { phase: "read", done: step * 40, total: 120, finished: false, failed: 0 };
        return json({
          ok: true,
          progress: finished
            ? { phase: "done", done: 120, total: 120, finished: true, failed: 0 }
            : job,
          status: finished ? { ...LEXICAL, notes: 120 } : { ...EMPTY, state: "building", job },
        });
      }
      return undefined;
    });
    render(<MemorySearchSection />);
    expect(
      await screen.findByText("The keywords index is ready: 120 notes indexed.")
    ).toBeInTheDocument();
    const posts = calls.filter((c) => c.url === "/api/admin/vault/reindex");
    expect(posts).toHaveLength(3);
    expect(posts[0]!.body).toEqual({ restart: false });
    const box = screen.getByTestId("keywords-index");
    expect(within(box).getByText("Ready")).toHaveAttribute("data-tone", "ok");
    expect(within(box).getByText("120")).toBeInTheDocument();
  });

  it("UX 2026-11: 'Build the index now' is the primary action while it is not built", async () => {
    const EMPTY = {
      ...LEXICAL,
      state: "empty",
      ready: false,
      notes: 0,
      passages: 0,
      syncedAt: null,
    };
    let fail = true;
    stub((url) => {
      if (url.startsWith("/api/admin/vault/semantic"))
        return json(semanticState({ lexical: EMPTY }));
      if (url === "/api/admin/vault/reindex") {
        if (fail) return json({ ok: false, message: "GitHub Trees error: 401" }, 502);
        return json({
          ok: true,
          progress: { phase: "done", done: 3, total: 3, finished: true, failed: 0 },
          status: { ...LEXICAL, notes: 3 },
        });
      }
      return undefined;
    });
    render(<MemorySearchSection />);
    expect(
      await screen.findByText(/could not be built: GitHub Trees error: 401/)
    ).toBeInTheDocument();
    const box = screen.getByTestId("keywords-index");
    expect(within(box).getByText("Not built yet")).toHaveAttribute("data-tone", "warn");
    fail = false;
    fireEvent.click(within(box).getByRole("button", { name: "Build the index now" }));
    expect(await screen.findByText(/ready: 3 notes indexed/)).toBeInTheDocument();
  });

  it("UX 2026-11: a stale index is checked for changed notes on open, quietly", async () => {
    const old = { ...LEXICAL, syncedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() };
    const calls = stub((url) => {
      if (url.startsWith("/api/admin/vault/semantic")) return json(semanticState({ lexical: old }));
      if (url === "/api/admin/vault/reindex") {
        return json({
          ok: true,
          sync: { changed: 2, removed: 0, complete: true },
          status: { ...LEXICAL, syncedAt: new Date().toISOString() },
        });
      }
      return undefined;
    });
    render(<MemorySearchSection />);
    await waitFor(() =>
      expect(calls.find((c) => c.url === "/api/admin/vault/reindex")?.body).toEqual({
        mode: "sync",
      })
    );
    expect(isStale(null)).toBe(true);
    expect(isStale(new Date().toISOString())).toBe(false);
  });

  it("UX 2026-11: How search works, and accessible (i) explanations", async () => {
    stub((url) =>
      url.startsWith("/api/admin/vault/semantic") ? json(semanticState()) : undefined
    );
    render(<MemorySearchSection />);
    const how = await screen.findByTestId("how-search-works");
    expect(within(how).getByText("How search works")).toBeInTheDocument();
    expect(how).toHaveTextContent("two days a week");
    expect(how).toHaveTextContent(/Keywords:.*not found/);
    expect(how).toHaveTextContent(/Meaning:.*found/);
    const tip = screen.getAllByRole("button", { name: "What is “Passages”?" })[0]!;
    expect(tip).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(tip);
    expect(tip).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(tip.getAttribute("aria-describedby")!)!;
    expect(panel).toBeVisible();
    expect(panel).toHaveTextContent(/cut into short pieces/);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(tip).toHaveAttribute("aria-expanded", "false");
    expect(tip).not.toHaveAttribute("aria-describedby");
    for (const term of ["Index", "Last update (sync)", "Provider"]) {
      expect(screen.getByRole("button", { name: `What is “${term}”?` })).toBeInTheDocument();
    }
  });

  it("built in: one switch with a short notice, no keys; on → first indexing", async () => {
    const builtin = {
      available: true,
      probe: null,
      health: null,
      healthError: null,
      capacity: 10_000,
    };
    let state = semanticState({
      settings: { enabled: false, provider: "redis", acceptedAt: null },
      defaultProvider: "redis",
      builtin,
    });
    const calls = stub((url, init) => {
      if (url.startsWith("/api/admin/vault/semantic")) {
        if (init?.method === "POST") {
          state = semanticState({
            settings: { enabled: true, provider: "redis", acceptedAt: new Date().toISOString() },
            builtin: {
              ...builtin,
              probe: { ok: true, reason: null, message: null, at: new Date().toISOString() },
              health: { exists: true, documents: 12, pending: 0, hybrid: true },
            },
            vector: {
              ...LEXICAL,
              notes: 120,
              provider: "redis",
              model: "OpenAI",
              etaMs: 0,
              quota: { used: 12, budget: 9000, day: "2026-11-30" },
              lastError: null,
              full: false,
              capacity: 10_000,
            },
          });
          return json({ ok: true });
        }
        return json(state);
      }
      if (url.startsWith("/api/admin/vault/vector-reindex")) {
        return json({ ok: true, progress: { finished: true, done: 120, total: 120 } });
      }
      return undefined;
    });
    render(<MemorySearchSection />);
    const sw = await screen.findByRole("switch", { name: "Understand meaning, not just words" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw).toHaveAccessibleDescription(/sent to Upstash and OpenAI/);
    // No connection form in sight: the advanced options stay folded.
    expect(screen.getByTestId("advanced-meaning")).not.toHaveAttribute("open");
    fireEvent.click(sw);
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: /Understand meaning/ })).toHaveAttribute(
        "aria-checked",
        "true"
      )
    );
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      action: "enable",
      provider: "redis",
      accept: true,
    });
    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/admin/vault/vector-reindex")).toBe(true)
    );
    // v0.1.34: one passage count, the same on the switch line and in the meaning index card.
    expect(await screen.findByTestId("builtin-health")).toHaveTextContent(
      "410 of 10,000 passages stored"
    );
    const card = screen.getByTestId("meaning-index");
    expect(card).toHaveTextContent("410 of 10,000");
    // The daily updates budget is an Upstash Vector figure: not shown for the built-in index.
    expect(within(card).queryByText("Updates today")).not.toBeInTheDocument();
  });

  it("v0.1.34: indexing goes on on the server; the page follows it and says it can be closed", async () => {
    let polls = 0;
    const building = {
      ...LEXICAL,
      state: "building",
      notes: 40,
      passages: 120,
      syncedAt: null,
      provider: "redis",
      model: "OpenAI",
      etaMs: 5 * 60_000,
      quota: { used: 120, budget: 9000, day: "2026-11-30" },
      lastError: null,
      full: false,
      capacity: 10_000,
      job: { phase: "read", done: 40, total: 120, finished: false },
    };
    const calls = stub((url) => {
      if (url.startsWith("/api/admin/vault/semantic")) {
        polls++;
        return json(
          semanticState({
            settings: { enabled: true, provider: "redis", acceptedAt: new Date().toISOString() },
            builtin: {
              available: true,
              probe: null,
              health: { exists: true, documents: 100, pending: 20, hybrid: true },
              healthError: null,
              capacity: 10_000,
            },
            vector: polls > 2 ? { ...building, state: "ready", notes: 120, job: null } : building,
          })
        );
      }
      if (url.startsWith("/api/admin/vault/vector-reindex")) {
        return json({ ok: true, progress: { finished: false, done: 40, total: 120 } });
      }
      if (url.startsWith("/api/admin/vault/search-eval")) return json({ ok: true, job: null });
      return undefined;
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<MemorySearchSection />);
      const card = await screen.findByTestId("meaning-index");
      expect(card).toHaveTextContent(/you can close this page/);
      expect(screen.getByTestId("builtin-health")).toHaveTextContent(
        "120 of 10,000 passages stored · Upstash is still computing the meaning of 20 of them"
      );
      // One step is asked for, then the page only reads the status.
      await waitFor(() =>
        expect(calls.filter((c) => c.url === "/api/admin/vault/vector-reindex")).toHaveLength(1)
      );
      await vi.advanceTimersByTimeAsync(12_000);
      await waitFor(() => expect(within(card).getByText("Ready")).toBeInTheDocument());
      expect(calls.filter((c) => c.url === "/api/admin/vault/vector-reindex")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("v0.1.34: Measure shows its progress, resumes a run in progress, then per-question numbers", async () => {
    let gets = 0;
    const view = (done: number) => ({
      id: "j1",
      status: "running",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      done,
      total: 60,
      questions: 30,
      engine: done < 30 ? "keywords" : "keywords + meaning",
      question: (done % 30) + 1,
      engines: ["keywords", "keywords + meaning"],
      etaMs: 90_000,
      error: null,
    });
    const lastEval = {
      at: new Date().toISOString(),
      questions: 2,
      suggestedMinSimilarity: 0.715,
      minSimilarity: 0.7,
      engines: [
        {
          engine: "keywords",
          overall: { n: 1, r1: 1, r5: 1, r10: 1, mrr: 1 },
          negatives: 1,
          falsePositives: 1,
          latency: { p50: 10, p95: 20 },
        },
        {
          engine: "keywords + meaning",
          overall: { n: 1, r1: 1, r5: 1, r10: 1, mrr: 1 },
          negatives: 1,
          falsePositives: 0,
          latency: { p50: 100, p95: 200 },
        },
      ],
      perQuestion: [
        {
          expected: true,
          category: "same en",
          results: [
            { rank: 1, similarity: null, coverage: 0.9, mode: "relevant" },
            { rank: 1, similarity: 0.812, coverage: 0.9, mode: "relevant" },
          ],
        },
        {
          expected: false,
          category: "negative",
          results: [
            { rank: null, similarity: null, coverage: 0.4, mode: "relevant" },
            { rank: null, similarity: 0.655, coverage: 0.4, mode: "nothing" },
          ],
        },
      ],
    };
    stub((url) => {
      if (url.startsWith("/api/admin/vault/semantic")) {
        return json(semanticState({ lastEval: gets > 2 ? lastEval : null }));
      }
      if (url.startsWith("/api/admin/vault/search-eval")) {
        gets++;
        return json({ ok: true, job: gets === 1 ? view(41) : gets === 2 ? view(50) : null });
      }
      return undefined;
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<MemorySearchSection />);
      const progress = await screen.findByTestId("search-eval-progress");
      expect(progress).toHaveTextContent(
        "Question 12 of 30 · keywords + meaning (2 of 2) · about 2 minutes left"
      );
      expect(progress).toHaveTextContent(/you can leave this page/);
      expect(screen.getByRole("progressbar", { name: "Measure" })).toHaveAttribute(
        "aria-valuenow",
        "68"
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(() => expect(screen.queryByTestId("search-eval-progress")).toBeNull());
      const table = await screen.findByTestId("search-eval-questions");
      expect(table).toHaveTextContent("Per question (2)");
      expect(table).toHaveTextContent("0.812");
      expect(table).toHaveTextContent("nothing relevant");
      expect(table).not.toHaveTextContent(/\?/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("built in, not available on this database: the reason, Check again, advanced open", async () => {
    stub((url) =>
      url.startsWith("/api/admin/vault/semantic")
        ? json(
            semanticState({
              settings: { enabled: false, provider: "redis", acceptedAt: null },
              builtin: {
                available: true,
                probe: {
                  ok: false,
                  reason: "no-hybrid",
                  message: "Your Upstash Redis database has Redis Search, but not its fields.",
                  at: new Date().toISOString(),
                },
                health: null,
                healthError: null,
                capacity: 10_000,
              },
            })
          )
        : undefined
    );
    render(<MemorySearchSection />);
    const box = await screen.findByTestId("builtin-unavailable");
    expect(box).toHaveTextContent("has Redis Search, but not its fields");
    expect(within(box).getByRole("button", { name: "Check again" })).toBeEnabled();
    expect(screen.getByTestId("advanced-meaning")).toHaveAttribute("open");
    expect(screen.getByLabelText("Upstash Vector")).toBeInTheDocument();
  });

  it("built in, full: the meaning index says so in plain words", async () => {
    stub((url) =>
      url.startsWith("/api/admin/vault/semantic")
        ? json(
            semanticState({
              settings: { enabled: true, provider: "redis", acceptedAt: new Date().toISOString() },
              vector: {
                ...LEXICAL,
                state: "building",
                notes: 3000,
                passages: 10_000,
                provider: "redis",
                model: "OpenAI",
                etaMs: null,
                quota: { used: 0, budget: 9000, day: "2026-11-30" },
                lastError: "The meaning index is full: the Upstash plan holds no more passages.",
                full: true,
                capacity: 10_000,
                job: { phase: "read", done: 3000, total: 3500, finished: false },
              },
            })
          )
        : undefined
    );
    render(<MemorySearchSection />);
    const card = await screen.findByTestId("meaning-index");
    expect(within(card).getByText("Full")).toBeInTheDocument();
    expect(card).toHaveTextContent("10000 of 10,000");
    expect(card).toHaveTextContent(/index is full/);
  });
});
