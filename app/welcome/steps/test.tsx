"use client";

import { PRODUCT } from "@/core/constants/brand";
import { useCallback, useEffect, useState, type JSX } from "react";
import { ConnectClaudeCard } from "../../components/connect-claude-card";
import { useWelcomeDispatch, useWelcomeState } from "../WelcomeStateContext";
import { PENDING_ASSISTANT_KEY, type PendingAssistant } from "../../components/pending-assistant";
import { DEFAULT_PROFILE_NAME } from "@/core/default-profile-name";

/**
 * TestStep — step 3 of the welcome wizard: connect Claude, then say one
 * sentence.
 *
 * The primary action is "Connect Claude" (shared card with the dashboard
 * Overview): one button, the URL to copy, three illustrated steps and the
 * setup phrase. Other clients (Cursor, Claude Code, ChatGPT, token
 * clients) sit in a closed section of the card. The admin key minted on
 * step 2 is never shown here: AI clients do not use it.
 *
 * "Name your assistant" (profiles v3, PRF-13) comes first: the name and
 * role of the default profile, saved on it by the dashboard's first
 * Overview (this page has no dashboard session yet).
 *
 * The MCP self-test is an optional check; "Open my dashboard" is always
 * available. Dashboard links pass the admin key as `?token=` so the proxy
 * sets the admin cookie on the first hit (then strips it, keeping the
 * other query parameters).
 */

export interface TestStepProps {
  /** Orchestrator-derived: durable storage backend (kv | non-ephemeral file). */
  durableBackend: boolean;
  onBack?: () => void;
}

/** Dashboard URL that also signs the browser in when the admin key is known. */
function dashboardUrl(query: string, token: string | null): string {
  const q = new URLSearchParams(query);
  if (token) q.set("token", token);
  const s = q.toString();
  return s ? `/config?${s}` : "/config";
}

export function TestStep({ durableBackend, onBack }: TestStepProps): JSX.Element {
  const state = useWelcomeState();
  const dispatch = useWelcomeDispatch();

  const persistenceReady = durableBackend || state.permanent;
  const origin = state.instanceUrl || (typeof window !== "undefined" ? window.location.origin : "");
  const mcpUrl = `${origin}/api/mcp`;

  const runMcpTest = useCallback(async () => {
    if (!state.token) return;
    dispatch({ type: "TEST_STARTED" });
    try {
      const res = await fetch("/api/welcome/test-mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: state.token }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      dispatch({
        type: "TEST_RESOLVED",
        ok: Boolean(data.ok),
        error: data.ok ? undefined : data.error || "MCP test failed",
      });
    } catch (err) {
      dispatch({
        type: "TEST_RESOLVED",
        ok: false,
        error: err instanceof Error ? err.message : "Network error",
      });
    }
  }, [state.token, dispatch]);

  const dashboardHref = dashboardUrl("", state.token);
  const skillHref = dashboardUrl("tab=skills&panel=kebab-skill", state.token);
  const importHref = dashboardUrl("tab=settings&section=data&import=1", state.token);

  return (
    <section>
      <header className="mb-6">
        <h1 className="text-2xl sm:text-3xl font-bold text-text tracking-tight mb-2">
          Your {PRODUCT.name} is ready
        </h1>
        <p className="text-sm text-text-dim leading-relaxed">
          Connect Claude, then say one sentence: Claude sets up the rest with you in the
          conversation. Every AI client you connect later shares the same profile, skills and notes.
        </p>
      </header>

      <ImportBrainPanel href={importHref} />

      <NameAssistantPanel />

      <div className="mb-6">
        <ConnectClaudeCard mcpUrl={mcpUrl} tone="dark" skillHref={skillHref} />
      </div>

      <TestMcpPanel
        persistenceReady={persistenceReady}
        testStatus={state.testStatus}
        testError={state.testError}
        runMcpTest={runMcpTest}
      />

      {state.token && <StarterSkillsPanel />}

      <div className="mt-8 flex items-center justify-between gap-3 flex-wrap">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className="text-xs text-text-muted hover:text-text-dim px-2 py-1.5"
          >
            ← Admin key
          </button>
        ) : (
          <span />
        )}
        <a
          href={dashboardHref}
          className="inline-block px-5 py-2.5 rounded-lg font-semibold text-sm transition-colors bg-bg-soft hover:bg-bg-nav-hover text-text border border-border"
        >
          Open my dashboard →
        </a>
      </div>
    </section>
  );
}

// ── Panels ────────────────────────────────────────────────────────────

/**
 * "Take your brain to go": moving from another Doggybrain? The import runs
 * in the dashboard (Settings → Your data → Bring your brain), signed in by
 * the same link as "Open my dashboard".
 */
export function ImportBrainPanel({ href }: { href: string }) {
  return (
    <section
      aria-labelledby="import-brain-title"
      data-testid="import-brain"
      className="mb-6 rounded-lg border border-border bg-bg px-5 py-4 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="min-w-0">
        <h2 id="import-brain-title" className="text-sm font-semibold text-text">
          I already have a {PRODUCT.name}
        </h2>
        <p className="mt-0.5 text-xs text-text-dim leading-relaxed">
          Bring your brain: About you, skills, memory, notes, profiles and settings from your
          .dbrain file.
        </p>
      </div>
      <a
        href={href}
        className="inline-block px-4 py-2 rounded-lg font-semibold text-sm transition-colors bg-bg-soft hover:bg-bg-nav-hover text-text border border-border"
      >
        Import my brain →
      </a>
    </section>
  );
}

function readPending(): PendingAssistant | null {
  try {
    const raw = localStorage.getItem(PENDING_ASSISTANT_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<PendingAssistant>) : null;
    return v && typeof v.name === "string"
      ? { name: v.name, role: typeof v.role === "string" ? v.role : "" }
      : null;
  } catch {
    return null;
  }
}

/** "Name your assistant": the default profile's name and role. */
export function NameAssistantPanel() {
  const [name, setName] = useState(DEFAULT_PROFILE_NAME);
  const [role, setRole] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const p = readPending();
    if (p) {
      setName(p.name);
      setRole(p.role);
      setSaved(true);
    }
  }, []);
  const save = () => {
    try {
      localStorage.setItem(
        PENDING_ASSISTANT_KEY,
        JSON.stringify({ name: name.trim(), role: role.trim() })
      );
      setSaved(true);
    } catch {
      setSaved(false);
    }
  };
  const field =
    "mt-1 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-text focus-visible:outline-3 focus-visible:outline-accent";
  return (
    <section
      aria-labelledby="name-assistant-title"
      data-testid="name-assistant"
      className="mb-6 rounded-lg border border-border bg-bg px-5 py-4"
    >
      <h2 id="name-assistant-title" className="text-sm font-semibold text-text">
        Name your assistant
      </h2>
      <p className="mt-0.5 text-xs text-text-dim leading-relaxed">
        Your AI clients start on one profile, {DEFAULT_PROFILE_NAME}. Its name and role are what
        they call it; keep it or change it here, or later in Profiles.
      </p>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="assistant-name" className="block text-xs font-medium text-text-dim">
            Name
          </label>
          <input
            id="assistant-name"
            value={name}
            maxLength={60}
            onChange={(e) => {
              setName(e.target.value);
              setSaved(false);
            }}
            className={field}
          />
        </div>
        <div>
          <label htmlFor="assistant-role" className="block text-xs font-medium text-text-dim">
            Role (optional)
          </label>
          <input
            id="assistant-role"
            value={role}
            maxLength={80}
            placeholder="For example: runs my week"
            onChange={(e) => {
              setRole(e.target.value);
              setSaved(false);
            }}
            className={field}
          />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={!name.trim()}
          className="bg-bg-soft hover:bg-bg-nav-hover disabled:opacity-40 disabled:cursor-not-allowed text-text px-3 py-1.5 rounded-md text-xs font-semibold border border-border"
        >
          Save the name
        </button>
        {saved && (
          <p role="status" className="text-xs text-green">
            Saved. Your dashboard applies it when you open it.
          </p>
        )}
      </div>
    </section>
  );
}

function TestMcpPanel({
  persistenceReady,
  testStatus,
  testError,
  runMcpTest,
}: {
  persistenceReady: boolean;
  testStatus: "idle" | "testing" | "ok" | "fail";
  testError: string | null;
  runMcpTest: () => void;
}) {
  return (
    <div className="mb-6 rounded-lg border border-border bg-bg px-5 py-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <p className="text-xs font-semibold text-text-dim">Check the server (optional)</p>
          <p className="text-[11px] text-text-muted leading-relaxed">
            Makes one test call to your {PRODUCT.name} server from here.
          </p>
        </div>
        <button
          type="button"
          onClick={runMcpTest}
          disabled={!persistenceReady || testStatus === "testing"}
          className="bg-bg-soft hover:bg-bg-nav-hover disabled:opacity-40 disabled:cursor-not-allowed text-text px-3 py-1.5 rounded-md text-xs font-semibold border border-border"
        >
          {testStatus === "testing"
            ? "Checking…"
            : testStatus === "idle"
              ? "Run the check"
              : "Run it again"}
        </button>
      </div>
      {testStatus !== "idle" && testStatus !== "testing" && (
        <p
          role="status"
          className={`mt-2 text-xs ${testStatus === "ok" ? "text-green" : "text-red"}`}
        >
          {testStatus === "ok"
            ? "✓ Your server answered. Everything is in place."
            : `✗ The check failed: ${testError ?? "unknown error"}`}
        </p>
      )}
    </div>
  );
}

// ── Starter rituals ───────────────────────────────────────────────────

interface StarterSkill {
  id: string;
  name: string;
  title?: string;
  description: string;
  /** One benefit sentence for humans (catalog field). */
  summary?: string;
  /** What the user says to start it. */
  example?: string;
  icon: string;
  installed?: boolean;
}

function StarterSkillsPanel() {
  const [skills, setSkills] = useState<StarterSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [installed, setInstalled] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/welcome/starter-skills", { credentials: "include" });
        if (!res.ok) {
          if (!cancelled) setLoading(false);
          return;
        }
        const data = (await res.json()) as { skills: StarterSkill[] };
        if (!cancelled) {
          setSkills(data.skills || []);
          setInstalled(new Set((data.skills || []).filter((s) => s.installed).map((s) => s.id)));
          setLoading(false);
        }
      } catch {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const install = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      const res = await fetch("/api/welcome/starter-skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (data.ok) {
        setInstalled((s) => {
          const next = new Set(s);
          next.add(id);
          return next;
        });
      } else {
        setError(data.error || "Install failed");
      }
    } catch {
      setError("Network error");
    }
    setBusy(null);
  };

  if (loading) return null;
  if (skills.length === 0) return null;

  return (
    <details className="mb-6 rounded-lg border border-border bg-bg">
      <summary className="cursor-pointer px-5 py-3 text-sm font-semibold text-text-dim hover:text-text">
        Rituals (optional: Claude installs them with you)
      </summary>
      <div className="border-t border-border px-5 py-4">
        <p className="text-[11px] text-text-muted leading-relaxed mb-4">
          Ready-made routines your AI client runs when you say the phrase. Claude offers them during
          setup, or install them here now. You can change them anytime in your dashboard.
        </p>
        <ul className="space-y-2">
          {skills.map((s) => {
            const done = installed.has(s.id);
            return (
              <li
                key={s.id}
                className="flex items-start gap-3 rounded-md border border-border bg-bg-app p-3"
              >
                <span className="text-xl leading-none mt-0.5" aria-hidden>
                  {s.icon}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-text">{s.title ?? s.name}</p>
                  <p className="text-[11px] text-text-dim mt-0.5">{s.summary ?? s.description}</p>
                  {s.example && (
                    <p className="text-[11px] text-text-muted mt-1">
                      Say: <span className="text-accent-ink">&ldquo;{s.example}&rdquo;</span>
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => !done && install(s.id)}
                  disabled={done || busy === s.id}
                  className={`shrink-0 text-[11px] font-semibold px-3 py-1.5 rounded-md transition-colors ${
                    done
                      ? "bg-green-bg text-green cursor-default"
                      : "sig-button bg-accent hover:bg-[#ff7d45] text-on-accent font-display font-bold disabled:opacity-50"
                  }`}
                >
                  {done ? "Installed ✓" : busy === s.id ? "Installing…" : "Install"}
                </button>
              </li>
            );
          })}
        </ul>
        {error && (
          <p className="mt-3 text-[11px] text-red">
            {error}. You can also install rituals later from your dashboard (Skills).
          </p>
        )}
      </div>
    </details>
  );
}
