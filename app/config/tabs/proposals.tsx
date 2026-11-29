"use client";

/**
 * PRP-04 / PRP-07 — one brain proposal (profile, skill, fact) as a card of
 * the owner's Inbox (app/config/tabs/inbox.tsx), to accept, edit then
 * accept, or reject. The old `?tab=proposals` URL opens the Inbox.
 *
 * UX audit 2026-11: the change comes FIRST.
 *   - U15 profile: only the changed lines, with 2 lines of context; the
 *     full text is collapsible.
 *   - U16 fact: the fact line once, then the facts already known on its
 *     subject — no note diff, no repeated "Fact" line.
 *   - skill: its frontmatter and its files; the full diff is collapsible.
 *
 * MEM-02 (lot C): fact ADDITIONS without conflict can be accepted together
 * (`isBatchableRow`); a replacement, a profile or a skill never.
 *
 * Everything an agent wrote is rendered as PLAIN TEXT (React text nodes:
 * never Markdown, never a link), with invisible / text-direction
 * characters and HTML comments made visible (src/core/proposal-text.ts).
 * The source is the agent's own claim and is labelled so.
 *
 * Decisions go through the existing route, POST /api/config/proposals/<id>
 * (browser admin session, digests of what is shown).
 */
import { useState } from "react";
import {
  contextDiff,
  hiddenContentWarnings,
  lineDiff,
  revealSegments,
  type DiffGap,
  type DiffLine,
} from "@/core/proposal-text";

export type ProposalStatus = "pending" | "accepted" | "accepted_edited" | "rejected";

export interface ProposalView {
  id: string;
  type: "profile" | "skill" | "fact";
  author: { deviceId: string; label: string };
  source: string;
  target:
    | { kind: "profile"; profile: string; storage: "inline" | "vault"; path?: string }
    | { kind: "skill"; name: string; skillId: string | null }
    | { kind: "fact"; subject: string; path: string; replaces: string | null };
  payload: {
    // profile
    mode?: "append" | "replace";
    text?: string;
    // skill
    name?: string;
    body?: string;
    skillMd?: string;
    files?: Record<string, string> | null;
    // fact
    subject?: string;
    fact?: string;
    category?: string;
    line?: string;
    replacedLine?: string;
  };
  payloadDigest: string;
  base: string;
  createdAt: string;
}

export interface ProposalRow {
  proposal: ProposalView;
  decision: {
    status: ProposalStatus;
    decidedAt: string;
    outcome: string;
    appliedText?: string;
  } | null;
  status: ProposalStatus;
  current: {
    digest: string;
    text: string;
    files?: Record<string, string>;
    note?: string;
    preview?: string;
    facts?: { id: string; line: string }[];
  } | null;
  currentError?: string;
  conflict: boolean;
}

export interface ProposalStats {
  total: number;
  pending: number;
  accepted: number;
  acceptedEdited: number;
  rejected: number;
  processedRate: number | null;
}

export const BTN =
  "inline-flex items-center justify-center min-h-9 px-3 py-1.5 text-[13px] font-medium rounded-lg border border-border bg-bg text-text-dim hover:bg-bg-muted hover:text-text disabled:opacity-50";
export const PRIMARY =
  "inline-flex items-center justify-center min-h-9 px-3 py-1.5 text-[13px] font-medium rounded-lg bg-accent text-white hover:bg-accent/90 disabled:opacity-50";

export function when(iso: string | number): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? String(iso)
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export const PROPOSAL_STATUS_LABEL: Record<ProposalStatus, string> = {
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

function Diff({ lines, label }: { lines: (DiffLine | DiffGap)[]; label: string }) {
  return (
    <div
      role="region"
      aria-label={label}
      className="max-h-96 overflow-auto rounded-md border border-border bg-bg font-mono text-[12px] leading-5"
    >
      {lines.length === 0 && <p className="px-2 py-1 text-text-muted">(no change)</p>}
      {lines.map((l, i) =>
        l.kind === "gap" ? (
          <div
            key={i}
            data-diff="gap"
            className="select-none border-y border-border bg-bg-muted px-2 text-[11px] text-text-muted"
          >
            ⋯ {l.count} unchanged line{l.count === 1 ? "" : "s"}
          </div>
        ) : (
          <div
            key={i}
            data-diff={l.kind}
            className={
              l.kind === "add"
                ? "bg-diff-added-bg text-diff-added-fg"
                : l.kind === "del"
                  ? "bg-diff-removed-bg text-diff-removed-fg line-through"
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
        )
      )}
    </div>
  );
}

function proposedText(p: ProposalView, current?: ProposalRow["current"]): string {
  if (p.type === "fact") return current?.preview ?? p.payload.line ?? "";
  return p.type === "profile" ? (p.payload.text ?? "") : (p.payload.skillMd ?? "");
}

function editableText(p: ProposalView): string {
  if (p.type === "fact") return p.payload.fact ?? "";
  return p.type === "profile" ? (p.payload.text ?? "") : (p.payload.body ?? "");
}

/** A fact addition: the only kind of proposal that may be accepted in a batch. */
export function isBatchableRow(row: ProposalRow): boolean {
  return (
    row.status === "pending" &&
    !row.conflict &&
    row.proposal.target.kind === "fact" &&
    row.proposal.target.replaces === null
  );
}

/** What the proposal changes, in one line. */
export function proposalSummary(p: ProposalView): string {
  if (p.target.kind === "fact") {
    return p.target.replaces
      ? `Update a fact on "${p.target.subject}"`
      : `New fact on "${p.target.subject}"`;
  }
  if (p.target.kind === "profile") {
    const verb = p.payload.mode === "replace" ? "Rewrite" : "Add to";
    return `${verb} profile "${p.target.profile}"`;
  }
  return p.target.skillId
    ? `New version of skill "${p.target.name}"`
    : `New skill "${p.target.name}"`;
}

/** Where the change lands (a note path, the profile storage). */
function targetWhere(p: ProposalView): string | null {
  if (p.target.kind === "fact") return p.target.path;
  if (p.target.kind === "profile" && p.target.storage === "vault") {
    return `vault note ${p.target.path ?? ""}`;
  }
  return null;
}

/** MEM-02: the facts already known on the subject, nearest first. */
function NearbyFacts({ facts }: { facts: { id: string; line: string }[] }) {
  return (
    <div className="flex flex-col gap-1" data-testid="nearby-facts">
      <p className="text-xs font-medium text-text-dim">
        {facts.length === 0
          ? "Nothing known yet on this subject."
          : `Already known on this subject (${facts.length} nearest):`}
      </p>
      {facts.length > 0 && (
        <ul className="rounded-md border border-border bg-bg-muted font-mono text-[12px] leading-5">
          {facts.map((f) => (
            <li key={f.id} className="px-2 py-0.5 text-text-dim whitespace-pre-wrap break-words">
              <span className="select-none text-text-muted">{f.id} </span>
              <PlainText text={f.line} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The frontmatter block of a SKILL.md (between the `---` lines), or "". */
function frontmatterOf(skillMd: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMd);
  return m ? (m[1] ?? "") : "";
}

function TypeChip({ type }: { type: ProposalView["type"] }) {
  const label = type === "fact" ? "Fact" : type === "skill" ? "Skill" : "Profile";
  return (
    <span className="rounded-md bg-bg-muted px-1.5 py-0.5 text-[11px] font-medium text-text-dim">
      {label}
    </span>
  );
}

/** The change, shown first (U15, U16). */
function ProposalChange({ row, current }: { row: ProposalRow; current: ProposalRow["current"] }) {
  const p = row.proposal;
  const pending = row.status === "pending";
  if (p.type === "fact") {
    return (
      <div className="flex flex-col gap-2">
        <p
          className="rounded-md border border-green/30 bg-diff-added-bg px-2 py-1 font-mono text-[12px] text-diff-added-fg whitespace-pre-wrap break-words"
          data-testid="fact-line"
        >
          <PlainText text={p.payload.line ?? ""} />
        </p>
        {p.payload.replacedLine && (
          <p className="text-xs">
            <span className="font-medium">Replaces: </span>
            <span className="font-mono text-[12px] line-through text-text-dim">
              <PlainText text={p.payload.replacedLine} />
            </span>
          </p>
        )}
        {pending && current?.facts && <NearbyFacts facts={current.facts} />}
      </div>
    );
  }
  if (!pending) {
    return (
      <details>
        <summary className="cursor-pointer text-xs text-text-dim">Proposed text</summary>
        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-border p-2 text-[12px]">
          <PlainText text={proposedText(p)} />
        </pre>
        {row.decision?.appliedText !== undefined && (
          <>
            <p className="mt-2 text-xs font-medium">Applied text (edited)</p>
            <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-border p-2 text-[12px]">
              <PlainText text={row.decision.appliedText} />
            </pre>
          </>
        )}
      </details>
    );
  }
  const full = lineDiff(current?.text ?? "", proposedText(p, current));
  if (p.type === "profile") {
    return (
      <div className="flex flex-col gap-2">
        <Diff label="Profile diff" lines={contextDiff(full, 2)} />
        <details>
          <summary className="cursor-pointer text-xs text-text-dim">Show the full profile</summary>
          <div className="mt-1">
            <Diff label="Full profile" lines={full} />
          </div>
        </details>
      </div>
    );
  }
  // skill
  const files = p.payload.files ?? null;
  const fileNames = files
    ? [...new Set([...Object.keys(current?.files ?? {}), ...Object.keys(files)])].sort()
    : [];
  const front = frontmatterOf(p.payload.skillMd ?? "");
  return (
    <div className="flex flex-col gap-2">
      {front && (
        <pre
          className="rounded-md border border-border bg-bg-muted p-2 font-mono text-[12px] whitespace-pre-wrap break-words"
          data-testid="skill-frontmatter"
        >
          <PlainText text={front} />
        </pre>
      )}
      <div className="text-xs text-text-dim" data-testid="skill-files">
        <span className="font-medium text-text">Files: </span>
        SKILL.md
        {fileNames.map((f) => (
          <span key={f}>
            {", "}
            <PlainText text={f} />
            {files && files[f] === undefined
              ? " (removed)"
              : current?.files?.[f] === undefined
                ? " (new)"
                : " (changed)"}
          </span>
        ))}
      </div>
      <details>
        <summary className="cursor-pointer text-xs text-text-dim">Show the diff</summary>
        <div className="mt-1 flex flex-col gap-2">
          <Diff label="SKILL.md diff" lines={full} />
          {fileNames.map((f) => (
            <Diff
              key={f}
              label={`File ${f} diff`}
              lines={lineDiff(current?.files?.[f] ?? "", files?.[f] ?? "")}
            />
          ))}
        </div>
      </details>
    </div>
  );
}

export function ProposalCard({
  row,
  authorName,
  onDone,
  selected,
  onSelect,
  highlighted = false,
}: {
  row: ProposalRow;
  /** Who asks: the device's display name (src/core/device-name.ts). */
  authorName: string;
  onDone: () => void;
  selected?: boolean;
  onSelect?: (on: boolean) => void;
  highlighted?: boolean;
}) {
  const p = row.proposal;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(editableText(p));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ProposalRow["current"]>(
    row.conflict ? row.current : null
  );
  const pending = row.status === "pending";
  const current = conflict ?? row.current;
  const hasConflict = Boolean(conflict || row.conflict);
  const warnings = hiddenContentWarnings(
    [
      p.source,
      proposedText(p, current),
      p.payload.line ?? "",
      ...Object.values(p.payload.files ?? {}),
    ].join("\n")
  );
  const where = targetWhere(p);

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
        current?: ProposalRow["current"];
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
      id={`inbox-item-${p.id}`}
      className={`flex flex-col gap-3 rounded-lg border bg-bg p-4 sm:p-5 min-w-0 ${
        highlighted ? "border-accent ring-2 ring-accent/30" : "border-border"
      }`}
      aria-label={`Proposal ${p.id}`}
      data-testid="inbox-item"
      data-kind={p.type}
    >
      <div className="flex items-start gap-3">
        {onSelect && (
          <input
            type="checkbox"
            className="mt-1"
            aria-label={`Select proposal ${p.id} for batch acceptance`}
            checked={selected === true}
            onChange={(e) => onSelect(e.target.checked)}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <TypeChip type={p.type} />
            <h3 className="text-[15px] font-medium text-text break-words">
              <PlainText text={proposalSummary(p)} />
            </h3>
            {!pending && (
              <span className="text-xs text-text-muted">{PROPOSAL_STATUS_LABEL[row.status]}</span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-text-muted break-words">
            Asked by <span className="text-text-dim">{authorName}</span> · {when(p.createdAt)}
            {where ? (
              <>
                {" · "}
                <PlainText text={where} />
              </>
            ) : null}
          </p>
        </div>
      </div>

      <ProposalChange row={row} current={current} />

      <p className="text-xs break-words">
        <span className="font-medium text-text-dim">Why (source, claimed by the agent): </span>
        <span className="whitespace-pre-wrap text-text-dim" data-testid="source">
          <PlainText text={p.source} />
        </span>
      </p>
      {warnings.length > 0 && (
        <p role="alert" className="text-xs text-orange-dark">
          Hidden content: {warnings.join("; ")}.
        </p>
      )}
      {pending && current && hasConflict && (
        <p role="alert" className="text-xs text-red">
          Conflict: the {p.type} changed since this proposal was made. Nothing can be written; the
          change above is shown against the current version.
          {current.note ? ` ${current.note}` : ""}
        </p>
      )}
      {pending && row.currentError && (
        <p className="text-xs text-red">The current version cannot be read: {row.currentError}</p>
      )}
      {row.decision && (
        <p className="text-xs text-text-muted">
          {PROPOSAL_STATUS_LABEL[row.decision.status]} {when(row.decision.decidedAt)}:{" "}
          {row.decision.outcome}
        </p>
      )}
      {pending && editing && (
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" htmlFor={`edit-${p.id}`}>
            {p.type === "skill"
              ? "Instructions to apply"
              : p.type === "fact"
                ? "Fact to apply"
                : "Profile to apply"}
          </label>
          <textarea
            id={`edit-${p.id}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={p.type === "fact" ? 3 : 12}
            className="w-full rounded-md border border-border bg-bg p-2 font-mono text-[12px]"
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
                disabled={busy || hasConflict}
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
                disabled={busy || hasConflict}
                onClick={() => void decide("accept")}
              >
                Accept
              </button>
              <button
                type="button"
                className={BTN}
                disabled={busy || hasConflict}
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
        <p role="status" className="text-xs text-red">
          {message}
        </p>
      )}
    </li>
  );
}
