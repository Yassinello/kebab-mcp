"use client";

import { useEffect, useRef, useState } from "react";
import { GROUPS, SECTIONS } from "./sections";
import h from "./how-it-works.module.css";

const FIRST = SECTIONS[0] ?? { id: "in-one-minute", label: "In one minute", group: "Understand" };

/**
 * The "On this page" navigation, in four groups: on wide screens the left
 * column, pinned under the header at the full height of the screen (it
 * scrolls itself only when taller); a dropdown bar under the header on
 * phones. The link of the
 * section being read is marked (`aria-current="location"`) as the page
 * scrolls, and the sidebar keeps it in view. Without JS it is a plain list
 * of anchors.
 */
export default function DocsNav() {
  const [active, setActive] = useState<string>(FIRST.id);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);

  useEffect(() => {
    setReady(true);
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter(
      (el): el is HTMLElement => el !== null
    );
    const pick = () => {
      // The last section whose top has passed a line 30% down the viewport.
      const line = innerHeight * 0.3;
      let current = els[0]?.id ?? FIRST.id;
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

  // Keep the active link visible in a sidebar taller than the screen: the
  // sidebar itself scrolls on wide screens, the dropdown's list on phones.
  useEffect(() => {
    const box = [nav.current, list.current].find(
      (el): el is HTMLElement => el !== null && el.scrollHeight > el.clientHeight + 1
    );
    const link = box?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!box || !link) return;
    const top = link.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    if (top < box.scrollTop + 40 || top > box.scrollTop + box.clientHeight - 80)
      box.scrollTop = Math.max(0, top - box.clientHeight / 3);
  }, [active]);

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

  const current = SECTIONS.find((s) => s.id === active) ?? FIRST;

  return (
    <nav
      ref={nav}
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
        <span className={h.tocHint}>{current.group}</span>
        <span className={h.tocNow}>{current.label}</span>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <p className={h.tocTitle} aria-hidden="true">
        On this page
      </p>
      <div id="toc-list" ref={list} className={h.tocList}>
        {GROUPS.map((g) => (
          <div key={g.id} className={h.tocGroup}>
            <p className={h.tocGroupLabel} id={`toc-${g.id}`}>
              {g.label}
            </p>
            <ul aria-labelledby={`toc-${g.id}`}>
              {g.sections.map((s) => (
                <li key={s.id}>
                  <a
                    href={`#${s.id}`}
                    aria-current={s.id === active ? "location" : undefined}
                    onClick={() => setOpen(false)}
                  >
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}
