"use client";

import { useEffect, useState } from "react";
import { overviewDeviceName } from "@/core/device-label";

interface Item {
  name: string;
  count: number;
}
interface WeekUsage {
  week: string;
  total: number;
  notes: number;
  tools: Item[];
  skills: Item[];
  clients: Item[];
}

function delta(now: number, before: number | undefined): string {
  if (before === undefined) return "";
  const d = now - before;
  if (d === 0) return "same as last week";
  return `${d > 0 ? "+" : ""}${d} vs last week`;
}

/**
 * Kebab House phase 0 (USE-04) — "This week" card: calls, most loaded
 * skills, active clients, notes added, compared with last week.
 *
 * UX audit 2026-11 (U23): shown only once there is something to show; the
 * 8-week strip is compact and only drawn when at least two weeks had calls.
 */
export function UsageCard() {
  const [weeks, setWeeks] = useState<WeekUsage[] | null>(null);
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    let cancelled = false;
    // fire-and-forget OK: card stays in its loading state on failure
    void fetch("/api/config/usage?weeks=8", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled: boolean; weeks: WeekUsage[] } | null) => {
        if (cancelled || !d) return;
        setEnabled(d.enabled);
        setWeeks(d.weeks);
      })
      .catch(() => {
        // fire-and-forget OK: the card simply stays in its loading state
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const [cur, prev] = weeks ?? [];
  if (!enabled || !cur || cur.total === 0) return null;
  const activeWeeks = (weeks ?? []).filter((w) => w.total > 0).length;

  return (
    <section>
      <h2 className="text-[19px] font-bold tracking-[-0.02em] text-text mb-3">
        This week <span className="text-sm font-normal text-text-muted">· {cur.week}</span>
      </h2>
      <div className="border border-border rounded-lg bg-bg-card p-4">
        {
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <p className="num text-[34px] font-extrabold leading-none tracking-[-0.04em] text-text">
                {cur.total}
              </p>
              <p className="text-text-muted">tool calls · {delta(cur.total, prev?.total)}</p>
              <p className="num mt-2 text-2xl font-extrabold text-text">{cur.notes}</p>
              <p className="text-text-muted">notes added · {delta(cur.notes, prev?.notes)}</p>
            </div>
            <div>
              <p className="text-text-dim font-medium text-xs mb-1">Top skills</p>
              {cur.skills.length === 0 ? (
                <p className="text-text-muted">No skill loaded yet.</p>
              ) : (
                <ul className="space-y-0.5">
                  {cur.skills.slice(0, 5).map((s) => (
                    <li key={s.name} className="flex justify-between gap-2">
                      <span className="font-mono truncate">{s.name}</span>
                      <span className="text-text-muted tabular-nums">{s.count}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="text-text-dim font-medium text-xs mb-1">Clients</p>
              <ul className="space-y-0.5">
                {cur.clients.slice(0, 5).map((c) => (
                  <li key={c.name} className="flex justify-between gap-2">
                    <span className="truncate">{overviewDeviceName(c.name, "")}</span>
                    <span className="text-text-muted tabular-nums">{c.count}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        }
        {weeks && activeWeeks >= 2 && (
          <div className="mt-4 pt-3 border-t border-border">
            <p className="text-text-muted text-xs mb-1.5">Last 8 weeks</p>
            <div className="flex items-end gap-1 h-6" role="img" aria-label="Tool calls per week">
              {[...weeks].reverse().map((w) => {
                const max = Math.max(1, ...weeks.map((x) => x.total));
                return (
                  <div
                    key={w.week}
                    className="flex-1 bg-accent/70 rounded-sm min-h-[2px]"
                    style={{ height: `${Math.round((w.total / max) * 100)}%` }}
                    title={`${w.week}: ${w.total} calls, ${w.notes} notes`}
                  />
                );
              })}
            </div>
            <div className="flex justify-between text-[10px] text-text-muted mt-1">
              <span>{weeks[weeks.length - 1]?.week}</span>
              <span>{weeks[0]?.week}</span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
