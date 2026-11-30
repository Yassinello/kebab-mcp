"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { BUTTON } from "../../../components/buttons";
import { clientDisplayName, toolDisplayTitle, type ClientChange, type DiffResult } from "./api";

export const DANGER =
  "inline-flex items-center justify-center gap-1.5 rounded-md border border-red/40 bg-red-bg px-4 py-2 text-sm font-medium text-red hover:bg-red/10 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * A small modal: title, body, Cancel + one confirm button. Focus goes to
 * Cancel (the safe choice); Escape cancels.
 */
export function Dialog({
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
  busy = false,
  danger = false,
  confirmDisabled = false,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  /** Without it the dialog only has a Close button. */
  confirmLabel?: string | undefined;
  onConfirm?: (() => void) | undefined;
  onCancel: () => void;
  busy?: boolean;
  danger?: boolean;
  confirmDisabled?: boolean;
  wide?: boolean;
}) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`w-full ${wide ? "max-w-xl" : "max-w-md"} max-h-[90dvh] overflow-auto rounded-xl border border-border bg-bg p-5 shadow-xl`}
      >
        <h2 id={titleId} className="text-[19px] font-bold tracking-[-0.02em] text-text break-words">
          {title}
        </h2>
        <div className="mt-2 space-y-3 text-sm text-text-dim">{children}</div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" className={BUTTON.secondary} onClick={onCancel}>
            {confirmLabel ? "Cancel" : "Close"}
          </button>
          {confirmLabel && onConfirm && (
            <button
              type="button"
              className={danger ? DANGER : BUTTON.primary}
              disabled={busy || confirmDisabled}
              onClick={onConfirm}
            >
              {busy ? "Saving…" : confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** How a change reads for the owner, by the state it goes to. */
const CHANGE_GROUPS: readonly { to: ClientChange["to"]; label: string }[] = [
  { to: "approval", label: "Will ask you first:" },
  { to: "blocked", label: "Can no longer:" },
  { to: "allow", label: "Can now:" },
];

/** What each client gains and loses, for a confirmation, grouped by where each tool goes. */
export function DiffSummary({
  diff,
  titles,
}: {
  diff: DiffResult;
  /** tool name → its title in the grid, when known. */
  titles?: ReadonlyMap<string, string> | undefined;
}) {
  const affected = diff.clients.filter((c) => c.changes.length > 0);
  if (affected.length === 0) {
    return <p>No client changes what it can do.</p>;
  }
  return (
    <ul className="space-y-3" aria-label="What changes for your clients" data-testid="diff-summary">
      {affected.map(({ client, changes }) => (
        <li key={client.id} className="rounded-lg border border-border px-3 py-2">
          <p className="font-medium text-text break-words">{clientDisplayName(client)}</p>
          <div className="mt-1 space-y-1.5 text-[13px]">
            {CHANGE_GROUPS.map(({ to, label }) => {
              const these = changes.filter((ch) => ch.to === to);
              if (these.length === 0) return null;
              return (
                <div key={to} data-change={to}>
                  <p className="font-medium text-text">{label}</p>
                  <ul className="list-disc space-y-0.5 pl-5">
                    {these.map((ch) => (
                      <li key={ch.tool} className="break-words">
                        {titles?.get(ch.tool) ?? toolDisplayTitle({ name: ch.tool })}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </li>
      ))}
    </ul>
  );
}
