"use client";

/**
 * Redesign 2026-11 — the Overview's welcome cards, with César:
 *   - "Connect your first AI client": only while no client has ever
 *     connected (hub-state.ts `neverConnected`);
 *   - the cheer right after the first connection (happy), once: it goes
 *     away for good when dismissed (per browser).
 */
import { useEffect, useState } from "react";
import { Cesar } from "../../../components/cesar";
import { BUTTON } from "../../../components/buttons";
import { CONNECT_CLIENT_HREF } from "../../tab-aliases";

export function ConnectFirstClientCard({ primary = true }: { primary?: boolean }) {
  return (
    <section
      aria-labelledby="first-client-title"
      data-testid="connect-first-client"
      className="grid grid-cols-[72px_minmax(0,1fr)] items-center gap-x-4 gap-y-3 rounded-lg border border-border bg-bg-card py-4 pl-2.5 pr-5 sm:grid-cols-[120px_minmax(0,1fr)_auto]"
    >
      <Cesar pose="fetch" size={120} className="h-auto w-[72px] sm:w-[120px]" />
      <div className="min-w-0">
        <h2 id="first-client-title" className="text-lg font-bold tracking-[-0.02em]">
          Connect your first AI client
        </h2>
        <p className="mt-0.5 text-sm text-text-muted">
          Add Doggybrain to Claude, ChatGPT, Cursor or another AI app. It then reads your profile,
          your notes and your skills, wherever you work.
        </p>
      </div>
      <a
        href={CONNECT_CLIENT_HREF}
        className={`${primary ? BUTTON.primary : BUTTON.secondary} col-start-2 justify-self-start sm:col-start-auto`}
      >
        Connect an AI client
      </a>
    </section>
  );
}

const CHEER_KEY = "doggybrain-first-client-cheered";

export function FirstClientCheer({ client }: { client: string }) {
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    try {
      setHidden(localStorage.getItem(CHEER_KEY) === "1");
    } catch {
      // silent-swallow-ok: storage blocked — the cheer shows for this visit.
      setHidden(false);
    }
  }, []);
  if (hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(CHEER_KEY, "1");
    } catch {
      // silent-swallow-ok: storage blocked — hidden for this visit only.
    }
  };
  return (
    <section
      aria-labelledby="cheer-title"
      data-testid="first-client-cheer"
      className="grid grid-cols-[72px_minmax(0,1fr)] items-center gap-x-[18px] gap-y-3 rounded-lg bg-accent-soft py-3 pl-2.5 pr-[18px] sm:grid-cols-[96px_minmax(0,1fr)_auto]"
    >
      <Cesar pose="happy" size={96} className="h-auto w-[72px] sm:w-[96px]" />
      <div className="min-w-0">
        <h2 id="cheer-title" className="text-lg font-bold tracking-[-0.02em]">
          {client} is connected. First fetch done.
        </h2>
        <p className="mt-0.5 text-sm text-text-dim">
          Connect a second client and your notes follow you there too.
        </p>
      </div>
      <div className="col-start-2 flex flex-wrap gap-2 sm:col-start-auto">
        <a href={CONNECT_CLIENT_HREF} className={BUTTON.secondary}>
          Connect another client
        </a>
        <button type="button" onClick={dismiss} className={BUTTON.secondary}>
          Got it
        </button>
      </div>
    </section>
  );
}
