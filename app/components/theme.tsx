"use client";

import { useEffect, useId, useState } from "react";
import { THEME_STORAGE_KEY } from "./theme-script";

/**
 * Appearance (redesign 2026-11): the dashboard follows the OS by default;
 * the owner can force Light or Dark. The choice is personal to the
 * browser (localStorage), so it never reaches the server.
 *
 * `<html data-theme="light|dark">` forces a theme (app/globals.css); no
 * attribute means "System". THEME_INIT_SCRIPT (./theme-script.ts) sets the attribute before
 * the first paint (root layout, with the request's CSP nonce), so a forced
 * theme never flashes the other one.
 */
export type ThemeChoice = "light" | "dark" | "system";

export const THEME_CHOICES: readonly { id: ThemeChoice; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "system", label: "System" },
];

function isForced(v: unknown): v is "light" | "dark" {
  return v === "light" || v === "dark";
}

/** The stored choice; "system" when none, unreadable or unknown. */
export function readThemeChoice(): ThemeChoice {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isForced(v) ? v : "system";
  } catch {
    // silent-swallow-ok: storage blocked (private mode) — follow the OS.
    return "system";
  }
}

/** Apply a choice to <html> and remember it in this browser. */
export function applyThemeChoice(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (isForced(choice)) root.setAttribute("data-theme", choice);
  else root.removeAttribute("data-theme");
  try {
    if (isForced(choice)) window.localStorage.setItem(THEME_STORAGE_KEY, choice);
    else window.localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {
    // silent-swallow-ok: storage blocked — the choice holds for this page only.
  }
}

/**
 * Light / Dark / System, as a segmented control (a radio group: arrow keys
 * move between the three).
 */
export function AppearanceControl({ className = "" }: { className?: string }) {
  const [choice, setChoice] = useState<ThemeChoice>("system");
  const name = useId();
  useEffect(() => setChoice(readThemeChoice()), []);
  return (
    <fieldset className={className}>
      <legend className="mb-2 text-[11px] font-bold uppercase tracking-[0.09em] text-text-muted">
        Appearance
      </legend>
      <div className="flex w-full gap-0.5 rounded-[11px] bg-bg-soft p-[3px]">
        {THEME_CHOICES.map((c) => (
          <label
            key={c.id}
            className={`flex-1 cursor-pointer rounded-lg px-1 py-1.5 text-center text-[13px] has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-accent ${
              choice === c.id
                ? "bg-bg font-bold text-text shadow-[0_0_0_1px_var(--color-border)]"
                : "font-medium text-text-dim hover:text-text"
            }`}
          >
            <input
              type="radio"
              name={name}
              value={c.id}
              checked={choice === c.id}
              onChange={() => {
                setChoice(c.id);
                applyThemeChoice(c.id);
              }}
              className="sr-only"
            />
            {c.label}
          </label>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-text-muted">
        {choice === "system" ? "Follows your device." : "Saved in this browser."}
      </p>
    </fieldset>
  );
}
