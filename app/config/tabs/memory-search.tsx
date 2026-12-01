"use client";

/**
 * Memory spec v2 (MSR-03, MSR-04, MSR-07, MSR-08): Memory → Search.
 *
 * - Which search is active (Keywords, or Keywords + meaning), its provider,
 *   what is indexed (notes, passages, last sync), indexing progress with an
 *   estimated time left, and the Reindex buttons.
 * - Search by meaning is opt-in (owner decision 2). By default it is built
 *   in: one switch, "Understand meaning, not just words", next to a short
 *   notice (the text goes to Upstash and OpenAI) — turning it on creates
 *   the search index in the instance's own Upstash Redis, checks that the
 *   database can search by meaning (a plain-English reason when it cannot)
 *   and starts the first indexing. No console, key or redeploy.
 * - Advanced (Upstash Vector, Cloudflare Workers AI): the credentials form
 *   (secrets are never shown again), the index check, and the full notice
 *   that says which service receives the text, when, and what it keeps —
 *   the button only turns on once it is accepted. Open by default when the
 *   built-in option is not available here.
 * - "Test a search": the first results and which engine found each one, or
 *   "Nothing relevant found" with the weak leads (keywords + meaning), or
 *   the results flagged low confidence (keywords only).
 * - "Measure on your own questions": metrics only (MSR-08). v0.1.34: a
 *   resumable job on the server — progress ("Question 12 of 30", per
 *   engine, time left), it goes on when the page is closed, and the numbers
 *   of each question (rank found, similarity, coverage) in a folded table.
 * - v0.1.34: the meaning index builds on the server (the page only follows
 *   its progress); the built-in provider shows no daily-updates figure
 *   (an Upstash Vector limit) and one passage count everywhere.
 *
 * UX 2026-11: a "How search works" explainer first, then the status (what
 * is on, notes indexed, last update, health), then the actions. Opening the
 * screen builds the keywords index when it is not built yet (or continues
 * the build) and checks for changed notes when the last check is over an
 * hour old; "Build the index now" is the primary action until it is ready.
 * Technical words carry an (i) that explains them.
 *
 * APIs: /api/admin/vault/semantic, /api/admin/vault/reindex,
 * /api/admin/vault/vector-reindex, /api/admin/vault/search-test,
 * /api/admin/vault/search-eval.
 */

import { Cesar } from "../../components/cesar";
import { InfoTip } from "../../components/info-tip";
import { StatusBadge, type BadgeTone } from "../../components/list-rows";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatRelativeTime } from "@/core/relative-time";

type Provider = "redis" | "upstash" | "workers-ai";
type AdvancedProvider = Exclude<Provider, "redis">;

interface Progress {
  phase: string;
  done: number;
  total: number;
  finished: boolean;
  pausedUntil?: number;
}

interface LexicalStatus {
  state: "empty" | "building" | "ready";
  ready: boolean;
  notes: number;
  passages: number;
  syncedAt: string | null;
  builtAt: string | null;
  job: Progress | null;
}

interface VectorStatus extends LexicalStatus {
  provider: string;
  model: string;
  etaMs: number | null;
  quota: { used: number; budget: number; day: string };
  lastError: string | null;
  full?: boolean;
  capacity?: number | null;
}

interface BuiltinState {
  /** This instance's KV is Upstash Redis. */
  available: boolean;
  probe: { ok: boolean; reason: string | null; message: string | null; at: string } | null;
  health: { exists: boolean; documents: number; pending: number; hybrid: boolean | null } | null;
  healthError: string | null;
  capacity: number;
}

interface EvalMetrics {
  n: number;
  r1: number;
  r5: number;
  r10: number;
  mrr: number;
}

interface EvalEngine {
  engine: string;
  overall: EvalMetrics;
  negatives: number;
  falsePositives: number;
  lowConfidence?: number;
  latency: { p50: number; p95: number };
}

interface QuestionRow {
  expected: boolean;
  category: string;
  results: Array<{
    rank: number | null;
    similarity: number | null;
    coverage: number | null;
    mode: "relevant" | "nothing" | "low" | null;
  }>;
}

interface StoredEval {
  at: string;
  questions: number;
  engines: EvalEngine[];
  suggestedMinSimilarity: number | null;
  minSimilarity?: number;
  /** Per question, in the order pasted: numbers only. */
  perQuestion?: QuestionRow[];
}

/** A Measure run in progress (`/api/admin/vault/search-eval`). */
export interface EvalJobView {
  id: string;
  status: "running" | "failed" | "done";
  startedAt: string;
  updatedAt: string;
  done: number;
  total: number;
  questions: number;
  engine: string | null;
  question: number;
  engines: string[];
  etaMs: number | null;
  error: string | null;
}

interface SemanticState {
  ok: boolean;
  settings: { enabled: boolean; provider: Provider; acceptedAt: string | null };
  credentials: { upstash: boolean; workersAi: boolean };
  builtin?: BuiltinState;
  index: {
    provider?: Provider;
    ok: boolean;
    problem: string | null;
    model: string | null;
    dimension: number | null;
  } | null;
  configProblem: string | null;
  lexical: LexicalStatus;
  vector: VectorStatus | null;
  thresholds: { minCoverage: number; minSimilarity: number };
  lastEval: StoredEval | null;
}

interface TestRow {
  path: string;
  title: string;
  heading: string | null;
  passage: string | null;
  foundBy: Array<"keywords" | "meaning">;
}

interface TestResult {
  relevant: boolean;
  mode: "relevant" | "nothing" | "low";
  engine: string;
  vector: "on" | "off" | "failed";
  vectorError: string | null;
  ms: number;
  results: TestRow[];
  weakLeads: TestRow[];
}

const PROVIDERS: Record<
  Provider,
  { name: string; short: string; who: string; when: string; keeps: string }
> = {
  redis: {
    name: "Built in",
    short: "Built in (Upstash Redis Search · OpenAI text-embedding-3)",
    who: "Upstash, which stores the search data in this instance's own Upstash Redis database, and OpenAI, which Upstash asks to compute the meaning.",
    when: "Each passage of your notes when it is indexed (once, and again when the note changes), and the words of every search you or your AI clients make.",
    keeps:
      "OpenAI does not train on this text and keeps it up to 30 days for abuse monitoring. Your Upstash Redis database keeps the passages and their paths until you turn this off with “delete the stored data”.",
  },
  upstash: {
    name: "Upstash Vector",
    short: "Upstash · OpenAI text-embedding-3-small",
    who: "Upstash, which stores the search data in your own Upstash Vector database, and OpenAI, which Upstash asks to compute the meaning (model text-embedding-3-small).",
    when: "Each passage of your notes when it is indexed (once, and again when the note changes), and the words of every search you or your AI clients make.",
    keeps:
      "OpenAI does not train on this text and keeps it up to 30 days for abuse monitoring. Upstash keeps the passages, their paths and section titles in your database until you delete them (Turn off → delete stored data).",
  },
  "workers-ai": {
    name: "Cloudflare Workers AI (bge-m3)",
    short: "Cloudflare Workers AI · bge-m3",
    who: "Cloudflare Workers AI, which computes the meaning (model bge-m3), and Upstash, which stores the result in your own Upstash Vector database.",
    when: "Each passage of your notes when it is indexed (once, and again when the note changes), and the words of every search you or your AI clients make.",
    keeps:
      "Cloudflare states that it keeps neither the text nor the results and does not train on them. Upstash keeps only numbers, note paths and section titles, until you delete them.",
  },
};

/** The short notice next to the built-in switch. */
export const BUILTIN_NOTICE =
  "Your notes' text is sent to Upstash and OpenAI to compute their meaning. Nothing else is sent, and there is nothing to set up.";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    ...init,
    ...(init?.body ? { headers: { "Content-Type": "application/json" } } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (!res.ok) throw new Error(data.message || data.error || `Request failed (${res.status})`);
  return data;
}

function when(iso: string | null): string {
  return iso ? formatRelativeTime(iso) : "never";
}

/** "about 3 minutes", "about 2 days". */
export function formatEta(ms: number | null): string | null {
  if (ms === null || ms <= 0) return null;
  const min = Math.ceil(ms / 60_000);
  if (min < 2) return "about a minute";
  if (min < 90) return `about ${min} minutes`;
  const h = Math.round(min / 60);
  if (h < 36) return `about ${h} hours`;
  return `about ${Math.round(h / 24)} days`;
}

const pct = (x: number) => `${Math.round(x * 100)} %`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The keywords index was last compared with the notes over an hour ago (or never). */
export function isStale(iso: string | null, now = Date.now()): boolean {
  if (!iso) return true;
  const t = Date.parse(iso);
  return !Number.isFinite(t) || now - t > 60 * 60_000;
}

function Badge({ children, tone }: { children: React.ReactNode; tone: "accent" | "muted" }) {
  return (
    <span
      className={`inline-block rounded-full border px-1.5 py-px text-[11px] font-medium ${
        tone === "accent"
          ? "border-accent/30 bg-accent/5 text-accent-ink"
          : "border-border bg-bg-muted text-text-dim"
      }`}
    >
      {children}
    </span>
  );
}

function Stat({ label, value, tip }: { label: string; value: string; tip?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11.5px] text-text-muted">
        {label}
        {tip}
      </dt>
      <dd className="text-sm font-medium text-text break-words">{value}</dd>
    </div>
  );
}

const BTN =
  "text-sm font-medium px-3 py-1.5 rounded-md border border-border hover:bg-bg-muted disabled:opacity-60";
const BTN_PRIMARY =
  "text-sm font-medium px-3 py-1.5 rounded-md bg-accent text-white hover:bg-accent/90 disabled:opacity-60";

/** The (i) explanations of the technical words of this screen. */
export const TERMS = {
  index:
    "A ready-made list of the words (or meanings) in your notes, so a search answers in a blink instead of reading every note each time.",
  passages:
    "Your notes cut into short pieces (a section or a few paragraphs). Search finds the passage that answers, not only the note.",
  sync: "The last time the index was compared with your notes. Notes changed outside Doggybrain (in Obsidian, on GitHub) are picked up at the next check — at most an hour later, or now with “Check for changed notes”.",
  provider:
    "The outside service that turns each passage into numbers describing its meaning. Built in, it is Upstash (with OpenAI), in the database this instance already uses; the advanced options use a service you set up yourself.",
  meaning:
    "Each passage is turned into numbers that describe what it says, so a question finds it even with other words or in another language. Built in, Upstash computes them in the database this instance already uses.",
  strictness:
    "How close in meaning a note must be to count as an answer, from 0 to 1. Higher means fewer but surer results.",
} as const;

/** "14:05" — when a paused build continues. */
function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** A collapsible explainer: the two indexes, what each finds, and an example. */
function HowSearchWorks({ meaningOn }: { meaningOn: boolean }) {
  return (
    <details
      className="group rounded-lg border border-border bg-bg-muted/50 p-4"
      data-testid="how-search-works"
    >
      <summary className="cursor-pointer text-sm font-semibold text-text">How search works</summary>
      <div className="mt-3 space-y-3 text-sm text-text-dim">
        <p>
          When your AI client looks something up in your notes, Doggybrain searches two ways. Both
          read from an index — a ready-made list kept up to date as notes change.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-md border border-border bg-bg p-3 min-w-0">
            <p className="font-semibold text-text">Keywords index · always on</p>
            <p className="mt-1">
              Finds notes that contain the words of the question (and their variants: “meeting” also
              finds “meetings”). Fast, free, and nothing leaves this instance.
            </p>
          </div>
          <div className="rounded-md border border-border bg-bg p-3 min-w-0">
            <p className="font-semibold text-text">
              Meaning index · {meaningOn ? "on" : "off, optional"}
            </p>
            <p className="mt-1">
              Finds notes that say the same thing in other words or another language. Built in: one
              switch below, nothing to set up. Upstash and OpenAI receive the text of your notes to
              compute their meaning.
            </p>
          </div>
        </div>
        <figure className="rounded-md border border-border bg-bg p-3" aria-label="Example">
          <figcaption className="text-xs font-semibold uppercase tracking-wide text-text-muted">
            Example
          </figcaption>
          <p className="mt-1">
            Your note says: <q>Maria works from home two days a week.</q>
          </p>
          <p className="mt-1">
            You ask: <q lang="fr">Combien de jours Maria télétravaille-t-elle ?</q>
          </p>
          <ul className="mt-2 space-y-1">
            <li>
              <span className="font-medium text-text">Keywords:</span> no shared word — the note is
              not found.
            </li>
            <li>
              <span className="font-medium text-text">Meaning:</span> same idea — the note is found.
            </li>
          </ul>
        </figure>
      </div>
    </details>
  );
}

function ProgressBar({
  done,
  total,
  label,
  walker = false,
  unit = "notes",
}: {
  done: number;
  total: number;
  label: string;
  unit?: string;
  /** César walks along the bar (meaning index), fetching notes. */
  walker?: boolean;
}) {
  const value = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div className={walker ? "relative pt-12" : undefined}>
      {walker && (
        <span
          className="absolute bottom-[calc(100%-44px)] -translate-x-[62%]"
          style={{ left: `${value}%` }}
          data-testid="cesar-walker"
        >
          <Cesar pose="fetch" size={62} animated />
        </span>
      )}
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        className={`w-full overflow-hidden rounded-full border border-border bg-bg-soft ${walker ? "h-2.5" : "h-2"}`}
      >
        <div className="h-full bg-accent" style={{ width: `${value}%` }} />
      </div>
      <p className="mt-1 text-xs text-text-dim">
        {done} of {total} {unit} · {value} %
      </p>
    </div>
  );
}

const num = (x: number | null) => (x === null ? "–" : x.toFixed(3));

/**
 * v0.1.34: the numbers of each question of the last measure (in the order
 * pasted; never the question): where the expected note came, and the two
 * signals the relevance decision uses — to calibrate the strictness.
 */
export function PerQuestion({
  rows,
  engines,
  threshold,
}: {
  rows: QuestionRow[];
  engines: string[];
  threshold: number | null;
}) {
  const hybrid = engines.length - 1;
  return (
    <details className="text-xs" data-testid="search-eval-questions">
      <summary className="cursor-pointer text-text-dim">Per question ({rows.length})</summary>
      <p className="mt-1 text-[11px] text-text-muted">
        In the order you pasted them. “Found at”: where the expected note came (– = not in the first
        10, or no answer expected). Meaning: the closest passage
        {threshold !== null ? ` (strictness ${threshold})` : ""}; words: the share of the
        question&apos;s words in the best note.
      </p>
      <div className="mt-1 overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="text-left text-text-muted">
              <th className="py-1 pr-2 font-medium">#</th>
              <th className="py-1 pr-2 font-medium">Answer in notes</th>
              {engines.map((e) => (
                <th key={e} className="py-1 pr-2 font-medium">
                  Found at ({e})
                </th>
              ))}
              <th className="py-1 pr-2 font-medium">Meaning</th>
              <th className="py-1 pr-2 font-medium">Words</th>
              <th className="py-1 pr-2 font-medium">Answer</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const last = r.results[hybrid];
              return (
                <tr key={i} className="border-t border-border">
                  <td className="py-1 pr-2">{i + 1}</td>
                  <td className="py-1 pr-2">{r.expected ? "yes" : "no"}</td>
                  {r.results.map((x, j) => (
                    <td key={j} className="py-1 pr-2">
                      {x.rank ?? "–"}
                    </td>
                  ))}
                  <td className="py-1 pr-2">{num(last?.similarity ?? null)}</td>
                  <td className="py-1 pr-2">{num(last?.coverage ?? null)}</td>
                  <td className="py-1 pr-2">
                    {last?.mode === "nothing"
                      ? "nothing relevant"
                      : last?.mode === "low"
                        ? "low confidence"
                        : "answered"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function MemorySearchSection() {
  const [state, setState] = useState<SemanticState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [provider, setProvider] = useState<AdvancedProvider>("upstash");
  const [creds, setCreds] = useState({ url: "", token: "", cfAccount: "", cfToken: "" });
  const [accepted, setAccepted] = useState(false);
  const [forget, setForget] = useState(false);
  const [query, setQuery] = useState("");
  const [test, setTest] = useState<TestResult | null>(null);
  const [questions, setQuestions] = useState("");
  const [evalJob, setEvalJob] = useState<EvalJobView | null>(null);
  const [watching, setWatching] = useState(false);
  const indexing = useRef(false);
  const measuring = useRef(false);
  const building = useRef(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    try {
      const d = await call<SemanticState>("/api/admin/vault/semantic");
      if (!mounted.current) return null;
      setState(d);
      setLoadError(null);
      return d;
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the search settings.");
      return null;
    }
  }, []);

  /**
   * v0.1.34: start (or resume) the meaning indexing — one step here, then
   * the server goes on by itself, page open or not — and follow its
   * progress while this page is open.
   */
  const continueIndexing = useCallback(
    async (restart = false) => {
      if (indexing.current) return;
      indexing.current = true;
      setWatching(true);
      try {
        const r = await call<{ progress: Progress & { pausedUntil?: number; full?: boolean } }>(
          "/api/admin/vault/vector-reindex",
          { method: "POST", body: JSON.stringify({ restart }) }
        );
        let d = await load();
        let done = Boolean(r.progress.finished || r.progress.pausedUntil || r.progress.full);
        for (let i = 0; !done && i < 360 && mounted.current; i++) {
          await sleep(5000);
          if (!mounted.current) break;
          d = await load();
          const v = d?.vector;
          done =
            !v ||
            v.state === "ready" ||
            Boolean(v.full) ||
            Boolean(v.job?.pausedUntil) ||
            Boolean(v.lastError);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Indexing stopped.");
      } finally {
        indexing.current = false;
        if (mounted.current) setWatching(false);
      }
    },
    [load]
  );

  /**
   * v0.1.34: follow a Measure run (it goes on on the server); resume it
   * when it has not moved for a while (closed page, lost background step).
   */
  const followEval = useCallback(
    async (first: EvalJobView | null) => {
      if (measuring.current) return;
      measuring.current = true;
      let job = first;
      try {
        while (job && job.status === "running" && mounted.current) {
          setEvalJob(job);
          await sleep(2000);
          if (!mounted.current) break;
          const r = await call<{ job: EvalJobView | null }>("/api/admin/vault/search-eval");
          job = r.job;
          if (job?.status === "running" && Date.now() - Date.parse(job.updatedAt) > 60_000) {
            const s = await call<{ job: EvalJobView | null }>("/api/admin/vault/search-eval", {
              method: "POST",
              body: JSON.stringify({ action: "step" }),
            });
            job = s.job;
          }
        }
        if (!mounted.current) return;
        setEvalJob(job && job.status === "failed" ? job : null);
        if (job?.status === "failed") {
          setError(`The measurement stopped: ${job.error ?? "error"}`);
        } else if (first) {
          setInfo("Measured. The numbers are below.");
        }
        await load();
      } catch (err) {
        if (mounted.current)
          setError(err instanceof Error ? err.message : "The measurement failed.");
      } finally {
        measuring.current = false;
      }
    },
    [load]
  );

  /**
   * Build (or continue building) the keywords index while this page is
   * open, showing its progress. `restart` starts over from a fresh list.
   */
  const buildKeywords = useCallback(async (restart = false) => {
    if (building.current) return;
    building.current = true;
    setBusy("lexical");
    setError(null);
    setInfo(null);
    let last = "";
    try {
      for (let i = 0; i < 60 && mounted.current; i++) {
        const r = await call<{ progress: Progress; status: LexicalStatus }>(
          "/api/admin/vault/reindex",
          { method: "POST", body: JSON.stringify({ restart: restart && i === 0 }) }
        );
        if (!mounted.current) break;
        setState((s) => (s ? { ...s, lexical: r.status } : s));
        if (r.progress.finished) {
          setInfo(
            `The keywords index is ready: ${r.status.notes} note${r.status.notes === 1 ? "" : "s"} indexed.`
          );
          break;
        }
        if (r.progress.pausedUntil) break;
        // Another step holds the build (a search started it): wait for it.
        const now = `${r.progress.phase}:${r.progress.done}:${r.progress.total}`;
        if (now === last) await sleep(2000);
        last = now;
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? `The keywords index could not be built: ${err.message}`
          : "The keywords index could not be built."
      );
    } finally {
      building.current = false;
      if (mounted.current) setBusy(null);
    }
  }, []);

  /** Compare the index with the notes (changes made outside Doggybrain). */
  const syncKeywords = useCallback(async (quiet: boolean) => {
    if (building.current) return;
    building.current = true;
    if (!quiet) {
      setBusy("sync");
      setError(null);
      setInfo(null);
    }
    try {
      const r = await call<{
        sync: { changed: number; removed: number; complete: boolean };
        status: LexicalStatus;
      }>("/api/admin/vault/reindex", { method: "POST", body: JSON.stringify({ mode: "sync" }) });
      if (!mounted.current) return;
      setState((s) => (s ? { ...s, lexical: r.status } : s));
      if (!quiet) {
        const n = r.sync.changed + r.sync.removed;
        setInfo(
          n === 0
            ? "The index is up to date with your notes."
            : `${n} changed note${n === 1 ? "" : "s"} ${r.sync.complete ? "updated" : "found; the rest follows at the next check"}.`
        );
      }
    } catch (err) {
      if (!quiet) setError(err instanceof Error ? err.message : "The check failed.");
    } finally {
      building.current = false;
      if (mounted.current && !quiet) setBusy(null);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    // fire-and-forget OK: errors are shown in the section.
    void (async () => {
      const d = await load();
      if (d && d.settings.provider !== "redis") setProvider(d.settings.provider);
      // UX 2026-11: opening this screen builds the keywords index when it is
      // not built yet (or continues the build), and checks for changed notes
      // when the last check is over an hour old.
      const lex = d?.lexical;
      if (lex && !lex.ready && !lex.job?.pausedUntil) await buildKeywords(false);
      else if (lex?.ready && isStale(lex.syncedAt ?? lex.builtAt)) await syncKeywords(true);
      // A Measure run started earlier (maybe from another visit) is followed.
      try {
        const m = await call<{ job: EvalJobView | null }>("/api/admin/vault/search-eval");
        if (m.job?.status === "running") void followEval(m.job);
      } catch {
        // silent-swallow-ok: the Measure section works without it.
      }
      const v = d?.vector;
      if (v && v.state !== "ready" && !v.job?.pausedUntil && !v.full) await continueIndexing();
    })();
    return () => {
      mounted.current = false;
    };
  }, [load, continueIndexing, buildKeywords, syncKeywords, followEval]);

  const post = async (body: unknown, label: string, done: string) => {
    setBusy(label);
    setError(null);
    setInfo(null);
    try {
      await call("/api/admin/vault/semantic", { method: "POST", body: JSON.stringify(body) });
      setInfo(done);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      return false;
    } finally {
      setBusy(null);
      await load();
    }
  };

  const saveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    const vars: Record<string, string> = {};
    if (creds.url.trim()) vars.UPSTASH_VECTOR_REST_URL = creds.url.trim();
    if (creds.token.trim()) vars.UPSTASH_VECTOR_REST_TOKEN = creds.token.trim();
    if (provider === "workers-ai") {
      if (creds.cfAccount.trim()) vars.WORKERS_AI_ACCOUNT_ID = creds.cfAccount.trim();
      if (creds.cfToken.trim()) vars.WORKERS_AI_API_TOKEN = creds.cfToken.trim();
    }
    if (Object.keys(vars).length === 0) {
      setError("Fill in at least one field.");
      return;
    }
    const ok = await post({ action: "credentials", vars }, "credentials", "Saved.");
    if (ok) setCreds({ url: "", token: "", cfAccount: "", cfToken: "" });
  };

  /**
   * Built in: Upstash computes the meaning in the background after each
   * write; while writes are pending, refresh the figures now and then.
   */
  const pending = state?.builtin?.health?.pending ?? 0;
  useEffect(() => {
    if (pending <= 0) return;
    const t = setTimeout(() => {
      // fire-and-forget OK: errors are shown in the section.
      void load();
    }, 4000);
    return () => clearTimeout(t);
  }, [pending, state, load]);

  const enableBuiltin = async () => {
    const ok = await post(
      { action: "enable", provider: "redis", accept: true },
      "enable",
      "Search by meaning is on. Your notes are being indexed."
    );
    if (ok) await continueIndexing();
  };

  const checkBuiltin = async () => {
    await post({ action: "probe" }, "probe", "Checked.");
  };

  const enable = async () => {
    const ok = await post(
      { action: "enable", provider, accept: true },
      "enable",
      "Search by meaning is on. Your notes are being indexed."
    );
    if (ok) {
      setAccepted(false);
      await continueIndexing();
    }
  };

  const disable = async () => {
    await post(
      { action: "disable", forget },
      "disable",
      forget
        ? "Search by meaning is off and its stored data was deleted."
        : "Search by meaning is off."
    );
  };

  const runTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy("test");
    setError(null);
    try {
      setTest(
        await call<TestResult>(`/api/admin/vault/search-test?q=${encodeURIComponent(query.trim())}`)
      );
    } catch (err) {
      setTest(null);
      setError(err instanceof Error ? err.message : "Search failed.");
    } finally {
      setBusy(null);
    }
  };

  const runEval = async (e: React.FormEvent) => {
    e.preventDefault();
    let parsed: unknown;
    try {
      parsed = JSON.parse(questions);
    } catch {
      setError("The questions are not valid JSON.");
      return;
    }
    setBusy("eval");
    setError(null);
    setInfo(null);
    try {
      const r = await call<{ job: EvalJobView | null }>("/api/admin/vault/search-eval", {
        method: "POST",
        body: JSON.stringify({ questions: parsed }),
      });
      setBusy(null);
      if (r.job?.status === "running") await followEval(r.job);
      else {
        setInfo("Measured. The numbers are below.");
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The measurement failed.");
    } finally {
      setBusy(null);
    }
  };

  const cancelEval = async () => {
    try {
      await call("/api/admin/vault/search-eval", {
        method: "POST",
        body: JSON.stringify({ action: "cancel" }),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not stop the measurement.");
    }
    setEvalJob(null);
  };

  if (loadError && !state) {
    return (
      <p className="text-sm text-text-dim" role="alert">
        {loadError}
      </p>
    );
  }
  if (!state) return <p className="text-sm text-text-muted">Loading…</p>;

  const { settings, lexical, vector, credentials } = state;
  const on = settings.enabled;
  const p = PROVIDERS[provider];
  const needsCf = provider === "workers-ai";
  const credsReady = credentials.upstash && (!needsCf || credentials.workersAi);
  const indexProblem =
    state.index && !state.index.ok && (state.index.provider ?? settings.provider) === provider
      ? state.index.problem
      : null;
  const builtin = state.builtin;
  const builtinOn = on && settings.provider === "redis";
  const advancedOn = on && settings.provider !== "redis";
  const probeFailed = builtin?.probe && !builtin.probe.ok ? builtin.probe : null;
  const builtinProblem =
    builtinOn && state.index?.provider === "redis" && !state.index.ok ? state.index.problem : null;
  const showAdvanced = !builtin?.available || Boolean(probeFailed) || advancedOn;
  const eta = formatEta(vector?.etaMs ?? null);
  const paused = vector?.job?.pausedUntil;
  const lexicalJob = lexical.job;
  // Not built yet or building: it needs attention (orange), never "off".
  const lexicalTone: BadgeTone = lexical.state === "ready" ? "ok" : "warn";
  const lexicalLabel =
    lexical.state === "ready"
      ? "Ready"
      : lexical.state === "building" || busy === "lexical"
        ? "Building"
        : "Not built yet";
  const lexicalHealth =
    lexical.state === "ready"
      ? lexicalJob
        ? "Working, rebuilding"
        : "Working"
      : lexicalJob?.pausedUntil
        ? "Paused (GitHub limit)"
        : lexical.state === "building" || busy === "lexical"
          ? "Being built"
          : "Not built: searches are slower";
  const vectorTone: BadgeTone = !vector
    ? "muted"
    : vector.lastError
      ? "bad"
      : vector.state === "ready"
        ? "ok"
        : "warn";
  const vectorLabel = !vector
    ? "Off"
    : vector.full
      ? "Full"
      : vector.lastError
        ? "Problem"
        : vector.state === "ready"
          ? "Ready"
          : paused
            ? "Paused"
            : "Building";

  return (
    <div className="space-y-6" data-testid="memory-search">
      {error && (
        <p className="text-xs text-red" role="alert">
          {error}
        </p>
      )}
      {info && (
        <p className="text-xs text-green" role="status">
          {info}
        </p>
      )}

      <HowSearchWorks meaningOn={on && Boolean(vector)} />

      {/* Status first: what is on, how much is indexed, when, and whether it is healthy. */}
      <section
        aria-labelledby="search-active"
        className="rounded-lg border border-border bg-bg p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="search-active" className="text-base font-semibold">
            Search status
          </h2>
          <StatusBadge tone={lexical.ready ? "ok" : "warn"}>
            {on && vector ? "Keywords + meaning" : "Keywords"}
          </StatusBadge>
        </div>
        <p className="text-sm text-text-dim">
          {on && vector
            ? "Your AI clients find notes by their words and by their meaning, so a question in English also finds a note written in French."
            : "Your AI clients find notes by their words. Turn on search by meaning below to also find notes that say the same thing in other words or in another language."}
        </p>
        {on && settings.acceptedAt && (
          <p className="text-xs text-text-muted">
            Provider: {PROVIDERS[settings.provider].short}. Turned on {when(settings.acceptedAt)}.
          </p>
        )}
        {state.configProblem && on && (
          <p className="text-xs text-orange-dark" role="status">
            Search by meaning is on but cannot work: {state.configProblem} Searches use keywords
            only until this is fixed.
          </p>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div
            className="rounded-md border border-border p-3 space-y-3 min-w-0"
            data-testid="keywords-index"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                Keywords index
                <InfoTip term="Index">{TERMS.index}</InfoTip>
              </h3>
              <StatusBadge tone={lexicalTone}>{lexicalLabel}</StatusBadge>
            </div>
            <dl className="grid grid-cols-2 gap-2">
              <Stat label="Notes indexed" value={String(lexical.notes)} />
              <Stat
                label="Passages"
                value={String(lexical.passages)}
                tip={<InfoTip term="Passages">{TERMS.passages}</InfoTip>}
              />
              <Stat
                label="Last update"
                value={when(lexical.syncedAt ?? lexical.builtAt)}
                tip={<InfoTip term="Last update (sync)">{TERMS.sync}</InfoTip>}
              />
              <Stat label="Health" value={lexicalHealth} />
            </dl>
            {lexicalJob && !lexicalJob.finished && (
              <>
                <ProgressBar
                  done={lexicalJob.done}
                  total={lexicalJob.total}
                  label="Keywords indexing"
                  walker={busy === "lexical"}
                />
                <p className="text-xs text-text-dim" role="status">
                  {lexicalJob.pausedUntil
                    ? `GitHub's hourly limit is almost used up: indexing pauses and continues on its own after ${clock(lexicalJob.pausedUntil)}.`
                    : lexicalJob.phase === "list" || lexicalJob.total === 0
                      ? "Listing your notes…"
                      : busy === "lexical"
                        ? "Reading your notes. Searches already work meanwhile, with the slower search."
                        : "Paused while this page was closed. It continues now."}
                </p>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              {!lexical.ready ? (
                <button
                  type="button"
                  onClick={() => void buildKeywords(false)}
                  disabled={busy !== null || Boolean(lexicalJob?.pausedUntil)}
                  className={BTN_PRIMARY}
                >
                  {busy === "lexical" ? "Building…" : "Build the index now"}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void syncKeywords(false)}
                    disabled={busy !== null}
                    className={BTN}
                  >
                    {busy === "sync" ? "Checking…" : "Check for changed notes"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        window.confirm(
                          "Build the keywords index again from scratch? Searches keep working meanwhile."
                        )
                      ) {
                        // fire-and-forget OK: errors are shown in the section.
                        void buildKeywords(true);
                      }
                    }}
                    disabled={busy !== null}
                    className={BTN}
                  >
                    Rebuild from scratch
                  </button>
                </>
              )}
            </div>
          </div>

          <div
            className="rounded-md border border-border p-3 space-y-3 min-w-0"
            data-testid="meaning-index"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Meaning index</h3>
              <StatusBadge tone={vectorTone}>{vectorLabel}</StatusBadge>
            </div>
            {!vector ? (
              <p className="text-xs text-text-dim">
                Off. Turn on search by meaning below to build it.
              </p>
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-2">
                  <Stat
                    label="Notes indexed"
                    value={`${vector.notes} of ${Math.max(vector.notes, lexical.notes)}`}
                  />
                  <Stat
                    label="Passages"
                    value={
                      vector.capacity
                        ? `${vector.passages} of ${vector.capacity.toLocaleString("en")}`
                        : String(vector.passages)
                    }
                    tip={<InfoTip term="Passages">{TERMS.passages}</InfoTip>}
                  />
                  <Stat label="Last update" value={when(vector.syncedAt)} />
                  {/* The daily budget of updates is an Upstash Vector limit, not the built-in one's. */}
                  {vector.provider !== "redis" && (
                    <Stat
                      label="Updates today"
                      value={`${vector.quota.used} of ${vector.quota.budget}`}
                    />
                  )}
                </dl>
                {vector.state !== "ready" && !vector.full && (
                  <>
                    <ProgressBar
                      done={vector.notes}
                      total={Math.max(vector.notes, lexical.notes)}
                      label="Meaning indexing"
                      walker={busy !== "lexical"}
                    />
                    <p className="text-xs text-text-dim">
                      {paused
                        ? `Paused for today (the daily budget of ${vector.quota.budget} updates is used); it continues on its own${eta ? `, ${eta} left` : ""}.`
                        : `Indexing${eta ? `: ${eta} left` : "…"}. It goes on on the server, so you can close this page. Searches already use what is indexed.`}
                    </p>
                  </>
                )}
                {vector.state === "ready" && !vector.lastError && (
                  <div className="flex items-center gap-3" data-testid="index-done">
                    <Cesar pose="happy" size={64} />
                    <p className="text-xs text-text-dim">
                      Every note is indexed. New notes are added as they change.
                    </p>
                  </div>
                )}
                {vector.lastError && (
                  <div className="flex items-center gap-3" data-testid="index-error">
                    <Cesar pose="puzzled" size={64} />
                    <p className="text-xs text-orange-dark break-words">
                      Last problem: {vector.lastError}
                    </p>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void continueIndexing(false)}
                    disabled={busy !== null || watching || Boolean(paused)}
                    className={BTN}
                  >
                    {watching ? "Indexing on the server…" : "Continue indexing"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        window.confirm(
                          "Delete the meaning index and build it again? This uses one update per passage."
                        )
                      ) {
                        // fire-and-forget OK: errors are shown in the section.
                        void continueIndexing(true);
                      }
                    }}
                    disabled={busy !== null}
                    className={BTN}
                  >
                    Rebuild from scratch
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Test a search */}
      <section
        aria-labelledby="search-test"
        className="border border-border rounded-lg p-4 space-y-3"
      >
        <h2 id="search-test" className="text-base font-semibold">
          Test a search
        </h2>
        <form onSubmit={(e) => void runTest(e)} className="flex flex-wrap gap-2" role="search">
          <label htmlFor="search-test-query" className="sr-only">
            A question to test
          </label>
          <input
            id="search-test-query"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask what you would ask your AI client"
            maxLength={300}
            className="flex-1 min-w-0 bg-bg-muted border border-border rounded-md px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={!query.trim() || busy !== null}
            className="bg-accent text-white text-sm font-medium px-4 py-2 rounded-md hover:bg-accent/90 disabled:opacity-60"
          >
            {busy === "test" ? "Searching…" : "Test"}
          </button>
        </form>
        {test && (
          <div className="space-y-2" data-testid="search-test-results">
            <p className="text-xs text-text-muted">
              {test.engine === "keywords+meaning" ? "Keywords + meaning" : "Keywords"} · {test.ms}{" "}
              ms
              {test.vector === "failed" && " · search by meaning failed, keywords only"}
            </p>
            {test.mode === "nothing" && (
              <p className="text-sm font-medium">
                Nothing relevant found.
                {test.weakLeads.length > 0 && (
                  <span className="font-normal text-text-dim">
                    {" "}
                    Weak leads, probably not the answer:
                  </span>
                )}
              </p>
            )}
            {test.mode === "low" && (
              <p className="text-sm text-text-dim" role="status">
                <span className="font-medium text-text">Low confidence:</span> no note matches most
                words of this question, so these results may be unrelated. Questions in another
                language than your notes need search by meaning, or rephrasing.
              </p>
            )}
            <ol className="divide-y divide-border rounded-md border border-border">
              {(test.mode === "nothing" ? test.weakLeads : test.results).map((r) => (
                <li key={r.path} className="px-3 py-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm text-text break-all">{r.path}</span>
                    {test.mode === "nothing" && <Badge tone="muted">weak lead</Badge>}
                    {test.mode === "low" && <Badge tone="muted">low confidence</Badge>}
                    {r.foundBy.map((f) => (
                      <Badge key={f} tone={f === "meaning" ? "accent" : "muted"}>
                        {f === "meaning" ? "by meaning" : "by keywords"}
                      </Badge>
                    ))}
                  </div>
                  {r.heading && (
                    <p className="text-[11px] text-text-muted break-words">{r.heading}</p>
                  )}
                  {r.passage && (
                    <p className="text-xs text-text-dim line-clamp-2 break-words">{r.passage}</p>
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>

      {/* Search by meaning: built in (one switch), or an advanced provider */}
      <section
        aria-labelledby="search-meaning"
        className="border border-border rounded-lg p-4 space-y-3"
      >
        <h2 id="search-meaning" className="text-base font-semibold">
          Search by meaning
          <InfoTip term="Search by meaning">{TERMS.meaning}</InfoTip>
        </h2>

        {builtin?.available && (
          <div className="space-y-2" data-testid="builtin-meaning">
            <div className="flex items-start gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={builtinOn}
                aria-labelledby="builtin-switch-label"
                aria-describedby="builtin-notice"
                onClick={() => void (builtinOn ? disable() : enableBuiltin())}
                disabled={busy !== null || advancedOn}
                className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-60 ${
                  builtinOn ? "border-accent bg-accent" : "border-border bg-bg-muted"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                    builtinOn ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
              <div className="min-w-0 space-y-1">
                <p id="builtin-switch-label" className="text-sm font-medium text-text">
                  Understand meaning, not just words
                </p>
                <p id="builtin-notice" className="text-xs text-text-dim">
                  {BUILTIN_NOTICE}
                </p>
              </div>
            </div>
            {busy === "enable" && (
              <p className="text-xs text-text-dim" role="status">
                Checking that your Upstash database can understand meaning, then preparing the
                index…
              </p>
            )}
            {advancedOn && (
              <p className="text-xs text-text-muted">
                Search by meaning uses {PROVIDERS[settings.provider].name} (advanced, below). Turn
                it off there to use the built-in one.
              </p>
            )}
            {builtinOn && (
              <>
                <p className="text-xs text-text-muted" data-testid="builtin-health">
                  Built in, in your Upstash Redis
                  {/* One count everywhere: the passages stored, as the meaning index card says. */}
                  {vector || builtin.health
                    ? ` · ${vector ? vector.passages : builtin.health!.documents} of ${builtin.capacity.toLocaleString("en")} passages stored`
                    : ""}
                  {builtin.health && builtin.health.pending > 0
                    ? ` · Upstash is still computing the meaning of ${builtin.health.pending} of them`
                    : ""}
                  .
                </p>
                {builtinProblem && (
                  <p className="text-xs text-orange-dark" role="status">
                    {builtinProblem}
                  </p>
                )}
                {builtin.healthError && (
                  <p className="text-xs text-orange-dark" role="status">
                    Upstash Redis did not answer the health check: {builtin.healthError}
                  </p>
                )}
                <label className="flex items-start gap-2 text-xs text-text-dim">
                  <input
                    type="checkbox"
                    checked={forget}
                    onChange={(e) => setForget(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>When I turn it off, also delete the stored data</span>
                </label>
              </>
            )}
            {probeFailed && !on && (
              <div
                className="rounded-md border border-orange/40 bg-orange-bg p-3 space-y-2"
                data-testid="builtin-unavailable"
              >
                <p className="text-xs text-text" role="status">
                  <span className="font-medium">Not available on this database: </span>
                  {probeFailed.message}
                </p>
                <button
                  type="button"
                  onClick={() => void checkBuiltin()}
                  disabled={busy !== null}
                  className={BTN}
                >
                  {busy === "probe" ? "Checking…" : "Check again"}
                </button>
              </div>
            )}
          </div>
        )}

        {!builtin?.available && !advancedOn && (
          <p className="text-sm text-text-dim" data-testid="builtin-absent">
            Off. Your notes stay on this instance: only the keywords index is used.
            {builtin
              ? " Built-in search by meaning needs the Upstash Redis database that Vercel creates with Doggybrain; this instance keeps its data in a local file. You can use one of the options below instead."
              : ""}
          </p>
        )}

        <details
          className="rounded-md border border-border p-3 space-y-3"
          open={showAdvanced}
          data-testid="advanced-meaning"
        >
          <summary className="text-sm font-medium cursor-pointer">
            Advanced: use another provider
          </summary>
          <div className="mt-3 space-y-3">
            {advancedOn ? (
              <div className="space-y-2">
                <p className="text-sm text-text-dim">
                  On, with {PROVIDERS[settings.provider].short}.{" "}
                  {PROVIDERS[settings.provider].keeps}
                </p>
                <label className="flex items-start gap-2 text-xs text-text-dim">
                  <input
                    type="checkbox"
                    checked={forget}
                    onChange={(e) => setForget(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Also delete the data stored in the vector database</span>
                </label>
                <button
                  type="button"
                  onClick={() => void disable()}
                  disabled={busy !== null}
                  className="text-xs font-medium px-3 py-1.5 rounded-md border border-border hover:bg-bg-muted disabled:opacity-60"
                >
                  Turn off
                </button>
              </div>
            ) : (
              <>
                <p className="text-xs text-text-dim">
                  For owners who prefer their own vector database: an Upstash Vector index, or
                  Cloudflare Workers AI. Each needs an account and keys pasted below.
                </p>
                <fieldset className="space-y-1">
                  <legend className="text-xs font-medium text-text-dim">
                    Provider
                    <InfoTip term="Provider">{TERMS.provider}</InfoTip>
                  </legend>
                  {(["upstash", "workers-ai"] as const).map((id) => (
                    <label key={id} className="flex items-start gap-2 text-sm">
                      <input
                        type="radio"
                        name="search-provider"
                        value={id}
                        checked={provider === id}
                        onChange={() => setProvider(id)}
                        disabled={builtinOn}
                        className="mt-1"
                      />
                      <span>{PROVIDERS[id].name}</span>
                    </label>
                  ))}
                </fieldset>
              </>
            )}

            <details className="rounded-md border border-border p-3" open={!on && !credsReady}>
              <summary className="text-sm font-medium cursor-pointer">
                Connection {credsReady ? "· saved" : "· needed"}
              </summary>
              <div className="mt-2 space-y-2 text-xs text-text-dim">
                <p>
                  Create a free vector database at upstash.com (Vector → Create index). For{" "}
                  {provider === "upstash" ? (
                    <>
                      Upstash, choose the embedding model{" "}
                      <strong>openai/text-embedding-3-small</strong> (dense, cosine).
                    </>
                  ) : (
                    <>
                      Cloudflare, choose <strong>no embedding model</strong>, dimension{" "}
                      <strong>1024</strong>, metric <strong>cosine</strong>; then create a
                      Cloudflare API token with the “Workers AI” permission.
                    </>
                  )}{" "}
                  Copy the REST URL and token from the index page. Saved values are never shown
                  again.
                </p>
                {indexProblem && (
                  <p className="text-orange-dark" role="status">
                    {indexProblem}
                  </p>
                )}
                <form
                  onSubmit={(e) => void saveCredentials(e)}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                >
                  <label className="space-y-1 min-w-0">
                    <span className="block">
                      Upstash Vector REST URL {credentials.upstash && "(saved)"}
                    </span>
                    <input
                      type="url"
                      value={creds.url}
                      onChange={(e) => setCreds({ ...creds, url: e.target.value })}
                      placeholder="https://…upstash.io"
                      autoComplete="off"
                      className="w-full bg-bg-muted border border-border rounded-md px-2 py-1.5 text-sm"
                    />
                  </label>
                  <label className="space-y-1 min-w-0">
                    <span className="block">
                      Upstash Vector REST token {credentials.upstash && "(saved)"}
                    </span>
                    <input
                      type="password"
                      value={creds.token}
                      onChange={(e) => setCreds({ ...creds, token: e.target.value })}
                      autoComplete="new-password"
                      className="w-full bg-bg-muted border border-border rounded-md px-2 py-1.5 text-sm"
                    />
                  </label>
                  {needsCf && (
                    <>
                      <label className="space-y-1 min-w-0">
                        <span className="block">
                          Cloudflare account ID {credentials.workersAi && "(saved)"}
                        </span>
                        <input
                          type="text"
                          value={creds.cfAccount}
                          onChange={(e) => setCreds({ ...creds, cfAccount: e.target.value })}
                          autoComplete="off"
                          className="w-full bg-bg-muted border border-border rounded-md px-2 py-1.5 text-sm"
                        />
                      </label>
                      <label className="space-y-1 min-w-0">
                        <span className="block">
                          Cloudflare API token {credentials.workersAi && "(saved)"}
                        </span>
                        <input
                          type="password"
                          value={creds.cfToken}
                          onChange={(e) => setCreds({ ...creds, cfToken: e.target.value })}
                          autoComplete="new-password"
                          className="w-full bg-bg-muted border border-border rounded-md px-2 py-1.5 text-sm"
                        />
                      </label>
                    </>
                  )}
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      disabled={busy !== null}
                      className="text-xs font-medium px-3 py-1.5 rounded-md border border-border hover:bg-bg-muted disabled:opacity-60"
                    >
                      {busy === "credentials" ? "Saving…" : "Save"}
                    </button>
                  </div>
                </form>
              </div>
            </details>

            {!on && (
              <div
                className="rounded-md border border-accent/30 bg-accent/5 p-3 space-y-2"
                data-testid="semantic-notice"
              >
                <h3 className="text-sm font-medium">
                  Before you turn it on: what leaves this instance
                </h3>
                <dl className="space-y-1 text-xs text-text-dim">
                  <div>
                    <dt className="inline font-medium text-text">Who receives the text: </dt>
                    <dd className="inline">{p.who}</dd>
                  </div>
                  <div>
                    <dt className="inline font-medium text-text">When: </dt>
                    <dd className="inline">{p.when}</dd>
                  </div>
                  <div>
                    <dt className="inline font-medium text-text">What they keep: </dt>
                    <dd className="inline">{p.keeps}</dd>
                  </div>
                </dl>
                <label className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    I understand that the text of my notes and searches is sent to these services.
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => void enable()}
                  disabled={!accepted || !credsReady || busy !== null}
                  className="bg-accent text-white text-sm font-medium px-4 py-2 rounded-md hover:bg-accent/90 disabled:opacity-60"
                >
                  {busy === "enable" ? "Turning on…" : "Turn on search by meaning"}
                </button>
                {!credsReady && (
                  <p className="text-xs text-text-muted">Save the connection above first.</p>
                )}
              </div>
            )}
          </div>
        </details>
      </section>

      {/* Measure */}
      <section
        aria-labelledby="search-eval"
        className="border border-border rounded-lg p-4 space-y-3"
      >
        <h2 id="search-eval" className="text-base font-semibold">
          Measure on your own questions
        </h2>
        <p className="text-xs text-text-dim">
          Paste up to 60 questions with the note that answers each one (or null when the answer is
          not in your notes). Only numbers come back; the questions are kept only while the measure
          runs (it goes on on the server if you leave this page). Example:{" "}
          <code className="break-all">
            [{"{"}&quot;question&quot;: &quot;When is the party?&quot;, &quot;expected&quot;:
            &quot;Events/party.md&quot;{"}"}]
          </code>
        </p>
        <form onSubmit={(e) => void runEval(e)} className="space-y-2">
          <label htmlFor="search-eval-questions" className="sr-only">
            Questions (JSON)
          </label>
          <textarea
            id="search-eval-questions"
            value={questions}
            onChange={(e) => setQuestions(e.target.value)}
            rows={4}
            className="w-full bg-bg-muted border border-border rounded-md px-3 py-2 text-xs font-mono"
          />
          <button
            type="submit"
            disabled={!questions.trim() || busy !== null || evalJob?.status === "running"}
            className="text-xs font-medium px-3 py-1.5 rounded-md border border-border hover:bg-bg-muted disabled:opacity-60"
          >
            {busy === "eval"
              ? "Starting…"
              : evalJob?.status === "running"
                ? "Measuring…"
                : "Measure"}
          </button>
        </form>
        {evalJob?.status === "running" && (
          <div className="space-y-2" data-testid="search-eval-progress" role="status">
            <p className="text-xs text-text-dim">
              {evalJob.engine
                ? `Question ${evalJob.question} of ${evalJob.questions} · ${evalJob.engine}${
                    evalJob.engines.length > 1
                      ? ` (${evalJob.engines.indexOf(evalJob.engine) + 1} of ${evalJob.engines.length})`
                      : ""
                  }`
                : "Finishing…"}
              {formatEta(evalJob.etaMs) ? ` · ${formatEta(evalJob.etaMs)} left` : ""}. It goes on on
              the server, so you can leave this page.
            </p>
            <ProgressBar
              done={evalJob.done}
              total={evalJob.total}
              label="Measure"
              unit="searches"
            />
            <button
              type="button"
              onClick={() => void cancelEval()}
              className="text-xs font-medium px-2 py-1 rounded-md border border-border hover:bg-bg-muted"
            >
              Stop
            </button>
          </div>
        )}
        {state.lastEval && (
          <div className="space-y-2" data-testid="search-last-eval">
            <p className="text-xs text-text-muted">
              Last measure {when(state.lastEval.at)} on {state.lastEval.questions} questions.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-text-muted">
                    <th className="py-1 pr-2 font-medium">Search</th>
                    <th className="py-1 pr-2 font-medium">Found first</th>
                    <th className="py-1 pr-2 font-medium">In top 5</th>
                    <th className="py-1 pr-2 font-medium">Wrong answers</th>
                  </tr>
                </thead>
                <tbody>
                  {state.lastEval.engines.map((e) => (
                    <tr key={e.engine} className="border-t border-border">
                      <td className="py-1 pr-2">{e.engine}</td>
                      <td className="py-1 pr-2">{pct(e.overall.r1)}</td>
                      <td className="py-1 pr-2">{pct(e.overall.r5)}</td>
                      <td className="py-1 pr-2">
                        {e.falsePositives} of {e.negatives}
                        {e.lowConfidence ? ` (+${e.lowConfidence} low confidence)` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-text-muted">
              “Wrong answers”: questions without an answer in your notes that still got results
              presented as relevant. “Low confidence”: results given with a warning.
            </p>
            {state.lastEval.perQuestion && state.lastEval.perQuestion.length > 0 && (
              <PerQuestion
                rows={state.lastEval.perQuestion}
                engines={state.lastEval.engines.map((e) => e.engine)}
                threshold={state.lastEval.minSimilarity ?? null}
              />
            )}
            {on && state.lastEval.suggestedMinSimilarity !== null && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-text-dim">
                  Suggested strictness
                  <InfoTip term="Strictness">{TERMS.strictness}</InfoTip>:{" "}
                  {state.lastEval.suggestedMinSimilarity} (now {state.thresholds.minSimilarity}).
                </span>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    // fire-and-forget OK: errors are shown in the section.
                    void post(
                      {
                        action: "threshold",
                        minSimilarity: state.lastEval!.suggestedMinSimilarity,
                      },
                      "threshold",
                      "Strictness updated."
                    )
                  }
                  className="font-medium px-2 py-1 rounded-md border border-border hover:bg-bg-muted disabled:opacity-60"
                >
                  Use it
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
