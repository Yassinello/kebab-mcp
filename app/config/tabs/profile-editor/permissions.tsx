"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { OutlineIcon } from "../../../components/outline-icon";
import {
  stateCountsLabel,
  stateLabel,
  toolDisplayTitle,
  type PermissionConnector,
  type ToolRow,
  type ToolRule,
} from "./api";
import { StateDot, StatePicker } from "./state-picker";

/** The state a row shows: the staged edit, else the server's. */
export function rowState(row: ToolRow, edits: Record<string, ToolRule>): ToolRule {
  return edits[row.name] ?? row.state;
}

/** The common state of the rows a group selector changes (null = mixed). */
export function commonState(rows: ToolRow[], edits: Record<string, ToolRule>): ToolRule | null {
  const states = new Set(rows.map((r) => rowState(r, edits)));
  return states.size === 1 ? [...states][0]! : null;
}

function matches(row: ToolRow, q: string): boolean {
  if (!q) return true;
  const hay = `${row.title} ${row.name} ${row.description}`.toLowerCase();
  return hay.includes(q);
}

/** "6 always allowed · 2 ask you · 1 blocked". */
export function summary(rows: ToolRow[], edits: Record<string, ToolRule>): string {
  const n = { allow: 0, approval: 0, blocked: 0 };
  for (const r of rows) n[rowState(r, edits)] += 1;
  return stateCountsLabel(n) || "No tools";
}

/**
 * The permission grid (spec §6.2 "Permissions"): one collapsible block per
 * connector — "Your brain" first — with an on/off switch, then two groups,
 * Read-only tools and Write tools, each with a group selector and one row
 * per tool. Connectors that are not set up are listed at the bottom.
 */
export function PermissionGrid({
  groups,
  edits,
  isEnabled,
  onRule,
  onGroupRule,
  onToggle,
  noApproval,
}: {
  groups: PermissionConnector[];
  edits: Record<string, ToolRule>;
  isEnabled: (g: PermissionConnector) => boolean;
  onRule: (tools: string[], state: ToolRule) => void;
  /** Sets the rule of a whole group (`<connector>:read|write`). */
  onGroupRule?: (key: string, state: ToolRule) => void;
  onToggle: (g: PermissionConnector, on: boolean) => void;
  noApproval: boolean;
}) {
  const [query, setQuery] = useState("");
  const searchId = useId();
  const q = query.trim().toLowerCase();

  const brain = groups.filter((g) => g.id === "brain");
  const others = groups.filter((g) => g.id !== "brain");
  const ready = [...brain, ...others.filter((g) => g.configured)];
  const notSetUp = others.filter((g) => !g.configured);

  const shown = ready.filter(
    (g) =>
      !q || g.label.toLowerCase().includes(q) || [...g.read, ...g.write].some((r) => matches(r, q))
  );

  return (
    <div className="space-y-3">
      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          Search tools
        </label>
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted">
          <OutlineIcon name="search" size={16} />
        </span>
        <input
          id={searchId}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search tools"
          className="w-full rounded-md border border-border bg-bg py-2 pl-9 pr-3 text-sm text-text focus-visible:outline-3 focus-visible:outline-accent"
        />
      </div>

      {shown.length === 0 && (
        <p className="text-sm text-text-muted" role="status">
          No tool matches “{query.trim()}”.
        </p>
      )}

      <ul className="space-y-2" aria-label="Connectors">
        {shown.map((g) => (
          <ConnectorBlock
            key={g.id}
            group={g}
            edits={edits}
            enabled={isEnabled(g)}
            query={q}
            onRule={onRule}
            {...(onGroupRule && g.id !== "brain"
              ? {
                  onGroupRule: (kind: "read" | "write", st: ToolRule) =>
                    onGroupRule(`${g.id}:${kind}`, st),
                }
              : {})}
            onToggle={(on) => onToggle(g, on)}
            noApproval={noApproval}
          />
        ))}
      </ul>

      {notSetUp.length > 0 && !q && <NotSetUp groups={notSetUp} />}
    </div>
  );
}

function ConnectorBlock({
  group: g,
  edits,
  enabled,
  query,
  onRule,
  onGroupRule,
  onToggle,
  noApproval,
}: {
  group: PermissionConnector;
  edits: Record<string, ToolRule>;
  enabled: boolean;
  query: string;
  onRule: (tools: string[], state: ToolRule) => void;
  onGroupRule?: (kind: "read" | "write", state: ToolRule) => void;
  onToggle: (on: boolean) => void;
  noApproval: boolean;
}) {
  const isBrain = g.id === "brain";
  const [openState, setOpen] = useState(isBrain);
  const panelId = useId();
  const all = [...g.read, ...g.write];
  // A search opens every block that has a match.
  const open = (openState || !!query) && enabled;
  const label = isBrain ? "Your brain" : g.label;

  return (
    <li className="rounded-lg border border-border bg-bg-card" data-connector={g.id}>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          disabled={!enabled}
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-default"
        >
          <span
            aria-hidden="true"
            className={`text-text-muted transition-transform ${open ? "rotate-90" : ""} ${enabled ? "" : "opacity-40"}`}
          >
            <OutlineIcon name="chevron" size={16} />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-text">{label}</span>
            <span className="block truncate text-xs text-text-muted">
              {enabled ? summary(all, edits) : "Not used by this profile"}
            </span>
          </span>
        </button>
        {!isBrain && (
          <Switch checked={enabled} onChange={onToggle} label={`Use ${g.label} in this profile`} />
        )}
      </div>
      {open && (
        <div id={panelId} className="border-t border-border px-3 pb-3">
          {isBrain && (
            <p className="pt-2 text-xs text-text-muted" data-testid="brain-hint">
              Only the tools that change your brain. Reading your notes and facts: see Memory Vault
              and Facts below.
            </p>
          )}
          <ToolGroup
            title="Read-only tools"
            connector={label}
            rows={g.read}
            edits={edits}
            query={query}
            onRule={onRule}
            {...(onGroupRule ? { onGroup: (st: ToolRule) => onGroupRule("read", st) } : {})}
            noApproval={noApproval}
          />
          <ToolGroup
            title="Write tools"
            connector={label}
            rows={g.write}
            edits={edits}
            query={query}
            onRule={onRule}
            {...(onGroupRule ? { onGroup: (st: ToolRule) => onGroupRule("write", st) } : {})}
            noApproval={noApproval}
          />
        </div>
      )}
    </li>
  );
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent ${
        checked ? "border-accent bg-accent" : "border-border bg-bg-soft"
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-4 w-4 rounded-full shadow transition-transform ${
          checked ? "translate-x-6 bg-on-accent" : "translate-x-1 bg-text-muted"
        }`}
      />
    </button>
  );
}

function ToolGroup({
  title,
  connector,
  rows,
  edits,
  query,
  onRule,
  onGroup,
  noApproval,
}: {
  title: string;
  connector: string;
  rows: ToolRow[];
  edits: Record<string, ToolRule>;
  query: string;
  onRule: (tools: string[], state: ToolRule) => void;
  /** Also stores the rule for the whole group (tools the app adds later). */
  onGroup?: (state: ToolRule) => void;
  noApproval: boolean;
}) {
  const headingId = useId();
  const visible = rows.filter((r) => matches(r, query));
  if (visible.length === 0) return null;
  const changeable = rows.filter((r) => !r.locked);
  const common = commonState(changeable, edits);
  // A state is off for the group only when no row of it can take it.
  const groupUnavailable: Partial<Record<ToolRule, string>> = {};
  for (const st of ["allow", "approval", "blocked"] as const) {
    if (changeable.length > 0 && changeable.every((r) => r.unavailable?.[st])) {
      groupUnavailable[st] = changeable[0]!.unavailable![st]!;
    }
  }

  return (
    <div role="group" aria-labelledby={headingId} className="pt-3">
      <div className="flex items-center justify-between gap-3 pb-1.5">
        <h3
          id={headingId}
          className="text-xs font-semibold uppercase tracking-wide text-text-muted"
        >
          {title}
        </h3>
        {changeable.length > 0 && !query && (
          <StatePicker
            compact
            value={common}
            label={`All ${title.toLowerCase()} of ${connector}`}
            noApproval={noApproval}
            unavailable={groupUnavailable}
            onChange={(s) => {
              onRule(
                changeable.filter((r) => !r.unavailable?.[s]).map((r) => r.name),
                s
              );
              onGroup?.(s);
            }}
          />
        )}
      </div>
      <ul className="divide-y divide-border rounded-md border border-border">
        {visible.map((r) => (
          <ToolRowItem key={r.name} row={r} edits={edits} onRule={onRule} noApproval={noApproval} />
        ))}
      </ul>
    </div>
  );
}

function ToolRowItem({
  row,
  edits,
  onRule,
  noApproval,
}: {
  row: ToolRow;
  edits: Record<string, ToolRule>;
  onRule: (tools: string[], state: ToolRule) => void;
  noApproval: boolean;
}) {
  const state = rowState(row, edits);
  const title = toolDisplayTitle(row);
  const changed = edits[row.name] !== undefined && edits[row.name] !== row.state;
  return (
    <li className="flex items-start gap-3 px-3 py-2" data-tool={row.name}>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-[13px] font-medium text-text">
          <span className="truncate">{title}</span>
          {changed && (
            <span className="shrink-0 rounded bg-accent/10 px-1.5 text-[10px] font-semibold uppercase text-accent-ink">
              Changed
            </span>
          )}
        </p>
        {title !== row.name && (
          <p className="truncate font-mono text-[11px] text-text-muted" data-testid="tool-id">
            {row.name}
          </p>
        )}
        {row.description && (
          <p className="truncate text-xs text-text-dim" title={row.description}>
            {row.description}
          </p>
        )}
        {row.locked && (
          <p className="mt-0.5 text-xs text-text-muted" data-testid="lock-reason">
            {row.lockReason ?? "This limit cannot be changed."}
          </p>
        )}
        {row.ownApproval && state !== "blocked" && (
          <p className="mt-0.5 text-xs text-text-muted">
            Emails and messages also follow Review before sending
          </p>
        )}
      </div>
      {row.locked ? (
        <span
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-bg-muted px-2.5 py-1.5 text-[13px] text-text-dim"
          title={row.lockReason ?? undefined}
        >
          <OutlineIcon name="lock" size={14} />
          <span className="sr-only">Locked: </span>
          <StateDot state={state} />
          <span className="whitespace-nowrap">{stateLabel(state)}</span>
        </span>
      ) : (
        <StatePicker
          value={state}
          label={`Permission for ${title}`}
          noApproval={noApproval}
          unavailable={row.unavailable ?? {}}
          onChange={(s) => onRule([row.name], s)}
        />
      )}
    </li>
  );
}

function NotSetUp({ groups }: { groups: PermissionConnector[] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="pt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 rounded text-sm font-medium text-text-dim hover:text-text focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span aria-hidden="true" className={`transition-transform ${open ? "rotate-90" : ""}`}>
          <OutlineIcon name="chevron" size={14} />
        </span>
        Not set up ({groups.length})
      </button>
      {open && (
        <div id={panelId} className="mt-2">
          <p className="text-xs text-text-muted mb-2">
            These apps are not connected to your hub yet. Set one up and its tools appear here.
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {groups.map((g) => (
              <li
                key={g.id}
                className="rounded-full border border-border px-2.5 py-0.5 text-xs text-text-dim"
              >
                {g.label}
              </li>
            ))}
          </ul>
          <Link
            href="/config?tab=connectors"
            className="mt-2 inline-block text-sm font-medium text-accent-ink hover:underline"
          >
            Set up connectors
          </Link>
        </div>
      )}
    </div>
  );
}
