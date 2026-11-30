"use client";

import { useEffect, useId, useRef, useState } from "react";
import { OutlineIcon } from "../../../components/outline-icon";
import { STATES, stateLabel, type ToolRule } from "./api";

const TONE: Record<ToolRule, string> = {
  allow: "bg-green",
  approval: "bg-amber-primary",
  blocked: "bg-red",
};

export function StateDot({ state }: { state: ToolRule }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${TONE[state]}`}
    />
  );
}

/**
 * The state menu of a tool or a group, as in Claude's permission menus: a
 * button that shows the state, and a small panel of three radios, each with
 * its one-line explanation. Native radios: arrow keys move, Enter or a click
 * picks and closes (arrow keys pick without closing); Escape closes and gives focus back to the button.
 */
export function StatePicker({
  value,
  onChange,
  label,
  noApproval = false,
  unavailable = {},
  compact = false,
}: {
  /** null = the tools under it are mixed (group picker). */
  value: ToolRule | null;
  onChange: (next: ToolRule) => void;
  /** Accessible name, e.g. "Permission for Send an email". */
  label: string;
  /** Needs approval cannot be used (confirm mode). */
  noApproval?: boolean;
  /** States that cannot be picked here, each with the reason shown under it. */
  unavailable?: Partial<Record<ToolRule, string>>;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const name = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const panel = document.getElementById(panelId);
    const target =
      panel?.querySelector<HTMLInputElement>("input:checked:not(:disabled)") ??
      panel?.querySelector<HTMLInputElement>("input:not(:disabled)");
    target?.focus();
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, panelId]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const pick = (s: ToolRule) => {
    if (s !== value) onChange(s);
    close();
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`${label}: ${value ? stateLabel(value) : "Mixed"}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 ${
          compact ? "py-1 text-xs" : "py-1.5 text-[13px]"
        } font-medium text-text hover:bg-bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}
      >
        {value ? <StateDot state={value} /> : null}
        <span className="whitespace-nowrap">{value ? stateLabel(value) : "Mixed"}</span>
        <OutlineIcon name="chevron-down" size={14} />
      </button>
      {open && (
        <div
          id={panelId}
          className="absolute right-0 z-30 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-bg p-1 shadow-lg"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            }
          }}
        >
          <fieldset>
            <legend className="sr-only">{label}</legend>
            {STATES.map((s) => {
              const reason =
                unavailable[s.id] ??
                (s.id === "approval" && noApproval
                  ? "Not available on this hub (confirm mode)"
                  : undefined);
              const disabled = reason !== undefined;
              const hint = reason ?? s.hint;
              return (
                <label
                  key={s.id}
                  className={`flex gap-2.5 rounded-md px-2.5 py-2 ${
                    disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer hover:bg-bg-muted"
                  } has-[:focus-visible]:bg-bg-muted`}
                >
                  <input
                    type="radio"
                    name={name}
                    value={s.id}
                    checked={value === s.id}
                    disabled={disabled}
                    onChange={() => onChange(s.id)}
                    onClick={(e) => {
                      // A pointer click picks and closes; arrow keys only move.
                      if (e.detail > 0) close();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        pick(s.id);
                      }
                    }}
                    className="mt-1 accent-[var(--color-accent)]"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium text-text">
                      <StateDot state={s.id} />
                      {s.label}
                    </span>
                    <span className="block text-xs text-text-dim">{hint}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        </div>
      )}
    </div>
  );
}
