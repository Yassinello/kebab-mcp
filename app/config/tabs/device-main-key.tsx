"use client";

/**
 * AI clients page — the main key: the key this Doggybrain was set up with
 * (the bootstrap token from /welcome, or the first MCP_AUTH_TOKEN entry).
 * Its name, the clients detected on it, its profile (profiles v3: given by
 * the page, with "Change profile" and the note that the main key also opens
 * the dashboard), and Rotate behind a clear warning: every client that holds
 * it must be updated.
 */
import { useState, type ReactNode } from "react";
import { OutlineIcon } from "../../components/outline-icon";
import { BUTTON } from "../../components/buttons";
import { hasDeviceName } from "@/core/device-name";
import type { AccessLevel } from "@/core/access-levels";
import { AccessLevelBadge } from "./device-access";
import { CopyField } from "./device-copy";
import { listNames, usedByLine, type DetectedClient } from "./device-clients";

export interface MainKeyView {
  tokenId: string;
  label: string;
  access?: AccessLevel | undefined;
  clients?: DetectedClient[] | undefined;
  lastActivityAt?: string | null | undefined;
  lastSeenAt: string | null;
  source?: "env" | "bootstrap" | undefined;
  profileId?: string | null | undefined;
}

const SMALL_BTN =
  "px-3 py-1.5 text-[13px] font-medium rounded-lg border border-border bg-bg text-text-dim hover:bg-bg-muted hover:text-text disabled:opacity-50";

export function MainKeyCard({
  row,
  busy,
  onRename,
  onRotate,
  profile,
}: {
  row: MainKeyView;
  /** Its profile line, "Change profile" and the main-key note (from the page). */
  profile?: ReactNode;
  busy: boolean;
  onRename: (label: string) => Promise<void>;
  /** Rotates and returns the new key (null on failure: the page shows why). */
  onRotate: () => Promise<string | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const name = mainKeyName(row);
  const clients = row.clients ?? [];
  const lastCall = row.lastActivityAt ?? row.lastSeenAt;

  const commit = async () => {
    const label = draft.trim();
    setEditing(false);
    if (label && label !== name) await onRename(label);
  };

  return (
    <section aria-label="Main key" className="mb-8" data-testid="main-key">
      <div className="rounded-lg border border-border bg-bg-card px-4 py-4">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <span className="mt-0.5 shrink-0 text-text-dim">
            <OutlineIcon name="key" size={20} />
          </span>
          <div className="min-w-0 flex-1 basis-56">
            {editing ? (
              <input
                autoFocus
                aria-label="New name for the main key"
                value={draft}
                maxLength={40}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void commit();
                  if (e.key === "Escape") setEditing(false);
                }}
                onBlur={() => void commit()}
                className="w-56 max-w-full rounded-md border border-border bg-bg px-2 py-1 text-sm"
              />
            ) : (
              <div className="flex flex-wrap items-center gap-x-2">
                <h3 id="main-key-title" className="text-[15px] font-medium text-text break-words">
                  {name}
                </h3>
                {/* Renamed: still say which key this is (once, not twice). */}
                {name !== "Main key" && (
                  <span className="rounded-full bg-bg-soft px-2 py-px text-[11px] font-medium text-text-dim">
                    Main key
                  </span>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setDraft(hasDeviceName(row.label) ? row.label : "");
                    setEditing(true);
                  }}
                  className="text-[13px] font-normal text-accent-ink hover:underline disabled:opacity-50"
                >
                  Rename
                </button>
              </div>
            )}
            <p className="mt-0.5 text-[13px] text-text-dim" data-testid="main-key-clients">
              {usedByLine(clients, lastCall)}
            </p>
            <p className="mt-1 text-xs text-text-muted">
              The key this Doggybrain was set up with. It also opens your dashboard.
            </p>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-3">
            {!row.profileId && <AccessLevelBadge level={row.access ?? "full"} name={name} />}
            <button
              type="button"
              className={SMALL_BTN}
              disabled={busy}
              onClick={() => {
                setNewKey(null);
                setConfirming(true);
              }}
            >
              Rotate
            </button>
          </div>
        </div>

        {profile && <div className="mt-3 space-y-3 sm:pl-9">{profile}</div>}

        {confirming && (
          <div
            role="alertdialog"
            aria-labelledby="rotate-main-title"
            className="mt-4 rounded-lg border border-orange/30 bg-orange-bg px-4 py-3 text-sm text-orange-dark"
          >
            <p id="rotate-main-title" className="font-semibold">
              Rotate the main key?
            </p>
            <p className="mt-1">
              The current key stops working at once. Every client that uses it must be updated with
              the new key
              {clients.length > 0
                ? `: ${listNames(
                    clients.map((c) => c.name),
                    5
                  )}`
                : ""}
              . If you sign in to this dashboard with it, sign in again with the new one.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className={BUTTON.primary}
                disabled={busy}
                onClick={() => {
                  // fire-and-forget OK: the page reports a failed rotation in its alert
                  void onRotate().then((k) => {
                    setConfirming(false);
                    if (k) setNewKey(k);
                  });
                }}
              >
                Rotate the main key
              </button>
              <button
                type="button"
                className={BUTTON.secondary}
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {newKey && (
          <div className="mt-4 space-y-2" data-testid="main-key-new">
            <CopyField
              id="main-key-value"
              label="New main key"
              value={newKey}
              copyLabel="Copy key"
            />
            <p className="text-sm text-text-dim">
              Shown once. Paste it in each client listed above, then close this.
            </p>
            <button type="button" className={SMALL_BTN} onClick={() => setNewKey(null)}>
              I updated my clients
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** How the main key is named: its label, else "Main key" (also in Activity). */
export function mainKeyName(row: { label: string }): string {
  return hasDeviceName(row.label) ? row.label.trim() : "Main key";
}
