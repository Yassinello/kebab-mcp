"use client";

/**
 * AGT-07 — /config → Approvals: what the AI clients asked the owner to
 * approve, and what each unattended assistant did.
 *
 *   - Waiting for you: pending previews, each with its decision link (the
 *     signed /approve/<id> page, where the owner sees the exact action and
 *     approves or rejects it). This tab, opened from the owner's own
 *     bookmark, is the safe path: an agent can relay a fake link (§7.8).
 *   - History: approved, rejected, executed and expired previews.
 *   - Activity: the audit trail of each device — tool, effect, outcome and
 *     a target without content (note path, hostname, preview id).
 *
 * Everything shown is metadata: the index and the audit never hold message
 * text or arguments. Values are rendered as plain text.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { toMsg } from "@/core/error-utils";

interface ApprovalEntry {
  id: string;
  tool: string;
  deviceId: string | null;
  requestedBy: string | null;
  tenant: string | null;
  status: "pending" | "approved" | "consumed" | "rejected" | "expired";
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
  consumedAt?: number;
  approvalUrl?: string;
}

interface AuditEvent {
  id: string;
  deviceId: string;
  at: string;
  kind: "tool_call" | "approval" | "proposal" | "egress";
  tool?: string;
  effect?: string;
  outcome: string;
  target?: string;
  reason?: string;
}

interface DeviceInfo {
  tokenId: string;
  deviceId?: string | null;
  label: string;
}

const STATUS_LABEL: Record<ApprovalEntry["status"], string> = {
  pending: "Waiting",
  approved: "Approved, not used yet",
  consumed: "Approved and executed",
  rejected: "Rejected",
  expired: "Expired",
};

const OUTCOME_LABEL: Record<string, string> = {
  started: "Started",
  executed: "Done",
  failed: "Failed",
  refused: "Refused",
  approval_requested: "Asked for approval",
  created: "Created",
  approved: "Approved",
  rejected: "Rejected",
  consumed: "Executed",
  expired: "Expired",
  decided: "Decided",
  conflict: "Conflict",
  reached: "Reached",
};

const KIND_LABEL: Record<AuditEvent["kind"], string> = {
  tool_call: "Tool",
  approval: "Approval",
  proposal: "Proposal",
  egress: "Web host",
};

function when(ms: number | string): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime())
    ? String(ms)
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function requester(e: { requestedBy: string | null; deviceId: string | null }): string {
  if (e.requestedBy && !/^[a-f0-9]{8,}$/i.test(e.requestedBy)) return e.requestedBy;
  return e.deviceId ? `Device ${e.deviceId}` : "A local caller";
}

export function ApprovalsTab() {
  const [pending, setPending] = useState<ApprovalEntry[]>([]);
  const [history, setHistory] = useState<ApprovalEntry[]>([]);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [a, e, d] = await Promise.all([
        fetch("/api/admin/approvals", { credentials: "include" }),
        fetch("/api/admin/audit/devices?limit=300", { credentials: "include" }),
        fetch("/api/admin/devices", { credentials: "include" }),
      ]);
      if (!a.ok || !e.ok) throw new Error(`HTTP ${a.ok ? e.status : a.status}`);
      const approvals = (await a.json()) as { pending: ApprovalEntry[]; history: ApprovalEntry[] };
      const audit = (await e.json()) as { events: AuditEvent[] };
      setPending(approvals.pending ?? []);
      setHistory(approvals.history ?? []);
      setEvents(audit.events ?? []);
      if (d.ok) {
        const body = (await d.json()) as { devices?: DeviceInfo[] };
        setDevices(body.devices ?? []);
      }
    } catch (err) {
      setError(toMsg(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // fire-and-forget OK: initial fetch; errors are shown in the tab.
    void load();
  }, [load]);

  const labelOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of devices) {
      m.set(d.deviceId ?? d.tokenId, d.label);
      m.set(d.tokenId, d.label);
    }
    return (id: string | null) => (id ? (m.get(id) ?? `Device ${id}`) : "A local caller");
  }, [devices]);

  const byDevice = useMemo(() => {
    const groups = new Map<string, AuditEvent[]>();
    for (const ev of events) {
      const list = groups.get(ev.deviceId) ?? [];
      list.push(ev);
      groups.set(ev.deviceId, list);
    }
    return [...groups.entries()];
  }, [events]);

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-text-dim">
          Open this tab from your own bookmark: it is the safe way to check what an assistant asks
          for. A link relayed by an assistant could imitate your instance.
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="shrink-0 px-3 py-1.5 text-[13px] font-medium rounded-lg border border-border bg-bg text-text-dim hover:bg-bg-muted hover:text-text"
        >
          Refresh
        </button>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600">
          Could not load approvals: {error}
        </p>
      )}

      <section aria-labelledby="approvals-pending">
        <h2 id="approvals-pending" className="text-sm font-semibold mb-2">
          Waiting for you ({pending.length})
        </h2>
        {loading && pending.length === 0 ? (
          <p className="text-sm text-text-muted">Loading…</p>
        ) : pending.length === 0 ? (
          <p className="text-sm text-text-muted">Nothing to approve.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {pending.map((p) => (
              <li
                key={p.id}
                data-testid="approval-pending"
                className="flex flex-wrap items-center gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{p.tool}</p>
                  <p className="text-xs text-text-muted">
                    {requester({ requestedBy: p.requestedBy, deviceId: p.deviceId })} ·{" "}
                    {STATUS_LABEL[p.status]} · asked {when(p.createdAt)} · expires{" "}
                    {when(p.expiresAt)}
                  </p>
                </div>
                {p.approvalUrl && (
                  <a
                    href={p.approvalUrl}
                    className="px-3 py-1.5 text-[13px] font-medium rounded-lg bg-accent text-white hover:bg-accent/90"
                  >
                    Review and decide
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="approvals-history">
        <h2 id="approvals-history" className="text-sm font-semibold mb-2">
          History
        </h2>
        {history.length === 0 ? (
          <p className="text-sm text-text-muted">No decided approval in the last 30 days.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-text-muted">
                <th className="py-1 pr-3 font-normal">Tool</th>
                <th className="py-1 pr-3 font-normal">Asked by</th>
                <th className="py-1 pr-3 font-normal">Asked</th>
                <th className="py-1 font-normal">Outcome</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id} data-testid="approval-history" className="border-t border-border">
                  <td className="py-1.5 pr-3">{h.tool}</td>
                  <td className="py-1.5 pr-3">
                    {requester({ requestedBy: h.requestedBy, deviceId: h.deviceId })}
                  </td>
                  <td className="py-1.5 pr-3">{when(h.createdAt)}</td>
                  <td className="py-1.5">{STATUS_LABEL[h.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-labelledby="approvals-activity">
        <h2 id="approvals-activity" className="text-sm font-semibold mb-2">
          Activity by device
        </h2>
        <p className="text-xs text-text-muted mb-3">
          Every call of an unattended assistant: tool, effect, outcome and what it touched (a note
          path, a web host, an approval or proposal id). Never what it sent. Reads are kept 14 days,
          everything else 90 days.
        </p>
        {byDevice.length === 0 ? (
          <p className="text-sm text-text-muted">No activity recorded.</p>
        ) : (
          byDevice.map(([deviceId, list]) => (
            <details
              key={deviceId}
              open
              className="mb-3 rounded-lg border border-border"
              data-testid="activity-device"
            >
              <summary className="cursor-pointer px-4 py-2 text-sm font-medium">
                {labelOf(deviceId)}{" "}
                <span className="text-xs font-normal text-text-muted">
                  ({list.length} events, last {when(list[0]?.at ?? "")})
                </span>
              </summary>
              <table className="w-full text-[13px]">
                <tbody>
                  {list.slice(0, 50).map((ev) => (
                    <tr key={ev.id} className="border-t border-border">
                      <td className="px-4 py-1 text-text-muted whitespace-nowrap">{when(ev.at)}</td>
                      <td className="px-2 py-1">{KIND_LABEL[ev.kind] ?? ev.kind}</td>
                      <td className="px-2 py-1">{ev.tool ?? ""}</td>
                      <td className="px-2 py-1 text-text-muted">{ev.effect ?? ""}</td>
                      <td className="px-2 py-1">
                        {OUTCOME_LABEL[ev.outcome] ?? ev.outcome}
                        {ev.reason ? ` (${ev.reason})` : ""}
                      </td>
                      <td className="px-2 py-1 break-all text-text-dim">{ev.target ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ))
        )}
      </section>
    </div>
  );
}
