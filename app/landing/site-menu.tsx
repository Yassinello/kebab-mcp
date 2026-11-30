"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import st from "./site.module.css";

/**
 * The phone menu: a disclosure button that shows the navigation links.
 * Escape closes it and gives focus back to the button; a click outside or
 * on a link closes it too. Hidden from 821 px up, where the links show in
 * the bar.
 */
export default function SiteMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <div className={st.menu} ref={wrap}>
      <button
        ref={button}
        type="button"
        className={st.menuButton}
        aria-expanded={open}
        aria-controls="site-menu"
        onClick={() => setOpen((v) => !v)}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
        </svg>
        <span className={st.sr}>Menu</span>
      </button>
      <nav
        id="site-menu"
        className={st.menuPanel}
        aria-label="Main menu"
        hidden={!open}
        onClick={(e) => {
          if ((e.target as Element).closest("a")) setOpen(false);
        }}
      >
        {children}
      </nav>
    </div>
  );
}
