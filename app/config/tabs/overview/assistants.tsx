"use client";

/**
 * UX audit 2026-11 (U20, Chantier 3) — top of the Overview: one card per
 * client whose profile is Asks first, named with its profile when known
 * ("Captain · Railway bot", profiles v3). Is it alive, what did it do today, what does it
 * wait for from you, how much of today's budget is used. Without any
 * assistant, one sentence and the button that creates a chief of staff.
 */
import Link from "next/link";
import { formatRelativeTime } from "@/core/relative-time";
import { profileHref } from "../profile-editor/api";
import { StatusDot } from "../../../components/list-rows";
import { BUDGETS_GLOSSARY, budgetLabel } from "../../../components/glossary";
import { BUTTON } from "../../../components/buttons";
import {
  STATE_COPY,
  todayLine,
  waitingHref,
  waitingLine,
  waitingTotal,
  type AssistantSummary,
} from "./assistant-state";

export function AssistantsSection({
  assistants,
  failed,
  inboxAvailable,
  primary,
  onCreate,
  profileOf,
}: {
  /** A device's profile (its id may be "" when unknown), when known. */
  profileOf?: ((id: string) => { id: string; name: string } | null) | undefined;
  /** `null` while loading. */
  assistants: AssistantSummary[] | null;
  failed: boolean;
  /** The owner Inbox tab exists (GET /api/admin/inbox/summary answered). */
  inboxAvailable: boolean;
  /** The create button is this view's primary action. */
  primary: boolean;
  onCreate: () => void;
}) {
  return (
    <section aria-labelledby="assistants-title" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="assistants-title" className="text-[19px] font-bold tracking-[-0.02em] text-text">
            Your assistants
          </h2>
          <p className="text-sm text-text-dim mt-0.5">
            Assistants that work for you without supervision.
          </p>
        </div>
        {assistants && assistants.length > 0 && (
          <button type="button" onClick={onCreate} className={BUTTON.secondary}>
            + Chief of staff
          </button>
        )}
      </div>

      {failed ? (
        <p className="rounded-lg border border-border bg-bg-card p-4 text-sm text-text-dim">
          Could not load your assistants. Reload the page to try again.
        </p>
      ) : assistants === null ? (
        <p
          className="rounded-lg border border-border bg-bg-card p-4 text-sm text-text-muted"
          aria-busy="true"
        >
          Loading…
        </p>
      ) : assistants.length === 0 ? (
        <div
          data-testid="assistants-empty"
          className="flex flex-col gap-3 rounded-lg border border-dashed border-border bg-bg-card p-5 sm:flex-row sm:items-center"
        >
          <p className="flex-1 text-sm text-text-dim">
            No assistant yet. A chief of staff reads your mail, calendar and notes, and prepares
            what you approve here.
          </p>
          <button
            type="button"
            onClick={onCreate}
            className={primary ? BUTTON.primary : BUTTON.secondary}
          >
            Create a chief of staff
          </button>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {assistants.map((a) => (
            <AssistantCard
              key={a.id}
              assistant={a}
              inboxAvailable={inboxAvailable}
              profile={profileOf?.(a.id) ?? null}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function AssistantCard({
  assistant: a,
  inboxAvailable,
  profile,
}: {
  assistant: AssistantSummary;
  inboxAvailable: boolean;
  profile: { id: string; name: string } | null;
}) {
  const state = STATE_COPY[a.state];
  const waiting = waitingTotal(a);
  const titleId = `assistant-${a.id}-name`;
  return (
    <li
      aria-labelledby={titleId}
      data-testid="assistant-card"
      data-state={a.state}
      className="rounded-lg border border-border bg-bg-card p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={titleId} className="text-[17px] font-bold tracking-[-0.015em] text-text truncate">
            {profile ? `${profile.name} · ${a.name}` : a.name}
          </h3>
          <p className="text-xs text-text-muted" data-testid="assistant-last-call">
            {a.lastCallAt ? `Last call ${formatRelativeTime(a.lastCallAt)}` : "Not connected yet"}
          </p>
          {profile && (
            <p className="text-xs text-text-dim" data-testid="assistant-profile">
              Uses the profile{" "}
              {profile.id ? (
                <Link
                  href={profileHref(profile.id)}
                  className="font-medium text-accent-ink underline underline-offset-2 hover:no-underline"
                >
                  {profile.name}
                </Link>
              ) : (
                <span className="font-medium text-text">{profile.name}</span>
              )}
            </p>
          )}
        </div>
        <StatusDot tone={state.tone} label={state.label} />
      </div>

      <div>
        <p className="text-xs font-medium text-text-dim">Today</p>
        <p className="text-sm text-text tabular-nums">{todayLine(a.today)}</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p
          className={`text-sm tabular-nums ${waiting > 0 ? "font-medium text-text" : "text-text-dim"}`}
        >
          {waitingLine(a)}
        </p>
        {waiting > 0 && (
          <a href={waitingHref(a, inboxAvailable)} className={BUTTON.link}>
            {inboxAvailable ? "Open Inbox →" : "Review →"}
          </a>
        )}
      </div>

      {a.budget.length > 0 && (
        <div>
          <p className="text-xs font-medium text-text-dim mb-1">Today&apos;s budget (UTC)</p>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            {a.budget.map((b) => (
              <BudgetMeter key={b.kind} {...b} />
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

function BudgetMeter({
  kind,
  used,
  limit,
}: {
  kind: string;
  used: number | null;
  limit: number | null;
}) {
  const pct = used !== null && limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const label = budgetLabel(kind);
  return (
    <li title={BUDGETS_GLOSSARY[kind]?.description} data-budget={kind}>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate text-text-muted">{label}</span>
        <span className="tabular-nums text-text">
          {used === null ? "?" : used}
          {limit !== null ? `/${limit}` : ""}
        </span>
      </div>
      <div
        className="mt-0.5 h-1 rounded-full bg-bg-soft"
        role="meter"
        aria-label={`${label} used today`}
        aria-valuemin={0}
        aria-valuemax={limit ?? 0}
        aria-valuenow={used ?? 0}
      >
        <div
          className={`h-1 rounded-full ${pct >= 90 ? "bg-red" : pct >= 75 ? "bg-amber-primary" : "bg-accent"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </li>
  );
}
