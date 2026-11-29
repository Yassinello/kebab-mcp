"use client";

/**
 * PRP-04 / PRP-07 — /config → Proposals: what the AI clients proposed to
 * change in the brain (profile, skills), for the owner to accept, edit
 * then accept, or reject.
 *
 * Everything an agent wrote is rendered as PLAIN TEXT (React text nodes:
 * never Markdown, never a link), with invisible / text-direction
 * characters and HTML comments made visible (src/core/proposal-text.ts).
 * The source is the agent's own claim and is labelled so.
 */
import { useCallback, useEffect, useState } from "react";
import {
  hiddenContentWarnings,
  lineDiff,
  revealSegments,
  type DiffLine,
} from "@/core/proposal-text";

type Status = "pending" | "accepted" | "accepted_edited" | "rejected";

interface ProposalView {
  id: string;
  type: "profile" | "skill";
  author: { deviceId: string; label: string };
  source: string;
  target:
    | { kind: "profile"; profile: string; storage: "inline" | "vault"; path?: string }
    | { kind: "skill"; name: string; skillId: string | null };
  payload: {
    // profile
    mode?: "append" | "replace";
    text?: string;
    // skill
    name?: string;
    body?: string;
    skillMd?: string;
    files?: Record<string, string> | null;
  };
  payloadDigest: string;
  base: string;
  createdAt: string;
}

interface Row {
  proposal: ProposalView;
  decision: { status: Status; decidedAt: string; outcome: string; appliedText?: string } | null;
  status: Status;
  current: { digest: string; text: string; files?: Record<string, string>; note?: string } | null;
  currentError?: string;
  conflict: boolean;
}

interface Stats {
  total: number;
  pending: number;
  accepted: number;
  acceptedEdited: number;
  rejected: number;
  processedRate: number | null;
}

const BTN =
  "px-3 py-1.5 text-[13px] font-medium rounded-lg border border-border bg-bg text-text-dim hover:bg-bg-muted hover:text-text disabled:opacity-50";
const PRIMARY =
  "px-3 py-1.5 text-[13px] font-medium rounded-lg bg-accent text-white hover:bg-accent/90 disabled:opacity-50";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const STATUS_LABEL: Record<Status, string> = {
  pending: "Pending",
  accepted: "Accepted",
  accepted_edited: "Accepted with edits",
  rejected: "Rejected",
};

/** Agent text, as plain text, with hidden content made visible. */
export function PlainText({ text }: { text: string }) {
  return (
    <>
      {revealSegments(text).map((seg, i) =>
        seg.mark ? (
          <mark
            key={i}
            data-mark={seg.mark}
            title={
              seg.mark === "comment" ? "HTML comment (hidden once rendered)" : "Invisible character"
            }
            className="rounded bg-amber-100 px-0.5 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        )
      )}
    </>
  );
}

function Diff({ lines, label }: { lines: DiffLine[]; label: string }) {
  return (
    <div
      role="region"
      aria-label={label}
      className="max-h-96 overflow-auto rounded-md border border-border bg-bg font-mono text-[12px] leading-5"
    >
      {lines.length === 0 && <p className="px-2 py-1 text-text-muted">(empty)</p>}
      {lines.map((l, i) => (
        <div
          key={i}
          data-diff={l.kind}
          className={
            l.kind === "add"
              ? "bg-green-50 text-green-900 dark:bg-green-900/30 dark:text-green-100"
              : l.kind === "del"
                ? "bg-red-50 text-red-900 line-through dark:bg-red-900/30 dark:text-red-100"
                : "text-text-dim"
          }
        >
          <span className="select-none px-1 text-text-muted">
            {l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}
          </span>
          <span className="whitespace-pre-wrap break-words">
            <PlainText text={l.text} />
          </span>
        </div>
      ))}
    </div>
  );
}

function proposedText(p: ProposalView): string {
  return p.type === "profile" ? (p.payload.text ?? "") : (p.payload.skillMd ?? "");
}

function editableText(p: ProposalView): string {
  return p.type === "profile" ? (p.payload.text ?? "") : (p.payload.body ?? "");
}

function targetName(p: ProposalView): string {
  if (p.target.kind === "profile") {
    const where = p.target.storage === "vault" ? ` (vault note ${p.target.path ?? ""})` : "";
    return `Profile "${p.target.profile}"${where}`;
  }
  return p.target.skillId
    ? `Skill "${p.target.name}" (new version)`
    : `New skill "${p.target.name}"`;
}

function ProposalCard({ row, onDone }: { row: Row; onDone: () => void }) {
  const p = row.proposal;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(editableText(p));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Row["current"]>(row.conflict ? row.current : null);
  const pending = row.status === "pending";
  const current = conflict ?? row.current;
  const allText = [p.source, proposedText(p), ...Object.values(p.payload.files ?? {})].join("\n");
  const warnings = hiddenContentWarnings(allText);
  const files = p.payload.files ?? null;
  const fileNames = files
    ? [...new Set([...Object.keys(current?.files ?? {}), ...Object.keys(files)])].sort()
    : [];

  const decide = async (decision: "accept" | "reject", editedText?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/config/proposals/${encodeURIComponent(p.id)}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          payloadDigest: p.payloadDigest,
          base: p.base,
          ...(editedText !== undefined ? { editedText } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        current?: Row["current"];
      };
      if (res.ok && data.ok) {
        onDone();
        return;
      }
      if (data.error === "conflict" && data.current) setConflict(data.current);
      setMessage(data.message ?? data.error ?? `Failed (HTTP ${res.status}).`);
    } catch {
      setMessage("Network error: nothing was decided.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      className="flex flex-col gap-3 border-b border-border px-1 py-4"
      aria-label={`Proposal ${p.id}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="rounded bg-bg-muted px-1.5 py-0.5 text-[11px] font-medium uppercase">
          {p.type}
        </span>
        <span className="text-sm font-medium text-text">{targetName(p)}</span>
        <span className="text-xs text-text-muted">
          from {p.author.label} · {when(p.createdAt)} · {STATUS_LABEL[row.status]}
        </span>
      </div>
      <div className="text-xs">
        <span className="font-medium">Source, claimed by the agent: </span>
        <span className="whitespace-pre-wrap break-words text-text-dim" data-testid="source">
          <PlainText text={p.source} />
        </span>
      </div>
      {warnings.length > 0 && (
        <p role="alert" className="text-xs text-amber-800 dark:text-amber-200">
          Hidden content: {warnings.join("; ")}.
        </p>
      )}
      {pending && current && (conflict || row.conflict) && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-300">
          Conflict: the {p.type} changed since this proposal was made. Nothing can be written; the
          diff below is against the current version.
          {current.note ? ` ${current.note}` : ""}
        </p>
      )}
      {pending && row.currentError && (
        <p className="text-xs text-red-700">
          The current version cannot be read: {row.currentError}
        </p>
      )}
      {pending ? (
        <Diff
          label={p.type === "skill" ? "SKILL.md diff" : "Profile diff"}
          lines={lineDiff(current?.text ?? "", proposedText(p))}
        />
      ) : (
        <details>
          <summary className="cursor-pointer text-xs">Proposed text</summary>
          <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded border border-border p-2 text-[12px]">
            <PlainText text={proposedText(p)} />
          </pre>
          {row.decision?.appliedText !== undefined && (
            <>
              <p className="mt-2 text-xs font-medium">Applied text (edited)</p>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded border border-border p-2 text-[12px]">
                <PlainText text={row.decision.appliedText} />
              </pre>
            </>
          )}
        </details>
      )}
      {pending &&
        fileNames.map((f) => (
          <div key={f} className="flex flex-col gap-1">
            <p className="text-xs font-medium">
              File <PlainText text={f} />
              {files && files[f] === undefined ? " (removed)" : ""}
            </p>
            <Diff
              label={`File ${f} diff`}
              lines={lineDiff(current?.files?.[f] ?? "", files?.[f] ?? "")}
            />
          </div>
        ))}
      {row.decision && (
        <p className="text-xs text-text-muted">
          {STATUS_LABEL[row.decision.status]} {when(row.decision.decidedAt)}: {row.decision.outcome}
        </p>
      )}
      {pending && editing && (
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" htmlFor={`edit-${p.id}`}>
            {p.type === "skill" ? "Instructions to apply" : "Profile to apply"}
          </label>
          <textarea
            id={`edit-${p.id}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={12}
            className="rounded border border-border bg-bg p-2 font-mono text-[12px]"
          />
        </div>
      )}
      {pending && (
        <div className="flex flex-wrap gap-2">
          {editing ? (
            <>
              <button
                type="button"
                className={PRIMARY}
                disabled={busy || Boolean(conflict || row.conflict)}
                onClick={() => void decide("accept", draft)}
              >
                Accept edited version
              </button>
              <button
                type="button"
                className={BTN}
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                Cancel edit
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={PRIMARY}
                disabled={busy || Boolean(conflict || row.conflict)}
                onClick={() => void decide("accept")}
              >
                Accept
              </button>
              <button
                type="button"
                className={BTN}
                disabled={busy || Boolean(conflict || row.conflict)}
                onClick={() => setEditing(true)}
              >
                Edit, then accept
              </button>
            </>
          )}
          <button
            type="button"
            className={BTN}
            disabled={busy}
            onClick={() => void decide("reject")}
          >
            Reject
          </button>
        </div>
      )}
      {message && (
        <p role="status" className="text-xs text-red-700 dark:text-red-300">
          {message}
        </p>
      )}
    </li>
  );
}

export function ProposalsTab() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<"all" | "profile" | "skill">("all");
  const [view, setView] = useState<"pending" | "decided">("pending");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/config/proposals", { credentials: "include" });
      if (!res.ok) {
        setError(`Could not load proposals (HTTP ${res.status}).`);
        setRows([]);
        return;
      }
      const data = (await res.json()) as { proposals?: Row[]; stats?: Stats };
      setRows(Array.isArray(data.proposals) ? data.proposals : []);
      setStats(data.stats ?? null);
      setError(null);
    } catch {
      setError("Could not load proposals.");
      setRows([]);
    }
  }, []);

  useEffect(() => {
    // fire-and-forget OK: load errors are shown in the tab
    void load();
  }, [load]);

  const shown = (rows ?? [])
    .filter((r) => type === "all" || r.proposal.type === type)
    .filter((r) => (view === "pending" ? r.status === "pending" : r.status !== "pending"));

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-text-dim">
        Your AI clients never change your profile or skills directly: they propose, you decide.
        Agent text is shown exactly as written, as plain text.
      </p>
      {stats && (
        <p className="text-xs text-text-muted" data-testid="proposal-stats">
          {stats.total === 0
            ? "No proposals yet."
            : `${stats.total - stats.pending} of ${stats.total} processed (${Math.round(
                (stats.processedRate ?? 0) * 100
              )}%) · ${stats.accepted} accepted · ${stats.acceptedEdited} edited · ${stats.rejected} rejected · ${stats.pending} pending`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <div role="group" aria-label="Type" className="flex gap-1">
          {(["all", "profile", "skill"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={type === t}
              className={type === t ? PRIMARY : BTN}
              onClick={() => setType(t)}
            >
              {t === "all" ? "All" : t === "profile" ? "Profile" : "Skills"}
            </button>
          ))}
        </div>
        <div role="group" aria-label="State" className="flex gap-1">
          {(["pending", "decided"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              className={view === v ? PRIMARY : BTN}
              onClick={() => setView(v)}
            >
              {v === "pending" ? "Pending" : "Decided"}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="text-xs text-red-700">{error}</p>}
      {rows === null ? (
        <p className="text-xs text-text-muted">Loading proposals…</p>
      ) : shown.length === 0 ? (
        <p className="text-xs text-text-muted">
          {view === "pending" ? "Nothing waiting for you." : "No decided proposal."}
        </p>
      ) : (
        <ul aria-label="Proposals">
          {shown.map((r) => (
            <ProposalCard key={r.proposal.id} row={r} onDone={() => void load()} />
          ))}
        </ul>
      )}
    </div>
  );
}
