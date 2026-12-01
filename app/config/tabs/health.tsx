"use client";

/**
 * OBS-05: /config Health tab.
 *
 * Renders the combined live state from /api/health + /api/admin/status
 * in one view so a cold-start operator can diagnose rehydrate health
 * without tailing logs. Auto-refreshes every 15s.
 *
 * Sections:
 *   - Server (UX audit U21, moved from the Overview): connector health,
 *     updates, counters, version, MCP endpoint, recent tool calls
 *   - Bootstrap state (active | pending | error)
 *   - KV reachability + last rehydrate timestamp
 *   - Destructive env var warnings (complements the dashboard banner)
 *   - Rehydrate counter (total + last 24h)
 *   - KV latency samples (ring buffer, last ≤20)
 *   - Environment presence checklist
 *   - Scheduled jobs (D-07): last run of each Vercel cron, failing / overdue
 */

import { useCallback, useEffect, useState } from "react";
import { BADGE_TONES } from "../../components/list-rows";
import { MetricsSection } from "./health/MetricsSection";
import { ServerSection } from "./health/server-section";
import { SecretsSection } from "./health/secrets-section";

interface HealthBody {
  ok: boolean;
  version: string;
  /** Absent when the request was not signed in (A-02: public probes get `{ ok, version }`). */
  bootstrap?: { state: string };
  kv?: { reachable: boolean; lastRehydrateAt: string | null };
  warnings?: Array<{ code: string; var: string; message: string }>;
}

interface CronStatus {
  name: string;
  path: string;
  schedule: string;
  state: "ok" | "failing" | "overdue" | "never";
  lastRun: { at: string; ok: boolean; status: number; reason: string; auth: string } | null;
  /** Last refused call that looked like Vercel Cron's (never the last run). */
  lastRefusal?: { at: string; status: number; reason: string } | null;
}

interface AdminStatusBody {
  version?: string;
  crons?: CronStatus[];
  cronSecretSet?: boolean;
  commitSha?: string | null;
  totalTools?: number;
  packs?: Array<{ id: string; enabled: boolean }>;
  firstRun?: {
    rehydrateCount: { total: number; last24h: number };
    kvLatencySamples: Array<{ at: string; op: string; durationMs: number }>;
    envPresent: Record<string, boolean>;
  };
}

const REFRESH_MS = 15_000;

function Block({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-bg-card px-4 py-3">
      <h3 className="text-sm font-semibold text-text mb-2">{title}</h3>
      {children}
    </section>
  );
}

type Tone = "ok" | "warn" | "bad" | "dim";

// UX 2026-11: the dashboard's one set of state colours (ok / wait / stop).
const BADGE: Record<Tone, string> = {
  ok: BADGE_TONES.ok,
  warn: BADGE_TONES.warn,
  bad: BADGE_TONES.bad,
  dim: BADGE_TONES.muted,
};

function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 font-mono text-xs ${BADGE[tone]}`}
    >
      {children}
    </span>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-text-muted">{children}</p>;
}

/** Two-column definition grid (label, value). */
function Grid({ children }: { children: React.ReactNode }) {
  return (
    <dl className="grid grid-cols-[minmax(8rem,11rem)_1fr] gap-x-4 gap-y-1.5 text-sm">
      {children}
    </dl>
  );
}

const CRON_TONE: Record<CronStatus["state"], Tone> = {
  ok: "ok",
  failing: "bad",
  overdue: "warn",
  never: "dim",
};

function CronRow({ cron }: { cron: CronStatus }) {
  const last = cron.lastRun;
  const refusal = cron.lastRefusal;
  const showRefusal = refusal && (!last || Date.parse(refusal.at) > Date.parse(last.at));
  return (
    <>
      <dt className="font-mono text-text-dim">{cron.name}</dt>
      <dd className="flex flex-wrap items-center gap-2">
        <Badge tone={CRON_TONE[cron.state]}>
          {cron.state === "never" ? "no run yet" : cron.state}
        </Badge>
        <span className="text-text-muted">
          {last
            ? `${new Date(last.at).toLocaleString()} · ${last.reason} (${last.status})`
            : `schedule ${cron.schedule} (UTC)`}
        </span>
        {showRefusal && refusal && (
          <span className="text-text-muted">
            {`refused call ${new Date(refusal.at).toLocaleString()} · ${refusal.reason} (${refusal.status})`}
          </span>
        )}
      </dd>
    </>
  );
}

export interface HealthTabProps {
  /** Phase 53: true when the operator has no tenant cookie (root scope). */
  rootScope?: boolean;
  /** Phase 53: tenant IDs from MCP_AUTH_TOKEN_* env var discovery. */
  tenantIds?: string[];
}

export function HealthTab({ rootScope = true, tenantIds = [] }: HealthTabProps = {}) {
  const [health, setHealth] = useState<HealthBody | null>(null);
  const [status, setStatus] = useState<AdminStatusBody | null>(null);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [lastRefreshAt, setLastRefreshAt] = useState<Date | null>(null);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const h = (await fetch("/api/health").then((r) => r.json())) as HealthBody;
      setHealth(h);
    } catch {
      // silent-swallow-ok: UI retries on next interval; a fetch error does not mean the endpoint is unhealthy
    }
    try {
      const res = await fetch("/api/admin/status", { credentials: "include" });
      if (res.status === 401) {
        setAdminError("admin auth required");
        setStatus(null);
      } else {
        const s = (await res.json()) as AdminStatusBody;
        setStatus(s);
        setAdminError(null);
      }
    } catch {
      // silent-swallow-ok: UI retries on next interval
    }
    setLastRefreshAt(new Date());
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(t);
  }, [refresh]);

  const bootstrapState = health?.bootstrap?.state;
  const bootstrapTone: Tone =
    bootstrapState === "active" ? "ok" : bootstrapState === "pending" ? "warn" : "bad";
  const packs = status?.packs ?? [];

  return (
    <div className="max-w-5xl space-y-8">
      <p className="text-xs text-text-muted">
        Auto-refresh every {REFRESH_MS / 1000}s
        {lastRefreshAt && ` · last ${lastRefreshAt.toLocaleTimeString()}`}
      </p>

      <ServerSection
        baseUrl={origin}
        totalTools={status?.totalTools ?? 0}
        enabledCount={packs.filter((p) => p.enabled).length}
        connectorCount={packs.length}
        version={status?.version ?? health?.version ?? "—"}
        commitSha={status?.commitSha ?? undefined}
      />

      <section aria-labelledby="instance-title" className="space-y-3">
        <h2 id="instance-title" className="text-[19px] font-bold tracking-[-0.02em] text-text">
          Instance
        </h2>

        <SecretsSection />

        <Block title="Bootstrap and storage">
          <Grid>
            <dt className="text-text-dim">Bootstrap state</dt>
            <dd>
              {bootstrapState ? (
                <Badge tone={bootstrapTone}>{bootstrapState}</Badge>
              ) : (
                <Badge tone="dim">loading…</Badge>
              )}
            </dd>
            <dt className="text-text-dim">Version</dt>
            <dd className="font-mono">{health?.version ?? "—"}</dd>
            <dt className="text-text-dim">KV reachable</dt>
            <dd>
              {health?.kv ? (
                health.kv.reachable ? (
                  <Badge tone="ok">reachable</Badge>
                ) : (
                  <Badge tone="bad">unreachable</Badge>
                )
              ) : (
                <Badge tone="dim">loading…</Badge>
              )}
            </dd>
            <dt className="text-text-dim">Last rehydrate</dt>
            <dd className="font-mono text-text-muted">{health?.kv?.lastRehydrateAt ?? "never"}</dd>
          </Grid>
        </Block>

        {/* Warnings (destructive env vars) */}
        {health?.warnings && health.warnings.length > 0 && (
          <Block title={<span className="text-red">Active warnings</span>}>
            <ul className="list-disc pl-5 text-sm">
              {health.warnings.map((w) => (
                <li key={w.var}>
                  <code className="font-mono">{w.var}</code>: {w.message}
                </li>
              ))}
            </ul>
          </Block>
        )}

        {/* D-07: scheduled jobs (vercel.json crons) */}
        <Block title="Scheduled jobs">
          {adminError ? (
            <Muted>admin auth required</Muted>
          ) : status?.crons ? (
            <>
              <Grid>
                {status.crons.map((c) => (
                  <CronRow key={c.name} cron={c} />
                ))}
              </Grid>
              {status.crons.some((c) => c.state === "failing" || c.state === "overdue") && (
                <p className="mt-2 text-sm text-text-muted">
                  {status.cronSecretSet
                    ? "A job failed or has not run lately. Check that CRON_SECRET in your host matches the one Vercel sends, then look at the job's logs."
                    : "A job failed or has not run lately. On Vercel, Cron calls each job once a day; check the Cron Jobs page of your project."}
                </p>
              )}
            </>
          ) : (
            <Muted>loading…</Muted>
          )}
        </Block>

        {/* First-run diagnostics (admin-gated) */}
        <Block title="Rehydrate counters (24h sliding window)">
          {adminError ? (
            <Muted>admin auth required</Muted>
          ) : status?.firstRun ? (
            <Grid>
              <dt className="text-text-dim">Total</dt>
              <dd className="font-mono tabular-nums">{status.firstRun.rehydrateCount.total}</dd>
              <dt className="text-text-dim">Last 24h</dt>
              <dd className="font-mono tabular-nums">{status.firstRun.rehydrateCount.last24h}</dd>
            </Grid>
          ) : (
            <Muted>loading…</Muted>
          )}
        </Block>

        {/* KV latency samples */}
        <Block
          title={`KV latency samples ${status?.firstRun ? `(${status.firstRun.kvLatencySamples.length})` : ""}`}
        >
          {adminError ? (
            <Muted>admin auth required</Muted>
          ) : status?.firstRun ? (
            status.firstRun.kvLatencySamples.length === 0 ? (
              <Muted>no samples yet</Muted>
            ) : (
              <div
                className="overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="KV latency samples"
              >
                <table className="w-full font-mono text-[13px] tabular-nums">
                  <thead>
                    <tr className="text-left text-text-muted border-b border-border">
                      <th className="px-2 py-1 font-medium">timestamp</th>
                      <th className="px-2 py-1 font-medium">op</th>
                      <th className="px-2 py-1 font-medium text-right">duration</th>
                    </tr>
                  </thead>
                  <tbody>
                    {status.firstRun.kvLatencySamples
                      .slice()
                      .reverse()
                      .map((s, i) => (
                        <tr key={i}>
                          <td className="px-2 py-1 text-text-muted">{s.at}</td>
                          <td className="px-2 py-1">{s.op}</td>
                          <td className="px-2 py-1 text-right">{s.durationMs}ms</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            <Muted>loading…</Muted>
          )}
        </Block>

        {/* Env presence checklist */}
        <Block title="Environment variables (presence only — values never shown)">
          {adminError ? (
            <Muted>admin auth required</Muted>
          ) : status?.firstRun ? (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-x-3 gap-y-1 font-mono text-[13px]">
              {Object.entries(status.firstRun.envPresent).map(([k, v]) => (
                <li key={k} className="flex items-center gap-2">
                  <span aria-hidden="true" className={v ? "text-green font-bold" : "text-dot-off"}>
                    {v ? "●" : "○"}
                  </span>
                  <span className={v ? "text-text" : "text-text-muted"}>
                    {k}
                    <span className="sr-only">{v ? " (set)" : " (not set)"}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Muted>loading…</Muted>
          )}
        </Block>
      </section>

      {/* Phase 53 / OBS-06..11: Usage & health over time. */}
      <MetricsSection rootScope={rootScope} tenantIds={tenantIds} />
    </div>
  );
}
