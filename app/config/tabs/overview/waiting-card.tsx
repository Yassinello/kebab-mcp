"use client";

/**
 * Redesign 2026-11 — the Overview's first card: what waits for the owner's
 * OK (outgoing actions to approve, proposed changes), from
 * GET /api/admin/inbox/summary. César is always there: sitting when
 * something waits (the card is in the signature style and "Open Inbox" is
 * the screen's primary button), asleep when nothing does.
 */
import { useEffect, useState } from "react";
import { Cesar } from "../../../components/cesar";
import { BUTTON } from "../../../components/buttons";
import { OutlineIcon } from "../../../components/outline-icon";

interface Summary {
  approvals: number;
  proposals: number;
  total: number;
}

const INBOX_HREF = "/config?tab=inbox";
/** Fired by the Inbox after a decision (app/config/tabs/inbox.tsx). */
const INBOX_CHANGED_EVENT = "kebab:inbox-changed";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function WaitingCard({
  onCount,
}: {
  /** How many things wait (to hand the screen's primary button to this card). */
  onCount?: ((total: number) => void) | undefined;
} = {}) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/admin/inbox/summary", { credentials: "include" });
        if (!res.ok) throw new Error(String(res.status));
        const b = (await res.json()) as Partial<Summary>;
        if (cancelled) return;
        const approvals = typeof b.approvals === "number" ? b.approvals : 0;
        const proposals = typeof b.proposals === "number" ? b.proposals : 0;
        setSummary({
          approvals,
          proposals,
          total: typeof b.total === "number" ? b.total : approvals + proposals,
        });
        setFailed(false);
        onCount?.(typeof b.total === "number" ? b.total : approvals + proposals);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    // fire-and-forget OK: load() reports through state
    void load();
    const onChange = () => void load();
    window.addEventListener(INBOX_CHANGED_EVENT, onChange);
    window.addEventListener("focus", onChange);
    return () => {
      cancelled = true;
      window.removeEventListener(INBOX_CHANGED_EVENT, onChange);
      window.removeEventListener("focus", onChange);
    };
    // onCount is a notification; the card loads once per mount.
  }, []);

  if (summary && summary.total > 0) {
    return (
      <section
        aria-labelledby="waiting-title"
        data-testid="waiting-card"
        className="sig-card grid grid-cols-[84px_minmax(0,1fr)] items-center gap-x-4 gap-y-2 py-4 pl-2.5 pr-4 sm:grid-cols-[148px_minmax(0,1fr)] sm:gap-x-[22px] sm:py-5 sm:pl-4 sm:pr-[22px]"
      >
        <Cesar pose="sit" size={148} className="mb-[-6px] h-auto w-[84px] self-end sm:w-[148px]" />
        <div className="min-w-0">
          <h2
            id="waiting-title"
            className="text-xl font-extrabold leading-tight tracking-[-0.03em] sm:text-2xl"
          >
            <span className="num text-accent-ink">{summary.total}</span>{" "}
            {summary.total === 1 ? "thing waits" : "things wait"} for your OK
          </h2>
          <ul className="my-3 grid gap-2 text-sm">
            {summary.approvals > 0 && (
              <li className="flex flex-wrap items-baseline gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-bg px-2.5 text-xs font-semibold leading-[18px] text-orange">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />
                  Needs approval
                </span>
                <strong className="font-semibold">
                  {plural(summary.approvals, "action to approve", "actions to approve")}
                </strong>
              </li>
            )}
            {summary.proposals > 0 && (
              <li className="flex flex-wrap items-baseline gap-2.5">
                <span className="rounded-full bg-bg-soft px-2.5 text-xs font-semibold leading-[18px] text-text">
                  Proposal
                </span>
                <strong className="font-semibold">
                  {plural(summary.proposals, "proposed change", "proposed changes")}
                </strong>
              </li>
            )}
          </ul>
          <div className="flex flex-wrap items-center gap-2.5">
            <a href={INBOX_HREF} className={BUTTON.primary}>
              Open Inbox
              <OutlineIcon name="arrow-right" size={16} />
            </a>
            <span className="text-[13px] text-text-muted">He stays put until you decide.</span>
          </div>
        </div>
      </section>
    );
  }

  // Nothing waits, still loading, or the count is unavailable: a calm card.
  const pose = failed ? "puzzled" : summary ? "sleep" : "walk";
  return (
    <section
      aria-labelledby="waiting-title"
      data-testid="waiting-card"
      aria-busy={!summary && !failed ? true : undefined}
      className="flex items-center gap-4 rounded-lg border border-border bg-bg-card py-3 pl-2.5 pr-5"
    >
      <Cesar
        pose={pose}
        size={96}
        animated={pose === "walk"}
        className="h-auto w-[72px] sm:w-[96px]"
      />
      <div className="min-w-0 flex-1">
        <h2 id="waiting-title" className="text-lg font-bold tracking-[-0.02em]">
          {failed
            ? "Could not check your Inbox"
            : summary
              ? "Nothing waiting. Good boy."
              : "Checking your Inbox…"}
        </h2>
        <p className="mt-0.5 text-sm text-text-muted">
          {failed
            ? "Open it to see what your assistants are waiting for."
            : "When an assistant needs your OK, it shows up here."}
        </p>
      </div>
      <a href={INBOX_HREF} className={`${BUTTON.secondary} hidden sm:inline-flex`}>
        Open Inbox
      </a>
    </section>
  );
}
