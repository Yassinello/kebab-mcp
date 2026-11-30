"use client";

/**
 * AGT-11 — what the owner sees about one device in the Devices tab: its
 * level, how many tools it may use, its vault zones, its last call, today's
 * budget usage (for an Asks first client) and its expiry. Suspend and
 * Resume sit next to it in the row. An Asks first client's "Vault writes"
 * line carries an "Edit" control (device-work-folder.tsx) when the row can
 * save it. A client on a profile (profiles v3) only shows its last call,
 * expiry and today's budget: its level, tools and folders are the profile's.
 */
import type { ReactNode } from "react";
import type { AccessLevel } from "@/core/access-levels";
import { ACCESS_LEVELS_GLOSSARY, BUDGETS_GLOSSARY, budgetLabel } from "../../components/glossary";
import { WorkFolderEditor } from "./device-work-folder";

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

export function DeviceAgentSummary({
  row,
  name = "",
  busy = false,
  onSaveWorkFolder,
  settingsOnProfile = false,
}: {
  row: DeviceAgentFields;
  /** The client uses a profile: what it may do is shown on the profile's page. */
  settingsOnProfile?: boolean | undefined;
  name?: string | undefined;
  busy?: boolean | undefined;
  /** Change the work folder of an Asks first client (after its confirmation). */
  onSaveWorkFolder?: ((folder: string) => Promise<void> | void) | undefined;
}) {
  const access = row.access ?? "full";
  const assist = access === "assist";
  const settings: [string, ReactNode][] = [
    ["Level", ACCESS_LEVELS_GLOSSARY[access].label],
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
      assist && onSaveWorkFolder ? (
        <WorkFolderEditor
          name={name}
          folders={row.vaultWrite ?? []}
          busy={busy}
          onSave={onSaveWorkFolder}
        />
      ) : (
        zones(row.vaultWrite, assist ? "nothing (no write folder)" : "anywhere its level allows")
      ),
    ],
    ["Vault reads", zones(row.vaultRead, "everything")],
  ];
  const items: [string, ReactNode][] = [
    ...(settingsOnProfile ? [] : settings),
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
      {!settingsOnProfile && (
        <p className="mt-2 text-xs text-text-muted">{ACCESS_LEVELS_GLOSSARY[access].description}</p>
      )}
      {row.activity && row.activity.budget.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-medium mb-1">Today&apos;s budget (UTC)</p>
          <ul className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[12px]">
            {row.activity.budget.map((b) => (
              <li
                key={b.kind}
                className="rounded-md bg-bg-muted px-2 py-1.5"
                title={BUDGETS_GLOSSARY[b.kind]?.description}
              >
                <span className="block text-text-muted">{budgetLabel(b.kind)}</span>
                <span className="font-medium tabular-nums" data-budget={b.kind}>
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
