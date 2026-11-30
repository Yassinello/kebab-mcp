"use client";

/**
 * The work folder of an Asks first client, in its opened row (AI
 * clients): the "Vault writes" line with an "Edit" control. The change is
 * the existing `set-vault-zones` action of /api/admin/devices, after a
 * confirmation that says where the assistant will no longer be able to
 * write and that its notes are not moved (same pattern as device-access.tsx).
 */
import { useEffect, useId, useRef, useState } from "react";
import { isAgentsPath, normalizeZoneFolder } from "@/core/vault-zones";
import { BUTTON } from "../../components/buttons";
import { WORK_FOLDER_GLOSSARY } from "../../components/glossary";
import { BTN, PRIMARY } from "./proposals";

/** The folder as the server will store it, or why it cannot be one. */
function parseFolder(
  raw: string
): { folder: string; error: null } | { folder: null; error: string } {
  try {
    return { folder: normalizeZoneFolder(raw.trim()), error: null };
  } catch (err) {
    return { folder: null, error: (err as Error).message };
  }
}

function ConfirmFolderDialog({
  name,
  to,
  loses,
  busy,
  onConfirm,
  onCancel,
}: {
  name: string;
  to: string;
  /** Folders it can write today and will no longer be able to. */
  loses: string[];
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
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
        <h2 id={titleId} className="text-[19px] font-bold tracking-[-0.02em] text-text break-words">
          Change the work folder of {name} to “{to}”?
        </h2>
        <p className="mt-1 text-sm text-text-dim">
          It will write its notes in <code className="font-mono break-all">{to}</code> only. It
          applies to its next call.
        </p>
        {loses.length > 0 && (
          <p className="mt-3 text-sm text-text break-words" data-testid="folder-loses">
            It will no longer be able to write in{" "}
            <code className="font-mono">{loses.join(", ")}</code>.
          </p>
        )}
        <p className="mt-3 text-sm text-text-dim">
          Its notes are not moved: the ones it already wrote stay where they are.
        </p>
        {!isAgentsPath(to) && (
          <p className="mt-3 text-sm text-text-dim" data-testid="folder-visible-hint">
            {WORK_FOLDER_GLOSSARY.outsideAgents}
          </p>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" className={BTN} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={PRIMARY} disabled={busy} onClick={onConfirm}>
            Change the folder
          </button>
        </div>
      </div>
    </div>
  );
}

/** The value of "Vault writes" for an Asks first client: its folders, and Edit. */
export function WorkFolderEditor({
  name,
  folders,
  busy,
  onSave,
}: {
  name: string;
  /** Its write folders today (none = it cannot write notes). */
  folders: string[];
  busy: boolean;
  onSave: (folder: string) => Promise<void> | void;
}) {
  /** The field's text while editing; null = not editing. */
  const [draft, setDraft] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const inputId = useId();
  const errorId = useId();

  if (draft === null) {
    return (
      <>
        <span>{folders.length ? folders.join(", ") : "nothing (no write folder)"}</span>{" "}
        <button
          type="button"
          className={`${BUTTON.link} ml-1`}
          aria-label={`Edit the work folder of ${name}`}
          disabled={busy}
          onClick={() => setDraft(folders[0] ?? "")}
        >
          Edit
        </button>
      </>
    );
  }

  const parsed = parseFolder(draft);
  const unchanged = folders.length === 1 && folders[0] === parsed.folder;
  const error = draft.trim() === "" ? null : parsed.error;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={inputId} className="sr-only">
          {WORK_FOLDER_GLOSSARY.label}
        </label>
        <input
          id={inputId}
          value={draft}
          maxLength={300}
          spellCheck={false}
          autoFocus
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => setDraft(e.target.value)}
          className="min-w-0 flex-1 basis-40 rounded-md border border-border bg-bg px-2 py-1 font-mono text-sm text-text focus-visible:outline-3 focus-visible:outline-accent"
        />
        <button
          type="button"
          className={BTN}
          disabled={busy || parsed.folder === null || unchanged}
          onClick={() => setConfirming(true)}
        >
          Review the change
        </button>
        <button type="button" className={BTN} onClick={() => setDraft(null)}>
          Cancel
        </button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-xs text-red">
          {error}
        </p>
      )}
      {confirming && parsed.folder !== null && (
        <ConfirmFolderDialog
          name={name}
          to={parsed.folder}
          loses={folders.filter((f) => !f.startsWith(parsed.folder))}
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            setDraft(null);
            // fire-and-forget OK: the save reports its errors in the AI clients page
            void onSave(parsed.folder);
          }}
        />
      )}
    </>
  );
}
