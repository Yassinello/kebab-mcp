"use client";

/**
 * AI clients page — a copy button (key, URL, command) and a read-only field
 * with it. The value stays on screen to select when the clipboard is
 * unavailable.
 */
import { useState } from "react";
import { BUTTON } from "../../components/buttons";

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={BUTTON.secondary}
      onClick={() => {
        // fire-and-forget OK: clipboard copy in a click handler; failure leaves the text selectable
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(value))
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => {
            // Clipboard unavailable: the value is on screen to select.
          });
      }}
    >
      {copied ? "Copied ✓" : label}
    </button>
  );
}

/** A value to copy: a monospace field that selects itself, and its button. */
export function CopyField({
  id,
  label,
  value,
  copyLabel = "Copy",
}: {
  id: string;
  label: string;
  value: string;
  copyLabel?: string;
}) {
  return (
    <div>
      <label className="block text-sm font-medium text-text" htmlFor={id}>
        {label}
      </label>
      <div className="mt-1 flex flex-wrap gap-2">
        <input
          id={id}
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 basis-48 rounded-md border border-border bg-bg-muted px-3 py-2 font-mono text-xs text-text"
        />
        <CopyButton value={value} label={copyLabel} />
      </div>
    </div>
  );
}
