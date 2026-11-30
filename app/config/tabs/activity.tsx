"use client";

/**
 * /config → Activity — one journal of what every AI client did with your
 * Doggybrain (AI clients, 2026-11; before, only Asks first clients).
 * What waits for a decision lives in the Inbox (app/config/tabs/inbox.tsx);
 * the old `?tab=approvals` URL opens this tab.
 *
 *   - newest first, grouped by day, one sentence per event in plain words
 *     ("Claude Desktop read your profile", "Captain proposed a fact") with
 *     its outcome (U5, app/config/tabs/activity-outcome.ts);
 *   - who: a dedicated key or a sign-in is named after its entry; on the
 *     main key, after the client detected on the call; with its profile
 *     first when it has one ("Captain · Railway bot", profiles v3);
 *   - filter by client, and "Errors only";
 *   - U4: a proposal or preview id links to its Inbox item;
 *   - a list at every width (no table, no horizontal scroll at 390 px).
 *
 * Everything shown is metadata: the audit never holds message text or
 * arguments. Values are rendered as plain text.
 */
import { Cesar } from "../../components/cesar";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toMsg } from "@/core/error-utils";
import { deviceDisplayName, hasDeviceName } from "@/core/device-name";
import {
  activityRows,
  dayKey,
  dayLabel,
  describeEvent,
  isErrorEvent,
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
  main?: boolean;
  /** Profiles v3 — the name of the profile it uses (null: custom settings). */
  profileName?: string | null;
}

const TONE_CLASS: Record<OutcomeTone, string> = {
  ok: "text-green",
  wait: "text-accent-ink",
  warn: "text-orange-dark",
  off: "text-text-dim",
};

const PAGE = 150;

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** The target: a link to the Inbox item, and what is left of it. */
function Target({ row }: { row: ActivityRow }) {
  const t = row.event.target;
  if (!t || row.event.kind === "egress") return null;
  return (
    <span className="min-w-0 break-all">
      {row.link && (
        <a
          href={row.link.href}
          title={row.link.id}
          className="font-mono text-[12px] text-accent-ink underline underline-offset-2 hover:no-underline"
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

interface JournalRow extends ActivityRow {
  actor: string;
  /** The key, when the actor is the client detected on it. */
  via: string | null;
}

export function ActivityTab() {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [approvals, setApprovals] = useState<ApprovalEntry[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [waiting, setWaiting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [client, setClient] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [shown, setShown] = useState(PAGE);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [e, a, d, s] = await Promise.all([
        fetch("/api/admin/audit/devices?limit=1000", { credentials: "include" }),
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

  const rows = useMemo((): JournalRow[] => {
    const byId = new Map<string, DeviceInfo>();
    for (const d of devices) {
      byId.set(d.tokenId, d);
      if (d.deviceId) byId.set(d.deviceId, d);
    }
    const status = new Map(approvals.map((a) => [a.id, a.status]));
    return activityRows(events, (id) => status.get(id)).map((row) => {
      const ev = row.event;
      const d = byId.get(ev.deviceId);
      const keyName = d
        ? d.main && !hasDeviceName(d.label)
          ? "Main key"
          : deviceDisplayName(d)
        : deviceDisplayName({ deviceId: ev.deviceId });
      // A dedicated key or a sign-in speaks under its own name; the main
      // key (shared by several clients) under the client of the call.
      const named = d !== undefined && !d.main && hasDeviceName(d.label);
      const who = named ? keyName : (ev.client ?? keyName);
      const via = who !== keyName ? keyName : null;
      const actor = d?.profileName ? `${d.profileName} · ${who}` : who;
      return { ...row, actor, via };
    });
  }, [events, approvals, devices]);

  const actors = useMemo(() => [...new Set(rows.map((r) => r.actor))].sort(), [rows]);
  const filtered = rows.filter(
    (r) => (!client || r.actor === client) && (!errorsOnly || isErrorEvent(r.event))
  );
  const days: [string, JournalRow[]][] = [];
  for (const r of filtered.slice(0, shown)) {
    const k = dayKey(r.event.at);
    const last = days[days.length - 1];
    if (last && last[0] === k) last[1].push(r);
    else days.push([k, [r]]);
  }

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-text-dim min-w-0">
          {waiting ? (
            <>
              {waiting} {waiting === 1 ? "thing waits" : "things wait"} for your decision.{" "}
              <a
                href="/config?tab=inbox"
                className="text-accent-ink underline underline-offset-2 hover:no-underline"
              >
                Open the Inbox
              </a>
            </>
          ) : (
            "What every AI client did with your Doggybrain, newest first."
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

      <section aria-labelledby="activity-journal" className="min-w-0">
        <h2 id="activity-journal" className="sr-only">
          Activity
        </h2>
        {rows.length > 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex min-w-0 items-center gap-2 text-sm text-text-dim">
              Client
              <select
                value={client}
                onChange={(e) => {
                  setClient(e.target.value);
                  setShown(PAGE);
                }}
                className="min-w-0 max-w-[14rem] rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-text"
              >
                <option value="">All clients</option>
                {actors.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-text-dim">
              <input
                type="checkbox"
                checked={errorsOnly}
                onChange={(e) => {
                  setErrorsOnly(e.target.checked);
                  setShown(PAGE);
                }}
              />
              Errors only
            </label>
          </div>
        )}
        {loading && events.length === 0 ? (
          <p className="flex items-center gap-3 text-sm text-text-muted">
            <Cesar pose="walk" size={56} animated />
            Loading…
          </p>
        ) : rows.length === 0 ? (
          <div className="rounded-lg border border-border bg-bg-card px-4 py-8 text-center text-sm text-text-dim">
            <Cesar pose="sleep" size={140} className="mx-auto mb-2" />
            <p>Nothing yet: every call an AI client makes to your Doggybrain will show up here.</p>
          </div>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-text-dim">Nothing matches these filters.</p>
        ) : (
          days.map(([k, list]) => (
            <div key={k} className="mb-5 min-w-0" data-testid="activity-day">
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-text-muted">
                {dayLabel(k)}
              </h3>
              <ul className="divide-y divide-border border-y border-border">
                {list.map((row) => (
                  <li
                    key={row.event.id}
                    className="flex min-w-0 gap-3 py-2.5 text-[13px]"
                    data-testid="activity-item"
                  >
                    <time
                      dateTime={row.event.at}
                      className="w-[4.5rem] shrink-0 whitespace-nowrap pt-px text-xs tabular-nums text-text-muted"
                    >
                      {timeOf(row.event.at)}
                    </time>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                        <p className="min-w-0 break-words text-text">
                          {describeEvent(row.event, row.actor, row.label)}
                        </p>
                        <span
                          className={`shrink-0 text-xs font-medium ${TONE_CLASS[row.tone]}`}
                          data-outcome={row.label}
                        >
                          {row.label}
                          {row.event.reason && row.label === "Refused" ? (
                            <span className="font-normal text-text-muted">
                              {" "}
                              ({row.event.reason})
                            </span>
                          ) : null}
                        </span>
                      </div>
                      <p className="mt-0.5 flex min-w-0 flex-wrap gap-x-2 text-xs text-text-muted">
                        <Target row={row} />
                        {row.via && <span>with {row.via}</span>}
                        {/* Only a slow call: "0 ms" on every line is noise. */}
                        {typeof row.event.durationMs === "number" &&
                          row.event.durationMs >= 1000 && (
                            <span className="tabular-nums">
                              {(row.event.durationMs / 1000).toFixed(1)} s
                            </span>
                          )}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
        {filtered.length > shown && (
          <button
            type="button"
            onClick={() => setShown((n) => n + PAGE)}
            className="min-h-9 px-3 py-1.5 text-[13px] font-medium rounded-lg border border-border bg-bg text-text-dim hover:bg-bg-muted hover:text-text"
          >
            Show older
          </button>
        )}
        {rows.length > 0 && (
          <p className="mt-4 text-xs text-text-muted">
            Only what each call touched (a note path, a web host, an approval or a proposal), never
            what it said. Reads are kept 14 days, everything else 90 days.
          </p>
        )}
      </section>
    </div>
  );
}
