"use client";

import { useEffect, useId, useRef, useState } from "react";
import { OutlineIcon } from "../../components/outline-icon";
import { SkillTemplatesSection } from "./skills-templates";

/**
 * Simplification 2026-11 — "Add a skill": one primary button on the Skills
 * page opens this small chooser. Every way to add a skill sits here:
 * write one, start from a template (the templates not installed yet are
 * listed in the chooser itself), import a file, follow a URL, or compose
 * one from a tool.
 */

export type AddSkillStep = "menu" | "templates";

const OPTIONS: {
  id: "write" | "templates" | "file" | "url" | "compose";
  label: string;
  text: string;
  icon: string;
}[] = [
  {
    id: "write",
    label: "Write one",
    text: "Start from a blank skill in the editor.",
    icon: "file",
  },
  {
    id: "templates",
    label: "From a template",
    text: "Ready-made skills that use your profile and notes.",
    icon: "sparkles",
  },
  {
    id: "file",
    label: "Import a file",
    text: "A SKILL.md or .zip from Claude, ChatGPT, Codex, git…",
    icon: "package",
  },
  {
    id: "url",
    label: "From a URL",
    text: "Keep a skill in sync with a public URL (GitHub raw, Gist…).",
    icon: "link",
  },
  {
    id: "compose",
    label: "Compose from a tool",
    text: "Wrap one of your tools with preset arguments.",
    icon: "wand",
  },
];

export function AddSkillChooser({
  initialStep = "menu",
  refreshKey,
  onClose,
  onWrite,
  onImportFile,
  onImportUrl,
  onCompose,
  onInstalled,
}: {
  initialStep?: AddSkillStep;
  /** Changes whenever the skill list changes (template install status). */
  refreshKey: string;
  onClose: () => void;
  onWrite: () => void;
  onImportFile: () => void;
  onImportUrl: () => void;
  onCompose: () => void;
  onInstalled: (message: string) => void | Promise<void>;
}) {
  const [step, setStep] = useState<AddSkillStep>(initialStep);
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(null);

  // Focus the first control on open and on each step; give focus back on close.
  useEffect(() => {
    returnTo.current = document.activeElement;
    return () => {
      const el = returnTo.current;
      if (el instanceof HTMLElement) el.focus();
    };
  }, []);
  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [step]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pick = (id: (typeof OPTIONS)[number]["id"]) => {
    if (id === "templates") {
      setStep("templates");
      return;
    }
    onClose();
    if (id === "write") onWrite();
    else if (id === "file") onImportFile();
    else if (id === "url") onImportUrl();
    else onCompose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 px-4 py-10 md:py-20"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg rounded-xl border border-border bg-bg p-5 shadow-lg"
      >
        <div className="flex items-start gap-3 mb-4">
          {step === "templates" && (
            <button
              type="button"
              onClick={() => setStep("menu")}
              aria-label="Back to the ways to add a skill"
              className="-ml-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-dim hover:bg-bg-muted hover:text-text focus-visible:outline-3 focus-visible:outline-accent"
            >
              <span className="inline-flex rotate-180">
                <OutlineIcon name="chevron" size={16} />
              </span>
            </button>
          )}
          <h2
            id={titleId}
            className="flex-1 text-[19px] font-bold tracking-[-0.02em] text-text pt-1"
          >
            {step === "templates" ? "Add a skill from a template" : "Add a skill"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-dim hover:bg-bg-muted hover:text-text focus-visible:outline-3 focus-visible:outline-accent"
          >
            <OutlineIcon name="x" size={16} />
          </button>
        </div>

        {step === "menu" ? (
          <ul className="space-y-1" aria-label="Ways to add a skill">
            {OPTIONS.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  onClick={() => pick(o.id)}
                  className="w-full flex items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-bg-muted focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <span className="mt-0.5 text-text-muted shrink-0">
                    <OutlineIcon name={o.icon} size={18} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-text">{o.label}</span>
                    <span className="block text-[13px] text-text-dim">{o.text}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <SkillTemplatesSection
            refreshKey={refreshKey}
            onInstalled={async (message) => {
              await onInstalled(message);
            }}
          />
        )}
      </div>
    </div>
  );
}
