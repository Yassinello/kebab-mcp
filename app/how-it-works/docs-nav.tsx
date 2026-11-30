"use client";

import { useEffect, useRef, useState } from "react";
import { SECTIONS } from "./sections";
import h from "./how-it-works.module.css";

/**
 * The "On this page" navigation: a sticky sidebar on wide screens, a
 * dropdown bar under the header on phones. The link of the section being
 * read is marked (`aria-current="location"`) as the page scrolls.
 * Without JS it is a plain list of anchors.
 */
export default function DocsNav() {
  const [active, setActive] = useState<string>(SECTIONS[0].id);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setReady(true);
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter(
      (el): el is HTMLElement => el !== null
    );
    const pick = () => {
      // The last section whose top has passed a line 30% down the viewport.
      const line = innerHeight * 0.3;
      let current = els[0]?.id ?? SECTIONS[0].id;
      for (const el of els) if (el.getBoundingClientRect().top <= line) current = el.id;
      // At the very bottom, the last section is the one being read.
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4)
        current = els.at(-1)?.id ?? current;
      setActive(current);
    };
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(pick);
    };
    pick();
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("scroll", onScroll);
      removeEventListener("resize", onScroll);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open]);

  const label = SECTIONS.find((s) => s.id === active)?.label ?? SECTIONS[0].label;

  return (
    <nav
      className={h.toc}
      aria-label="On this page"
      data-open={open ? "true" : "false"}
      data-ready={ready ? "true" : undefined}
    >
      <button
        ref={button}
        type="button"
        className={h.tocToggle}
        aria-expanded={open}
        aria-controls="toc-list"
        onClick={() => setOpen((v) => !v)}
      >
        <span className={h.tocHint}>On this page</span>
        <span className={h.tocNow}>{label}</span>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <p className={h.tocTitle} aria-hidden="true">
        On this page
      </p>
      <ol id="toc-list" className={h.tocList}>
        {SECTIONS.map((s, i) => (
          <li key={s.id}>
            <a
              href={`#${s.id}`}
              aria-current={s.id === active ? "location" : undefined}
              onClick={() => setOpen(false)}
            >
              <span className={h.tocNum} aria-hidden="true">
                {String(i + 1).padStart(2, "0")}
              </span>
              {s.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
