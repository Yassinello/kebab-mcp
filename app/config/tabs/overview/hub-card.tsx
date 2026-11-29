"use client";

import { useEffect, useState } from "react";
import { formatRelativeTime } from "@/core/relative-time";
import { overviewDeviceName } from "@/core/device-label";
import { ConnectClaudeCard } from "../../../components/connect-claude-card";
import { BUTTON } from "../../../components/buttons";
import {
  LINKS,
  chiefOfStaffSteps,
  formatBytes,
  gettingStartedSteps,
  hasConnectedClient,
  nextAction,
  parseHub,
  type BrainChange,
  type ChiefOfStaffStep,
  type HubData,
  type HubStep,
} from "./hub-state";

const DISMISS_KEY = "kebab.overview.gettingStartedDismissed";
const COLLAPSE_KEY = "kebab.overview.gettingStartedCollapsed";

/**
 * 2026-11 audit (C1.1) — the Overview's brain part: the admin-key warning,
 * the "Your Kebab House" card (profile, facts, skills, notes, clients, what
 * changed this week and who changed it, one next action) and the "Getting
 * started" checklist. Until an AI client has connected, the "Connect
 * Claude" card (shared with /welcome) leads.
 *
 * UX audit 2026-11 (U20): the checklist has two parts, the brain then the
 * chief of staff (shown when the Overview passes `assistants`), and folds.
 */
export function HubSection({
  mcpUrl,
  assistants,
  onCreateAssistant,
  onLoad,
}: {
  mcpUrl?: string;
  /** What the Overview knows about the assistants; absent = not shown. */
  assistants?: { count: number; called: boolean } | undefined;
  onCreateAssistant?: (() => void) | undefined;
  onLoad?: ((hub: HubData) => void) | undefined;
} = {}) {
  const [hub, setHub] = useState<HubData | null>(null);
  const [failed, setFailed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [markError, setMarkError] = useState(false);
  const endpoint =
    mcpUrl ?? (typeof window !== "undefined" ? `${window.location.origin}/api/mcp` : "/api/mcp");

  // "I did it" on the Kebab House skill step (nothing can detect an upload in Claude).
  const markSkillAdded = async () => {
    setMarkError(false);
    try {
      const res = await fetch("/api/config/hub", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mark: "kebab-skill" }),
      });
      const d = (await res.json()) as { ok?: boolean; kebabSkillAddedAt?: string };
      if (!res.ok || !d.ok) throw new Error(String(res.status));
      const at = d.kebabSkillAddedAt ?? new Date().toISOString();
      setHub((h) => (h ? { ...h, kebabSkillAddedAt: at } : h));
    } catch {
      setMarkError(true);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetch("/api/config/hub", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: unknown) => {
        if (cancelled) return;
        const parsed = parseHub(d);
        setHub(parsed);
        onLoad?.(parsed);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    try {
      setDismissed(localStorage.getItem(DISMISS_KEY) === "1");
      setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "1");
    } catch {
      // localStorage unavailable — checklist stays visible
    }
    return () => {
      cancelled = true;
    };
    // onLoad is a notification: the hub is loaded once per mount.
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
      } catch {
        // localStorage unavailable — folded for this visit only
      }
      return !c;
    });
  };

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // localStorage unavailable — hidden for this visit only
    }
  };

  if (failed) {
    return (
      <section className="border border-border rounded-lg bg-bg-card p-5">
        <h2 className="text-base font-semibold">Your Kebab House</h2>
        <p className="text-sm text-text-dim mt-1">
          Could not load the state of your hub. Reload the page to try again.
        </p>
      </section>
    );
  }
  if (!hub) {
    return (
      <section className="border border-border rounded-lg bg-bg-card p-5" aria-busy="true">
        <h2 className="text-base font-semibold">Your Kebab House</h2>
        <p className="text-sm text-text-muted mt-1">Loading…</p>
      </section>
    );
  }

  const steps = gettingStartedSteps(hub);
  const cosSteps = assistants ? chiefOfStaffSteps(assistants) : [];
  const brainDone = steps.every((s) => s.done);
  const allDone = brainDone && cosSteps.every((s) => s.done);
  const action = nextAction(hub);
  // One primary button per view: the brain's next step while one is open,
  // else the chief of staff (in the assistants section) leads.
  const actionCls = !brainDone || hub.adminKeyUsedAt ? BUTTON.primary : BUTTON.secondary;

  return (
    <div className="space-y-6">
      {hub.adminKeyUsedAt && <AdminKeyWarning at={hub.adminKeyUsedAt} />}

      {!hasConnectedClient(hub) && (
        <ConnectClaudeCard mcpUrl={endpoint} tone="light" skillHref={LINKS.kebabSkill} />
      )}

      <section
        className="border border-border rounded-lg bg-bg-card p-5"
        aria-labelledby="hub-title"
      >
        <div className="flex flex-col sm:flex-row sm:items-start gap-3 sm:gap-6 mb-4">
          <div className="flex-1">
            <h2 id="hub-title" className="text-base font-semibold">
              Your Kebab House
            </h2>
            <p className="text-sm text-text-dim mt-0.5">
              Your brain: what every AI client and assistant knows about you.{" "}
              {action.copy ? `${action.label} in Claude. ` : ""}
              {action.why}
            </p>
          </div>
          {action.href ? (
            <a href={action.href} className={`self-start shrink-0 ${actionCls}`}>
              {action.label}
            </a>
          ) : action.copy ? (
            <CopyPhrase value={action.copy} className={`self-start shrink-0 ${actionCls}`} />
          ) : null}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <ProfileTile hub={hub} />
          <Tile
            title="Facts"
            href={LINKS.memory}
            value={hub.facts ? String(hub.facts.count) : "—"}
            detail={
              hub.facts
                ? hub.facts.count === 0
                  ? "None saved yet"
                  : "in your memory"
                : "Unavailable"
            }
            week={hub.week?.facts}
          />
          <Tile
            title="Skills"
            href={LINKS.skills}
            value={hub.skills ? String(hub.skills.count) : "—"}
            detail={
              hub.skills
                ? `${hub.skills.rituals.installed} of ${hub.skills.rituals.total} rituals installed`
                : "Unavailable"
            }
            week={hub.week?.skills}
          />
          <Tile
            title="Notes"
            href={LINKS.memory}
            value={hub.notes ? String(hub.notes.count) : "—"}
            detail={
              hub.notes
                ? hub.notes.count === 0
                  ? "Nothing saved yet"
                  : "in your memory"
                : "Memory unavailable"
            }
            week={hub.week?.notes}
          />
          <ClientsTile hub={hub} />
        </div>
      </section>

      {!allDone && !dismissed && (
        <section
          className="border border-border rounded-lg bg-bg-card p-5"
          aria-labelledby="gs-title"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 id="gs-title" className="text-base font-semibold">
              <button
                type="button"
                onClick={toggleCollapsed}
                aria-expanded={!collapsed}
                aria-controls="gs-steps"
                className="inline-flex items-center gap-2 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <span
                  aria-hidden="true"
                  className={`inline-block text-xs text-text-muted transition-transform ${collapsed ? "" : "rotate-90"}`}
                >
                  ▶
                </span>
                Getting started
              </button>
            </h2>
            <span className="flex items-center gap-3">
              <span className="text-xs text-text-muted tabular-nums">
                {[...steps, ...cosSteps].filter((s) => s.done).length} of{" "}
                {steps.length + cosSteps.length} done
              </span>
              <button
                type="button"
                onClick={dismiss}
                className="text-xs text-text-dim hover:text-text underline rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Hide this list
              </button>
            </span>
          </div>
          <div id="gs-steps" hidden={collapsed} className="mt-4 space-y-5">
            <div>
              {cosSteps.length > 0 && (
                <h3 className="text-sm font-semibold text-text mb-2">1. Your brain</h3>
              )}
              <ol className="space-y-3">
                {steps.map((s) => (
                  <ChecklistItem key={s.id} step={s} onMark={markSkillAdded} />
                ))}
              </ol>
            </div>
            {cosSteps.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-text mb-2">2. Your chief of staff</h3>
                <ol className="space-y-3">
                  {cosSteps.map((s) => (
                    <CosItem key={s.id} step={s} onCreate={onCreateAssistant} />
                  ))}
                </ol>
              </div>
            )}
          </div>
          {markError && (
            <p role="alert" className="text-xs text-red mt-3">
              Could not save that. Try again.
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function CosItem({
  step: s,
  onCreate,
}: {
  step: ChiefOfStaffStep;
  onCreate?: (() => void) | undefined;
}) {
  return (
    <li data-step={s.id} className="flex items-start gap-3">
      <span
        aria-hidden="true"
        className={`mt-0.5 w-5 h-5 shrink-0 rounded-full border flex items-center justify-center text-[11px] ${
          s.done ? "bg-green-bg border-green text-green" : "border-border text-text-muted"
        }`}
      >
        {s.done ? "✓" : ""}
      </span>
      <div className="flex-1 min-w-0">
        {s.done ? (
          <p className="text-sm text-text-dim line-through">{s.label}</p>
        ) : s.create && onCreate ? (
          <button type="button" onClick={onCreate} className={BUTTON.link}>
            {s.label}
          </button>
        ) : s.href ? (
          <a href={s.href} target="_blank" rel="noopener noreferrer" className={BUTTON.link}>
            {s.label} ↗
          </a>
        ) : (
          <p className="text-sm font-medium text-text">{s.label}</p>
        )}
        <p className="text-xs text-text-muted">
          <span className="sr-only">{s.done ? "Done. " : "To do. "}</span>
          {s.hint}
        </p>
      </div>
    </li>
  );
}

function ChecklistItem({ step: s, onMark }: { step: HubStep; onMark: () => void }) {
  return (
    <li data-step={s.id} className="flex items-start gap-3">
      <span
        aria-hidden="true"
        className={`mt-0.5 w-5 h-5 shrink-0 rounded-full border flex items-center justify-center text-[11px] ${
          s.done ? "bg-green-bg border-green text-green" : "border-border text-text-muted"
        }`}
      >
        {s.done ? "✓" : ""}
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {s.done || !s.href ? (
            <p
              className={`text-sm ${s.done ? "text-text-dim line-through" : "font-medium text-text"}`}
            >
              {s.label}
            </p>
          ) : (
            <a href={s.href} className="text-sm font-medium text-accent hover:underline">
              {s.label}
            </a>
          )}
          {!s.done && s.copy && (
            <CopyPhrase
              value={s.copy}
              className="text-xs text-accent font-medium px-2 py-0.5 border border-accent/30 rounded-md hover:bg-accent/10"
            />
          )}
          {!s.done && s.manual && (
            <button
              type="button"
              onClick={onMark}
              className="text-xs text-text-dim hover:text-text underline"
            >
              I did it
            </button>
          )}
        </div>
        <p className="text-xs text-text-muted">
          <span className="sr-only">{s.done ? "Done. " : "To do. "}</span>
          {s.hint}
        </p>
      </div>
    </li>
  );
}

/** Copies the setup phrase; it is said in the AI client, not done here. */
function CopyPhrase({ value, className }: { value: string; className: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        // fire-and-forget OK: clipboard copy in a click handler; failures are caught below
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(value))
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => {
            // Clipboard unavailable: the phrase is on screen to type.
          });
      }}
      className={className}
    >
      {copied ? "Copied ✓" : "Copy the phrase"}
    </button>
  );
}

function AdminKeyWarning({ at }: { at: string }) {
  return (
    <div role="alert" className="border border-orange/40 bg-orange-bg rounded-lg p-4">
      <p className="text-sm font-semibold text-orange-dark">
        An AI client uses your admin key. Give it its own device token (Devices → Add device), so it
        cannot approve its own messages.
      </p>
      <p className="text-xs text-text-dim mt-1">
        Last seen {formatRelativeTime(at)}.{" "}
        <a href={LINKS.devices} className="text-accent font-medium hover:underline">
          Open Devices
        </a>
      </p>
    </div>
  );
}

/** "This week: +3 by Chief of staff" — what changed and who changed it. */
function weekLine(w: BrainChange | undefined, verb: "added" | "updated"): string | null {
  if (!w || w.count === 0) return null;
  const what = verb === "added" ? `+${w.count}` : "updated";
  return `This week: ${what}${w.by.length ? ` by ${w.by.join(", ")}` : ""}`;
}

function Tile({
  title,
  href,
  value,
  detail,
  week,
  weekVerb = "added",
}: {
  title: string;
  href: string;
  value: string;
  detail: string;
  week?: BrainChange | undefined;
  weekVerb?: "added" | "updated";
}) {
  const line = weekLine(week, weekVerb);
  return (
    <a
      href={href}
      className="block border border-border rounded-lg p-4 hover:bg-bg-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <p className="text-xs font-medium text-text-dim">{title}</p>
      <p className="text-xl font-semibold text-text mt-1 tabular-nums">{value}</p>
      <p className="text-xs text-text-muted mt-0.5">{detail}</p>
      {line && <p className="text-xs text-text mt-1.5">{line}</p>}
    </a>
  );
}

function ProfileTile({ hub }: { hub: HubData }) {
  const p = hub.profile;
  let value = "—";
  let detail = "Unavailable";
  if (p) {
    if (p.mode === "vault") {
      value = "In your notes";
      detail = "Your profile is a note in your memory";
    } else if (!p.filled) {
      value = "Empty";
      detail = "Say “Set up my Kebab House” in your AI client";
    } else {
      value = "Filled";
      const when = p.updatedAt ? `updated ${formatRelativeTime(p.updatedAt)}` : "";
      const by = p.by ? ` by ${overviewDeviceName(p.by, "")}` : "";
      detail = [formatBytes(p.bytes), when ? `${when}${by}` : ""].filter(Boolean).join(" · ");
    }
  }
  return (
    <Tile
      title="Profile"
      href={LINKS.profile}
      value={value}
      detail={detail}
      week={hub.week?.profile}
      weekVerb="updated"
    />
  );
}

function ClientsTile({ hub }: { hub: HubData }) {
  const c = hub.clients;
  if (!c) {
    return <Tile title="AI clients" href={LINKS.devices} value="—" detail="Unavailable" />;
  }
  const parts = [
    `${c.devices} device ${c.devices === 1 ? "key" : "keys"}`,
    `${c.oauth} signed-in ${c.oauth === 1 ? "app" : "apps"}`,
  ];
  const last = c.lastActivity ? `last active ${formatRelativeTime(c.lastActivity)}` : null;
  return (
    <Tile
      title="AI clients"
      href={LINKS.devices}
      value={`${c.connected} connected`}
      detail={[parts.join(", "), last].filter(Boolean).join(" · ")}
    />
  );
}
