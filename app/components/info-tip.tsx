"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * UX 2026-11 — an (i) next to a technical word that explains it in one or
 * two plain sentences. A real button (keyboard, touch, screen readers):
 * it opens a small panel the button points to with `aria-describedby` and
 * `aria-controls`; Escape, a click elsewhere, scrolling or a second click
 * close it. The panel is placed inside the window (never a sideways scroll
 * on a phone).
 */
export function InfoTip({ term, children }: { term: string; children: ReactNode }) {
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = pos !== null;

  useEffect(() => {
    if (!open) return;
    const close = () => setPos(null);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !panel.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const toggle = () => {
    if (open || !btn.current) {
      setPos(null);
      return;
    }
    const r = btn.current.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const width = Math.min(288, vw - 32);
    const left = Math.max(16, Math.min(r.left - 8, vw - 16 - width));
    setPos({ top: r.bottom + 6, left, width });
  };

  return (
    <span className="relative inline-flex align-middle">
      <button
        ref={btn}
        type="button"
        onClick={toggle}
        aria-label={`What is “${term}”?`}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={open ? id : undefined}
        className="ml-1 inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border border-control text-[11px] font-bold leading-none text-text-dim hover:border-accent hover:text-accent-ink"
      >
        i
      </button>
      <span
        ref={panel}
        id={id}
        role="note"
        hidden={!open}
        style={pos ? { top: pos.top, left: pos.left, width: pos.width } : undefined}
        className="fixed z-50 rounded-md border border-border bg-bg p-3 text-left text-xs font-normal leading-relaxed text-text-dim shadow-lg"
      >
        <span className="mb-1 block font-semibold text-text">{term}</span>
        {children}
      </span>
    </span>
  );
}
