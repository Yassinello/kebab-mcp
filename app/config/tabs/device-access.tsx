"use client";

/**
 * U7 (UX audit 2026-11) — a device's access level is shown as a read-only
 * badge in its row; it is changed only in the opened row, after a
 * confirmation that says what the device gains (raising) or loses
 * (lowering). The change itself is the existing `set-access` action of
 * /api/admin/devices.
 */
import { LeashIcon } from "../../components/leash-icon";
import { useEffect, useId, useRef, useState } from "react";
import { ACCESS_LEVEL_LABELS, accessLevelOptions, type AccessLevel } from "@/core/access-levels";
import { BTN, PRIMARY } from "./proposals";

/** What a device may do at each level, as the owner reads it. */
const CAN: Record<AccessLevel, string[]> = {
  read: ["Read your profile, skills and notes"],
  memory: ["Read your profile, skills and notes", "Change your profile, notes and skills directly"],
  assist: [
    "Read your profile, skills and notes",
    "Propose changes to your profile, facts and skills (you decide in the Inbox)",
    "Write notes in its own vault folders",
    "Prepare messages that are sent only once you approve them",
    "Use the listed tools that load web pages or change your apps, within a daily budget",
  ],
  full: [
    "Read your profile, skills and notes",
    "Change your profile, notes and skills directly",
    "Use every tool of its connectors, including changes in your apps and web calls",
    "Prepare messages that are sent only once you approve them",
  ],
};

const RANK: Record<AccessLevel, number> = { read: 0, memory: 1, assist: 2, full: 3 };

/** What changing from one level to another adds and removes. */
export function accessChangeEffects(
  from: AccessLevel,
  to: AccessLevel
): { raising: boolean; gains: string[]; loses: string[] } {
  const before = new Set(CAN[from]);
  const after = new Set(CAN[to]);
  return {
    raising: RANK[to] > RANK[from],
    gains: CAN[to].filter((c) => !before.has(c)),
    loses: CAN[from].filter((c) => !after.has(c)),
  };
}

export function AccessLevelBadge({ level, name }: { level: AccessLevel; name: string }) {
  return (
    <span
      title={`What ${name} can do`}
      data-testid="access-badge"
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-bg-muted px-2 py-0.5 text-[12px] font-medium text-text-dim"
    >
      <LeashIcon mode={level} size={22} />
      {ACCESS_LEVEL_LABELS[level]}
    </span>
  );
}

function ConfirmAccessDialog({
  name,
  from,
  to,
  busy,
  onConfirm,
  onCancel,
}: {
  name: string;
  from: AccessLevel;
  to: AccessLevel;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const fx = accessChangeEffects(from, to);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-lg border border-border bg-bg p-5 shadow-lg"
      >
        <h2 id={titleId} className="text-[19px] font-bold tracking-[-0.02em] text-text">
          {fx.raising ? "Raise" : "Lower"} {name} to “{ACCESS_LEVEL_LABELS[to]}”?
        </h2>
        <p className="mt-1 text-sm text-text-dim">
          From “{ACCESS_LEVEL_LABELS[from]}” to “{ACCESS_LEVEL_LABELS[to]}”. It applies to its next
          call.
        </p>
        {fx.gains.length > 0 && (
          <div className="mt-4" data-testid="access-gains">
            <p className="text-sm font-medium text-text">It will be able to:</p>
            <ul className="mt-1 list-disc pl-5 text-sm text-text-dim">
              {fx.gains.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
          </div>
        )}
        {fx.loses.length > 0 && (
          <div className="mt-4" data-testid="access-loses">
            <p className="text-sm font-medium text-text">It will no longer be able to:</p>
            <ul className="mt-1 list-disc pl-5 text-sm text-text-dim">
              {fx.loses.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" className={BTN} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={PRIMARY} disabled={busy} onClick={onConfirm}>
            Change to {ACCESS_LEVEL_LABELS[to]}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The level block of an opened device row: current level, pick another, confirm. */
export function AccessLevelEditor({
  tokenId,
  name,
  level,
  busy,
  onSave,
}: {
  tokenId: string;
  name: string;
  level: AccessLevel;
  busy: boolean;
  onSave: (level: AccessLevel) => Promise<void> | void;
}) {
  const options = accessLevelOptions(level).filter((o) => o.value !== level && !o.disabled);
  const [next, setNext] = useState<AccessLevel | "">("");
  const [confirming, setConfirming] = useState(false);
  const selectId = `access-${tokenId}`;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="text-text-muted">Access level</span>
        <AccessLevelBadge level={level} name={name} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={selectId} className="text-[13px] text-text-dim">
          Change to
        </label>
        <select
          id={selectId}
          value={next}
          disabled={busy}
          onChange={(e) => setNext(e.target.value as AccessLevel | "")}
          className="rounded-lg border border-border bg-bg px-2 py-1 text-[13px] text-text"
        >
          <option value="">Choose a level…</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={BTN}
          disabled={busy || next === ""}
          onClick={() => setConfirming(true)}
        >
          Review the change
        </button>
      </div>
      {confirming && next !== "" && (
        <ConfirmAccessDialog
          name={name}
          from={level}
          to={next}
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            setNext("");
            // fire-and-forget OK: the save reports its errors in the Devices tab
            void onSave(next);
          }}
        />
      )}
    </div>
  );
}
