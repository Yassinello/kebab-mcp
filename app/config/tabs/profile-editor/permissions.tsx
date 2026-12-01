"use client";

import { useId, useState, type ReactNode } from "react";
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

export type GridSectionId = "brain" | "connector" | "doggybrain";

/** The three groups of the grid, as the sidebar groups the dashboard. */
export const GRID_SECTIONS: readonly { id: GridSectionId; title: string; hint: string }[] = [
  {
    id: "brain",
    title: "Your brain",
    hint: "About you, your memory (notes and facts) and your skills.",
  },
  {
    id: "connector",
    title: "Connectors",
    hint: "The apps you connected. Turn one off to hide all its tools from this profile.",
  },
  {
    id: "doggybrain",
    title: "Doggybrain",
    hint: "The hub's own tools: views, setup, admin and observability.",
  },
];

/** The sub-sections of Your brain, in the sidebar's order; any other comes after. */
const BRAIN_SECTION_ORDER = ["About you", "Memory", "Skills"];

export function sectionOf(g: PermissionConnector): GridSectionId {
  return g.category === "brain" || g.category === "doggybrain" ? g.category : "connector";
}

/** A Your brain connector's sub-section: its `section`, else its own label. */
export function brainSectionOf(g: PermissionConnector): string {
  return g.section ?? g.label;
}

export interface GridLayout {
  /** Set-up connectors by grid section. */
  sections: Record<GridSectionId, PermissionConnector[]>;
  /** Connectors that are not set up (any section), shown last, folded. */
  notConnected: PermissionConnector[];
}

/**
 * Sort the grid the way the sidebar groups the dashboard: Your brain (About
 * you, Memory, Skills), Connectors, Doggybrain; connectors that are not set
 * up go to "Not connected". Within a section, the server's (registry) order,
 * except Your brain, by sub-section.
 */
export function layoutGrid(groups: PermissionConnector[]): GridLayout {
  const sections: Record<GridSectionId, PermissionConnector[]> = {
    brain: [],
    connector: [],
    doggybrain: [],
  };
  const notConnected: PermissionConnector[] = [];
  for (const g of groups) {
    if (g.id === "brain") continue; // the pre-v0.1.36 pseudo-group, never sent now
    if (!g.configured) notConnected.push(g);
    else sections[sectionOf(g)].push(g);
  }
  const rank = (g: PermissionConnector): number => {
    const i = BRAIN_SECTION_ORDER.indexOf(brainSectionOf(g));
    return i === -1 ? BRAIN_SECTION_ORDER.length : i;
  };
  sections.brain = sections.brain
    .map((g, i) => ({ g, i }))
    .sort((a, b) => rank(a.g) - rank(b.g) || a.i - b.i)
    .map(({ g }) => g);
  return { sections, notConnected };
}

/** "7 always allowed · 2 ask you · 1 blocked" over the connectors this profile uses. */
export function sectionSummary(
  groups: PermissionConnector[],
  edits: Record<string, ToolRule>,
  isEnabled: (g: PermissionConnector) => boolean
): string {
  const on = groups.filter(isEnabled);
  const off = groups.length - on.length;
  const rows = on.flatMap((g) => [...g.read, ...g.write]);
  const counts = rows.length > 0 ? summary(rows, edits) : "No tools";
  return off > 0 ? `${counts} · ${off} off` : counts;
}

function groupMatches(g: PermissionConnector, q: string): boolean {
  return (
    !q ||
    g.label.toLowerCase().includes(q) ||
    (g.section ?? "").toLowerCase().includes(q) ||
    [...g.read, ...g.write].some((r) => matches(r, q))
  );
}

/**
 * The permission grid (spec §6.2 "Permissions"), grouped like the sidebar:
 * Your brain (About you, Memory — Notes and Facts —, Skills), Connectors
 * (every app, each with its on/off switch), Doggybrain (the hub's own
 * tools, folded). Each group and each connector sums up its rules; a
 * connector opens on its Read-only and Write tools, each with a group
 * selector and one row per tool. Connectors that are not set up are listed
 * last, folded, under "Not connected".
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
  const layout = layoutGrid(groups);
  const anyShown = GRID_SECTIONS.some((s) => layout.sections[s.id].some((g) => groupMatches(g, q)));

  const block = (g: PermissionConnector) => (
    <ConnectorBlock
      key={g.id}
      group={g}
      edits={edits}
      enabled={isEnabled(g)}
      query={q}
      onRule={onRule}
      {...(onGroupRule
        ? {
            onGroupRule: (kind: "read" | "write", st: ToolRule) =>
              onGroupRule(`${g.id}:${kind}`, st),
          }
        : {})}
      onToggle={(on) => onToggle(g, on)}
      noApproval={noApproval}
    />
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

      {!anyShown && (
        <p className="text-sm text-text-muted" role="status">
          No tool matches “{query.trim()}”.
        </p>
      )}

      {GRID_SECTIONS.map((s) => {
        const all = layout.sections[s.id];
        const shown = all.filter((g) => groupMatches(g, q));
        if (shown.length === 0) return null;
        return (
          <GridSection
            key={s.id}
            id={s.id}
            title={s.title}
            hint={s.hint}
            summaryText={sectionSummary(all, edits, isEnabled)}
            defaultOpen={s.id !== "doggybrain"}
            forceOpen={!!q}
          >
            {s.id === "brain" ? (
              brainSubsections(shown).map(([name, list]) => (
                <div key={name} className="pt-1" data-brain-section={name}>
                  <h4 className="pb-1.5 text-xs font-semibold uppercase tracking-wide text-text-muted">
                    {name}
                  </h4>
                  <ul className="space-y-2" aria-label={name}>
                    {list.map(block)}
                  </ul>
                </div>
              ))
            ) : (
              <ul className="space-y-2" aria-label={s.title}>
                {shown.map(block)}
              </ul>
            )}
          </GridSection>
        );
      })}

      {layout.notConnected.length > 0 && !q && <NotSetUp groups={layout.notConnected} />}
    </div>
  );
}

/** Your brain's connectors by sub-section, in order (About you, Memory, Skills). */
function brainSubsections(list: PermissionConnector[]): [string, PermissionConnector[]][] {
  const out = new Map<string, PermissionConnector[]>();
  for (const g of list) {
    const name = brainSectionOf(g);
    out.set(name, [...(out.get(name) ?? []), g]);
  }
  return [...out.entries()];
}

function GridSection({
  id,
  title,
  hint,
  summaryText,
  defaultOpen,
  forceOpen,
  children,
}: {
  id: GridSectionId;
  title: string;
  hint: string;
  summaryText: string;
  defaultOpen: boolean;
  forceOpen: boolean;
  children: ReactNode;
}) {
  const [openState, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const open = openState || forceOpen;
  return (
    <section
      className="rounded-xl border border-border bg-bg-muted/40 p-2"
      data-section={id}
      aria-label={title}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1.5 text-left focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span
          aria-hidden="true"
          className={`text-text-muted transition-transform ${open ? "rotate-90" : ""}`}
        >
          <OutlineIcon name="chevron" size={16} />
        </span>
        <span className="min-w-0">
          <span className="block text-[15px] font-bold tracking-[-0.01em] text-text">{title}</span>
          <span className="block truncate text-xs text-text-muted" data-testid="section-summary">
            {summaryText}
          </span>
        </span>
      </button>
      {open && (
        <div id={panelId} className="space-y-2 px-1 pb-1 pt-1">
          <p className="px-0.5 text-xs text-text-dim">{hint}</p>
          {children}
        </div>
      )}
    </section>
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
  const [openState, setOpen] = useState(false);
  const panelId = useId();
  const all = [...g.read, ...g.write];
  // A search opens every block that has a match.
  const open = (openState || !!query) && enabled;
  const label = g.label;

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
        {g.alwaysOn ? (
          <span
            className="shrink-0 text-xs text-text-muted"
            title="Every profile reaches it; set each tool below."
          >
            Always on
          </span>
        ) : (
          <Switch checked={enabled} onChange={onToggle} label={`Use ${g.label} in this profile`} />
        )}
      </div>
      {open && (
        <div id={panelId} className="border-t border-border px-3 pb-3">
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
        Not connected ({groups.length})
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
