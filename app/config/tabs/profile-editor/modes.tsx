"use client";

import { useId } from "react";
import { MODES, type ProfileMode } from "./api";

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
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {MODES.map((m) => {
          const checked = value === m.id;
          const hintId = `${name}-${m.id}-hint`;
          return (
            <label
              key={m.id}
              className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-2.5 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                checked ? "border-accent bg-accent/5" : "border-border bg-bg hover:bg-bg-muted"
              }`}
            >
              <input
                type="radio"
                name={name}
                value={m.id}
                checked={checked}
                onChange={() => onChange(m.id)}
                aria-describedby={hintId}
                className="mt-1 accent-[var(--color-accent)]"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-text">{m.label}</span>
                <span id={hintId} className="block text-xs text-text-dim mt-0.5">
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
