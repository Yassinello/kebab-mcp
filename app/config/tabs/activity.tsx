"use client";

/**
 * AGT-07 / UX audit 2026-11 (U2–U5) — /config → Activity: what each
 * unattended assistant did, from its audit trail. What waits for a
 * decision lives in the Inbox (app/config/tabs/inbox.tsx); the old
 * `?tab=approvals` URL opens this tab.
 *
 *   - one section per assistant, newest first: when, what (tool or kind),
 *     effect, outcome and a target without content (note path, web host,
 *     preview or proposal id);
 *   - U5: the outcome says what happened ("Proposed", "Waiting for you",
 *     "Refused"…, app/config/tabs/activity-outcome.ts);
 *   - U4: a proposal or preview id links to its Inbox item;
 *   - U2: a table from 640 px, a list of cards below; long ids truncated in
 *     the middle with the full value in a title.
 *
 * Everything shown is metadata: the audit never holds message text or
 * arguments. Values are rendered as plain text.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { toMsg } from "@/core/error-utils";
import { deviceDisplayName } from "@/core/device-name";
import {
  activityRows,
  truncateMiddle,
  type ActivityEvent,
  type ActivityRow,
  type OutcomeTone,
  type PreviewStatus,
} from "./activity-outcome";

interface ApprovalEntry {
  id: string;
  status: PreviewStatus;
}

interface DeviceInfo {
  tokenId: string;
  deviceId?: string | null;
  label: string;
}

const KIND_LABEL: Record<ActivityEvent["kind"], string> = {
  tool_call: "Tool",
  approval: "Approval",
  proposal: "Proposal",
  egress: "Web host",
};

const EFFECT_LABEL: Record<string, string> = {
  read: "read",
  memory: "memory",
  outbound: "outgoing",
  external: "app change",
  open: "change",
};

const TONE_CLASS: Record<OutcomeTone, string> = {
  ok: "text-green",
  wait: "text-accent",
  warn: "text-orange-dark",
  off: "text-text-dim",
};

function when(ms: number | string): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime())
    ? String(ms)
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function what(ev: ActivityEvent): string {
  return ev.tool ?? KIND_LABEL[ev.kind] ?? ev.kind;
}

/** The target: a link to the Inbox item, and what is left of it. */
function Target({ row }: { row: ActivityRow }) {
  const t = row.event.target;
  if (!t) return null;
  return (
    <span className="min-w-0 break-words text-text-dim">
      {row.link && (
        <a
          href={row.link.href}
          title={row.link.id}
          className="font-mono text-[12px] text-accent underline underline-offset-2 hover:no-underline"
        >
          {truncateMiddle(row.link.id)}
        </a>
      )}
      {row.rest && (
        <span title={row.rest} className={row.link ? "ml-1.5" : ""}>
          {row.rest.length > 48 ? truncateMiddle(row.rest, 48) : row.rest}
        </span>
      )}
    </span>
  );
}

function Outcome({ row }: { row: ActivityRow }) {
  return (
    <span className={`font-medium ${TONE_CLASS[row.tone]}`} data-outcome={row.label}>
      {row.label}
      {row.event.reason && row.label === "Refused" ? (
        <span className="font-normal text-text-muted"> ({row.event.reason})</span>
      ) : null}
    </span>
  );
}

export function ActivityTab() {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [approvals, setApprovals] = useState<ApprovalEntry[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [waiting, setWaiting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [e, a, d, s] = await Promise.all([
        fetch("/api/admin/audit/devices?limit=300", { credentials: "include" }),
        fetch("/api/admin/approvals", { credentials: "include" }).catch(() => null),
        fetch("/api/admin/devices", { credentials: "include" }).catch(() => null),
        fetch("/api/admin/inbox/summary", { credentials: "include" }).catch(() => null),
      ]);
      if (!e.ok) throw new Error(`HTTP ${e.status}`);
      const audit = (await e.json()) as { events?: ActivityEvent[] };
      setEvents(audit.events ?? []);
      if (a?.ok) {
        const body = (await a.json()) as { pending?: ApprovalEntry[]; history?: ApprovalEntry[] };
        setApprovals([...(body.pending ?? []), ...(body.history ?? [])]);
      }
      if (d?.ok) {
        const body = (await d.json()) as { devices?: DeviceInfo[] };
        setDevices(body.devices ?? []);
      }
      if (s?.ok) {
        const body = (await s.json()) as { total?: number };
        setWaiting(typeof body.total === "number" ? body.total : null);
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

  const nameOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of devices) {
      const name = deviceDisplayName(d);
      m.set(d.tokenId, name);
      if (d.deviceId) m.set(d.deviceId, name);
    }
    return (id: string) => m.get(id) ?? deviceDisplayName({ deviceId: id });
  }, [devices]);

  const byDevice = useMemo(() => {
    const status = new Map(approvals.map((a) => [a.id, a.status]));
    const groups = new Map<string, ActivityEvent[]>();
    for (const ev of events) {
      const list = groups.get(ev.deviceId) ?? [];
      list.push(ev);
      groups.set(ev.deviceId, list);
    }
    return [...groups.entries()].map(
      ([deviceId, list]) => [deviceId, activityRows(list, (id) => status.get(id))] as const
    );
  }, [events, approvals]);

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-text-dim min-w-0">
          {waiting ? (
            <>
              {waiting} {waiting === 1 ? "thing waits" : "things wait"} for your decision.{" "}
              <a
                href="/config?tab=inbox"
                className="text-accent underline underline-offset-2 hover:no-underline"
              >
                Open the Inbox
              </a>
            </>
          ) : (
            "Every call of an unattended assistant, and what came of it."
          )}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="shrink-0 min-h-9 px-3 py-1.5 text-[13px] font-medium rounded-lg border border-border bg-bg text-text-dim hover:bg-bg-muted hover:text-text"
        >
          Refresh
        </button>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red">
          Could not load the activity: {error}
        </p>
      )}

      <section aria-labelledby="activity-devices" className="min-w-0">
        <h2 id="activity-devices" className="text-base font-semibold mb-1">
          Activity by assistant
        </h2>
        <p className="text-xs text-text-muted mb-4">
          Tool, effect, outcome and what it touched (a note path, a web host, an approval or
          proposal). Never what it sent. Reads are kept 14 days, everything else 90 days.
        </p>
        {loading && events.length === 0 ? (
          <p className="text-sm text-text-muted">Loading…</p>
        ) : byDevice.length === 0 ? (
          <div className="rounded-lg border border-border px-4 py-8 text-center">
            <p className="text-sm text-text-dim">
              No activity recorded: an unattended assistant&apos;s calls appear here.
            </p>
            <a
              href="/config?tab=devices"
              className="mt-3 inline-block text-sm text-accent underline underline-offset-2 hover:no-underline"
            >
              Set up an assistant in Devices
            </a>
          </div>
        ) : (
          byDevice.map(([deviceId, rows]) => (
            <details
              key={deviceId}
              open
              className="mb-3 rounded-lg border border-border min-w-0"
              data-testid="activity-device"
            >
              <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
                {nameOf(deviceId)}{" "}
                <span className="text-xs font-normal text-text-muted">
                  ({rows.length} events, last {when(rows[0]?.event.at ?? "")})
                </span>
              </summary>
              {/* U2: from 640 px, a table. */}
              <table className="hidden sm:table w-full table-fixed text-[13px]">
                <thead>
                  <tr className="text-left text-xs text-text-muted">
                    <th className="w-40 px-4 py-1 font-normal">When</th>
                    <th className="w-44 px-2 py-1 font-normal">What</th>
                    <th className="w-24 px-2 py-1 font-normal">Effect</th>
                    <th className="w-36 px-2 py-1 font-normal">Outcome</th>
                    <th className="px-2 py-1 font-normal">Target</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 50).map((row) => (
                    <tr key={row.event.id} className="border-t border-border align-top">
                      <td className="px-4 py-1.5 text-text-muted">{when(row.event.at)}</td>
                      <td className="px-2 py-1.5 break-words">{what(row.event)}</td>
                      <td className="px-2 py-1.5 text-text-muted">
                        {row.event.effect
                          ? (EFFECT_LABEL[row.event.effect] ?? row.event.effect)
                          : ""}
                      </td>
                      <td className="px-2 py-1.5">
                        <Outcome row={row} />
                      </td>
                      <td className="px-2 py-1.5">
                        <Target row={row} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {/* U2: below 640 px, one card per event. */}
              <ul className="sm:hidden divide-y divide-border border-t border-border">
                {rows.slice(0, 50).map((row) => (
                  <li
                    key={row.event.id}
                    className="flex flex-col gap-0.5 px-4 py-2.5 text-[13px] min-w-0"
                    data-testid="activity-card"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-medium break-words min-w-0">{what(row.event)}</span>
                      <Outcome row={row} />
                    </div>
                    <span className="text-xs text-text-muted">
                      {when(row.event.at)}
                      {row.event.effect
                        ? ` · ${EFFECT_LABEL[row.event.effect] ?? row.event.effect}`
                        : ""}
                    </span>
                    <span className="text-xs">
                      <Target row={row} />
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ))
        )}
      </section>
    </div>
  );
}
