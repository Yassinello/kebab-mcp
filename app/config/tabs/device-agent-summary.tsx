"use client";

/**
 * AGT-11 — what the owner sees about one device in the Devices tab: its
 * level, how many tools it may use, its vault zones, its last call, today's
 * budget usage (for an unattended assistant) and its expiry. Suspend and
 * Resume sit next to it in the row.
 */
import { ACCESS_LEVEL_LABELS, type AccessLevel } from "@/core/access-levels";

export interface DeviceActivityView {
  lastCallAt: string | null;
  budget: { kind: string; used: number | null; limit: number | null }[];
}

export interface DeviceAgentFields {
  access?: AccessLevel | undefined;
  tools?: string[] | null | undefined;
  vaultWrite?: string[] | null | undefined;
  vaultRead?: string[] | null | undefined;
  expiresAt?: string | null | undefined;
  lastSeenAt: string | null;
  activity?: DeviceActivityView | null | undefined;
}

const BUDGET_LABEL: Record<string, string> = {
  outbound: "Approvals asked",
  proposals: "Proposals",
  external: "App changes",
  egress: "Web / paid calls",
  vaultWrites: "Note writes",
};

function fmt(iso: string | null | undefined): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  return Number.isFinite(t)
    ? new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "—";
}

function zones(list: string[] | null | undefined, none: string): string {
  if (list === null || list === undefined) return none;
  return list.length ? list.join(", ") : "nothing";
}

export function DeviceAgentSummary({ row }: { row: DeviceAgentFields }) {
  const access = row.access ?? "full";
  const assist = access === "assist";
  const items: [string, string][] = [
    ["Level", ACCESS_LEVEL_LABELS[access]],
    [
      "Allowed tools",
      row.tools === null || row.tools === undefined
        ? assist
          ? "No list: reads, and sends under approval"
          : "All tools of its level"
        : `${row.tools.length} listed`,
    ],
    [
      "Vault writes",
      zones(row.vaultWrite, assist ? "nothing (no write folder)" : "anywhere its level allows"),
    ],
    ["Vault reads", zones(row.vaultRead, "everything")],
    ["Last call", fmt(row.activity?.lastCallAt ?? row.lastSeenAt)],
    ["Expires", row.expiresAt ? fmt(row.expiresAt) : "never"],
  ];
  return (
    <div className="rounded-lg border border-border px-4 py-3" data-testid="device-agent-summary">
      <dl className="grid grid-cols-1 sm:grid-cols-[9rem_1fr] gap-x-4 gap-y-1 text-[13px]">
        {items.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-text-muted">{k}</dt>
            <dd className="text-text break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {row.activity && row.activity.budget.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-medium mb-1">Today&apos;s budget (UTC)</p>
          <ul className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[12px]">
            {row.activity.budget.map((b) => (
              <li key={b.kind} className="rounded-md bg-bg-muted px-2 py-1.5">
                <span className="block text-text-muted">{BUDGET_LABEL[b.kind] ?? b.kind}</span>
                <span className="font-medium" data-budget={b.kind}>
                  {b.used === null ? "?" : b.used}
                  {b.limit !== null ? ` / ${b.limit}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
