"use client";

import { useEffect, useRef, useState } from "react";
import h from "./how-it-works.module.css";

/**
 * Copies a code block's text. Hidden until JS runs (a button that does
 * nothing would be worse than none); the result is announced politely.
 */
export default function CopyButton({ text, label }: { text: string; label: string }) {
  const [ready, setReady] = useState(false);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setReady(true);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  if (!ready) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      // silent-swallow-ok: the text stays selectable; the button says it failed.
      setCopied("no");
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 2000);
  };

  return (
    <button type="button" className={h.copy} onClick={() => void copy()} aria-label={label}>
      <span aria-hidden="true">
        {copied === "yes" ? "Copied" : copied === "no" ? "Select it" : "Copy"}
      </span>
      <span className={h.srOnly} role="status">
        {copied === "yes" ? "Copied" : copied === "no" ? "Could not copy" : ""}
      </span>
    </button>
  );
}
