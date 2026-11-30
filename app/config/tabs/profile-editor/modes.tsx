"use client";

import { useId } from "react";
import { MODES, type ProfileMode } from "./api";
import { LeashIcon, LEASH_NAMES } from "../../../components/leash-icon";

/**
 * The four modes (spec §1.3) as cards of the same rank: a native radio
 * group, so arrow keys and screen readers work as usual.
 */
export function ModeCards({
  value,
  onChange,
  legend,
  legendHidden = false,
  disabled = false,
}: {
  value: ProfileMode | null;
  onChange: (mode: ProfileMode) => void;
  legend: string;
  legendHidden?: boolean;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className={legendHidden ? "sr-only" : "text-sm font-medium text-text mb-2"}>
        {legend}
      </legend>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {MODES.map((m) => {
          const checked = value === m.id;
          const hintId = `${name}-${m.id}-hint`;
          return (
            <label
              key={m.id}
              data-mode={m.id}
              className={`grid cursor-pointer grid-cols-[20px_52px_minmax(0,1fr)] items-start gap-x-3 gap-y-0.5 rounded-[13px] transition-colors has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                checked
                  ? "border-2 border-text bg-accent-soft px-[15px] py-[13px]"
                  : "border border-border bg-bg px-4 py-3.5 hover:bg-bg-soft"
              }`}
            >
              <input
                type="radio"
                name={name}
                value={m.id}
                checked={checked}
                onChange={() => onChange(m.id)}
                aria-describedby={hintId}
                className="mt-1 h-[17px] w-[17px] accent-[var(--color-accent)]"
              />
              <LeashIcon mode={m.id} className="-mt-0.5" />
              <span className="min-w-0">
                <span className="font-display text-base font-bold text-text">{m.label}</span>
                <span className="ml-1.5 text-xs font-semibold tracking-[0.01em] text-text-muted">
                  {LEASH_NAMES[m.id]}
                </span>
                <span
                  id={hintId}
                  className={`mt-0.5 block text-[13px] ${checked ? "text-text" : "text-text-muted"}`}
                >
                  {m.subtitle}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Spec §1.5 rule 3: KEBAB_APPROVAL_MODE=confirm makes Needs approval impossible. */
export function ConfirmModeBanner() {
  return (
    <div
      role="note"
      data-testid="confirm-mode-banner"
      className="mb-6 rounded-lg border border-amber-primary/40 bg-amber-soft px-4 py-3 text-sm text-text"
    >
      <p className="font-medium">Needs approval does not work on this hub.</p>
      <p className="mt-0.5 text-text-dim">
        Your hub approves sends inside the AI chat (the setting{" "}
        <code className="font-mono">KEBAB_APPROVAL_MODE</code> is “confirm”), so a tool set to Needs
        approval is refused. Use Always allow or Blocked, or remove that setting to approve from
        your Inbox.
      </p>
    </div>
  );
}
