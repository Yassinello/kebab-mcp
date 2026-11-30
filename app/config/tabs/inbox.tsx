"use client";

/**
 * Inbox (UX audit 2026-11, chantier 2) — everything that waits for the
 * owner, in ONE list, newest first:
 *   - outgoing actions an assistant prepared (previews, AGT-02 / TRU-04);
 *   - brain proposals: profile, fact, skill (PRP-04, MEM-02).
 *
 * Each item is a card (who asks, what, why, when, the change first) with
 * its actions — see inbox-approval-card.tsx and proposals.tsx. Decisions
 * use the existing routes and their checks; nothing new decides here.
 * Fact additions without conflict can be accepted together (the only
 * batch, POST /api/config/proposals/batch).
 *
 * U17: one segmented control for the type, and a separate "Show decided"
 * switch. U6: the "open from your own bookmark" reminder is a dismissible
 * callout. `?item=<id>` (links from the Activity tab, U4) highlights an
 * item and scrolls to it. The legacy `?tab=proposals` URL lands here.
 */
import { Cesar } from "../../components/cesar";
import { useCallback, useEffect, useMemo, useState } from "react";
import { deviceDisplayName, hasDeviceName } from "@/core/device-name";
import {
  BTN,
  PRIMARY,
  ProposalCard,
  isBatchableRow,
  type ProposalRow,
  type ProposalStats,
} from "./proposals";
import { ApprovalCard, type ApprovalItem } from "./inbox-approval-card";

/** Fired after a decision so the navigation badge refreshes at once. */
const INBOX_CHANGED_EVENT = "kebab:inbox-changed";

type TypeFilter = "all" | "approval" | "profile" | "fact" | "skill";

/**
 * "Needs your OK" holds every approval request: the messages an assistant
 * wants to send AND any other call a profile puts under Needs approval
 * (Profiles v3) — not only the sends.
 */
const TYPE_FILTERS: { id: TypeFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "approval", label: "Needs your OK" },
  { id: "profile", label: "Profile" },
  { id: "fact", label: "Facts" },
  { id: "skill", label: "Skills" },
];

const NOTICE_KEY = "kebab.inbox.bookmarkNoticeDismissed";

interface DeviceInfo {
  tokenId: string;
  deviceId?: string | null;
  label: string;
  /** Profiles v3 — the name of the profile it uses (null: custom settings). */
  profileName?: string | null;
  /** The key the instance was set up with. */
  main?: boolean;
}

/** A device's name: its label, "Main key" for an unnamed main key, else the fallback. */
function clientNameOf(d: DeviceInfo): string {
  if (d.main && !hasDeviceName(d.label)) return "Main key";
  return deviceDisplayName(d);
}

type Item =
  | { kind: "approval"; key: string; at: number; pending: boolean; approval: ApprovalItem }
  | {
      kind: "profile" | "fact" | "skill";
      key: string;
      at: number;
      pending: boolean;
      row: ProposalRow;
    };

function readItemParam(): string | null {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("item");
  return v && /^[A-Za-z0-9_]{1,64}$/.test(v) ? v : null;
}

export function InboxTab() {
  const [rows, setRows] = useState<ProposalRow[] | null>(null);
  const [stats, setStats] = useState<ProposalStats | null>(null);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [approvalHistory, setApprovalHistory] = useState<ApprovalItem[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<TypeFilter>("all");
  const [showDecided, setShowDecided] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const errors: string[] = [];
    const [p, a, d] = await Promise.all([
      fetch("/api/config/proposals", { credentials: "include" }).catch(() => null),
      fetch("/api/admin/approvals", { credentials: "include" }).catch(() => null),
      fetch("/api/admin/devices", { credentials: "include" }).catch(() => null),
    ]);
    if (p?.ok) {
      const data = (await p.json().catch(() => ({}))) as {
        proposals?: ProposalRow[];
        stats?: ProposalStats;
      };
      setRows(Array.isArray(data.proposals) ? data.proposals : []);
      setStats(data.stats ?? null);
    } else {
      errors.push(`proposals${p ? ` (HTTP ${p.status})` : ""}`);
      setRows((prev) => prev ?? []);
    }
    if (a?.ok) {
      const data = (await a.json().catch(() => ({}))) as {
        pending?: ApprovalItem[];
        history?: ApprovalItem[];
      };
      setApprovals(data.pending ?? []);
      setApprovalHistory(data.history ?? []);
    } else if (a && a.status !== 403) {
      // 403 root_only: a tenant-scoped admin has no outgoing actions here.
      errors.push(`outgoing actions (HTTP ${a.status})`);
    } else if (!a) {
      errors.push("outgoing actions");
    }
    if (d?.ok) {
      const data = (await d.json().catch(() => ({}))) as { devices?: DeviceInfo[] };
      setDevices(data.devices ?? []);
    }
    setError(errors.length ? `Could not load ${errors.join(" and ")}.` : null);
  }, []);

  useEffect(() => {
    // fire-and-forget OK: load errors are shown in the tab
    void load();
    try {
      setNoticeOpen(localStorage.getItem(NOTICE_KEY) !== "1");
    } catch {
      setNoticeOpen(true);
    }
    setFocusId(readItemParam());
  }, [load]);

  const refresh = useCallback(async () => {
    await load();
    if (typeof window !== "undefined") window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
  }, [load]);

  // Profiles v3: "Captain · Railway bot" — the profile first, when it has one.
  const nameOf = useMemo(() => {
    const m = new Map<string, DeviceInfo>();
    for (const d of devices) {
      m.set(d.tokenId, d);
      if (d.deviceId) m.set(d.deviceId, d);
    }
    return (
      id: string | null,
      label: string | null,
      known?: { profileName?: string | null; clientName?: string | null }
    ): string => {
      const d = id ? m.get(id) : undefined;
      const client =
        known?.clientName?.trim() ||
        (d ? clientNameOf(d) : deviceDisplayName({ label, deviceId: id }));
      const profile = known?.profileName?.trim() || d?.profileName || null;
      return profile ? `${profile} · ${client}` : client;
    };
  }, [devices]);

  const items: Item[] = useMemo(() => {
    const out: Item[] = [];
    for (const r of rows ?? []) {
      out.push({
        kind: r.proposal.type,
        key: r.proposal.id,
        at: Date.parse(r.proposal.createdAt) || 0,
        pending: r.status === "pending",
        row: r,
      });
    }
    for (const a of [...approvals, ...approvalHistory]) {
      out.push({
        kind: "approval",
        key: a.id,
        at: a.createdAt,
        // Approved but not yet sent: decided by the owner, nothing to do.
        pending: a.status === "pending",
        approval: a,
      });
    }
    return out.sort((x, y) => y.at - x.at);
  }, [rows, approvals, approvalHistory]);

  // A linked item that is already decided: show the decided ones.
  useEffect(() => {
    if (!focusId || rows === null) return;
    const it = items.find((i) => i.key === focusId);
    if (!it) return;
    if (!it.pending) setShowDecided(true);
    requestAnimationFrame(() => {
      document.getElementById(`inbox-item-${focusId}`)?.scrollIntoView?.({ block: "center" });
    });
  }, [focusId, rows, items]);

  const counts = useMemo(() => {
    const c: Record<TypeFilter, number> = { all: 0, approval: 0, profile: 0, fact: 0, skill: 0 };
    for (const i of items) {
      if (!i.pending) continue;
      c.all++;
      c[i.kind]++;
    }
    return c;
  }, [items]);

  const shown = items
    .filter((i) => type === "all" || i.kind === type)
    .filter((i) => (showDecided ? true : i.pending));
  const batchable = shown.flatMap((i) =>
    i.kind !== "approval" && isBatchableRow(i.row) ? [i.row] : []
  );
  const chosen = batchable.filter((r) => selected.has(r.proposal.id));

  const acceptSelected = async () => {
    setBatchBusy(true);
    setBatchMessage(null);
    try {
      const res = await fetch("/api/config/proposals/batch", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: chosen.map((r) => ({
            id: r.proposal.id,
            payloadDigest: r.proposal.payloadDigest,
            base: r.proposal.base,
          })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        results?: { id: string; ok: boolean; message?: string }[];
      };
      if (!res.ok || !data.ok) {
        setBatchMessage(data.message ?? data.error ?? `Failed (HTTP ${res.status}).`);
      } else {
        const failed = (data.results ?? []).filter((r) => !r.ok);
        const done = (data.results ?? []).length - failed.length;
        setBatchMessage(
          failed.length === 0
            ? `Accepted ${done} fact${done === 1 ? "" : "s"}.`
            : `Accepted ${done}; ${failed.length} not written (${failed
                .map((f) => f.message ?? f.id)
                .join("; ")}).`
        );
        setSelected(new Set());
        await refresh();
      }
    } catch {
      setBatchMessage("Network error: nothing was decided.");
    } finally {
      setBatchBusy(false);
    }
  };

  const dismissNotice = () => {
    setNoticeOpen(false);
    try {
      localStorage.setItem(NOTICE_KEY, "1");
    } catch {
      // localStorage unavailable — the callout is hidden for this page only
    }
  };

  return (
    <div className="flex flex-col gap-4 min-w-0">
      {noticeOpen && (
        <div
          role="note"
          aria-label="Safety reminder"
          className="flex items-start gap-3 rounded-lg border border-accent/30 bg-accent/5 px-4 py-3"
        >
          <p className="flex-1 text-sm text-text-dim">
            <span className="font-medium text-text">Open this page from your own bookmark.</span> It
            is the safe way to check what an assistant asks for: a link relayed by an assistant
            could imitate your instance.
          </p>
          <button
            type="button"
            onClick={dismissNotice}
            aria-label="Dismiss the reminder"
            className="shrink-0 rounded-md px-2 text-lg leading-none text-text-muted hover:bg-bg-muted hover:text-text"
          >
            ×
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="radiogroup"
          aria-label="Type"
          className="inline-flex max-w-full overflow-x-auto rounded-lg border border-border bg-bg-muted p-0.5"
        >
          {TYPE_FILTERS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={type === t.id}
              onClick={() => setType(t.id)}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 min-h-8 text-[13px] font-medium ${
                type === t.id ? "bg-bg text-text shadow-sm" : "text-text-dim hover:text-text"
              }`}
            >
              {t.label}
              {counts[t.id] > 0 && (
                <span className="text-[11px] tabular-nums text-text-muted">{counts[t.id]}</span>
              )}
            </button>
          ))}
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-text-dim">
          <input
            type="checkbox"
            role="switch"
            aria-checked={showDecided}
            checked={showDecided}
            onChange={(e) => setShowDecided(e.target.checked)}
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            className={`relative inline-block h-5 w-9 rounded-full border transition-colors peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent ${
              showDecided ? "border-accent bg-accent" : "border-border bg-bg-muted"
            }`}
          >
            <span
              className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-bg shadow transition-all ${
                showDecided ? "left-[18px]" : "left-0.5"
              }`}
            />
          </span>
          Show decided
        </label>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red">
          {error}
        </p>
      )}

      {batchable.length > 1 && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-bg-muted px-3 py-2 text-xs"
          data-testid="fact-batch"
        >
          <button
            type="button"
            className={BTN}
            onClick={() =>
              setSelected(
                chosen.length === batchable.length
                  ? new Set()
                  : new Set(batchable.map((r) => r.proposal.id))
              )
            }
          >
            {chosen.length === batchable.length ? "Clear selection" : "Select all new facts"}
          </button>
          <button
            type="button"
            className={PRIMARY}
            disabled={batchBusy || chosen.length === 0}
            onClick={() => void acceptSelected()}
          >
            Accept {chosen.length} selected fact{chosen.length === 1 ? "" : "s"}
          </button>
          <span className="text-text-muted">
            Only new facts without conflict can be accepted together.
          </span>
        </div>
      )}
      {batchMessage && (
        <p role="status" className="text-xs text-text-dim">
          {batchMessage}
        </p>
      )}

      {rows === null ? (
        <p className="text-sm text-text-muted">Loading…</p>
      ) : shown.length === 0 ? (
        <div
          className="rounded-lg border border-border bg-bg-card px-5 pb-10 pt-11 text-center"
          data-testid="inbox-empty"
        >
          {showDecided || type !== "all" ? (
            <>
              <Cesar pose="puzzled" size={120} className="mx-auto mb-2" />
              <p className="text-sm text-text-dim">Nothing here for this filter.</p>
            </>
          ) : (
            <>
              <Cesar pose="sleep" size={200} className="mx-auto mb-2" />
              <h2 className="text-[26px] font-extrabold leading-tight tracking-[-0.03em]">
                Nothing waiting. Good boy.
              </h2>
              <p className="mt-2 text-text-muted">
                Nothing waits for you: when an assistant prepares a message or proposes a change, it
                appears here.
              </p>
            </>
          )}
          <a
            href="/config?tab=activity"
            className="mt-3 inline-block text-sm text-accent-ink underline underline-offset-2 hover:no-underline"
          >
            See what your assistants did
          </a>
        </div>
      ) : (
        <ul aria-label="Inbox" className="flex flex-col gap-3">
          {shown.map((i) =>
            i.kind === "approval" ? (
              <ApprovalCard
                key={i.key}
                item={i.approval}
                authorName={nameOf(i.approval.deviceId, i.approval.requestedBy, i.approval)}
                onDone={() => void refresh()}
                highlighted={focusId === i.key}
              />
            ) : (
              <ProposalCard
                key={i.key}
                row={i.row}
                authorName={nameOf(i.row.proposal.author.deviceId, i.row.proposal.author.label)}
                onDone={() => void refresh()}
                highlighted={focusId === i.key}
                {...(batchable.length > 1 && isBatchableRow(i.row)
                  ? {
                      selected: selected.has(i.key),
                      onSelect: (on: boolean) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (on) next.add(i.key);
                          else next.delete(i.key);
                          return next;
                        }),
                    }
                  : {})}
              />
            )
          )}
        </ul>
      )}

      {stats && stats.total > 0 && (
        <p className="text-xs text-text-muted" data-testid="proposal-stats">
          Proposals: {stats.total - stats.pending} of {stats.total} processed (
          {Math.round((stats.processedRate ?? 0) * 100)}%) · {stats.accepted} accepted ·{" "}
          {stats.acceptedEdited} edited · {stats.rejected} refused
        </p>
      )}
    </div>
  );
}
