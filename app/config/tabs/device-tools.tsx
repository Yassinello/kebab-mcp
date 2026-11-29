"use client";

/**
 * U8 / U10 (UX audit 2026-11) — the tool list of a device (AGT-04), read
 * only, grouped by connector, with what each tool does. A tool can be
 * removed or added, after a confirmation, through the existing
 * `set-tools` action of /api/admin/devices.
 */
import { useState } from "react";
import { BTN } from "./proposals";

export interface ToolInfo {
  name: string;
  destructive?: boolean | undefined;
  effect?: "memory" | "outbound" | "external" | "open" | undefined;
}

export interface ToolConnector {
  id: string;
  label: string;
  tools?: ToolInfo[] | undefined;
}

const EFFECT: Record<string, string> = {
  read: "Reads",
  memory: "Writes your notes or profile",
  outbound: "Sends messages (after your approval)",
  external: "Changes things in your apps",
  open: "Changes things",
};

function effectOf(t: ToolInfo | undefined): string {
  if (!t) return "Unknown tool";
  if (!t.destructive) return EFFECT.read!;
  return EFFECT[t.effect ?? "open"] ?? EFFECT.open!;
}

/** The listed tools, grouped by the connector that owns them (unknown last). */
export function groupTools(
  names: readonly string[],
  connectors: readonly ToolConnector[]
): { connector: string; tools: { name: string; effect: string }[] }[] {
  const owner = new Map<string, { label: string; tool: ToolInfo }>();
  for (const c of connectors)
    for (const t of c.tools ?? []) owner.set(t.name, { label: c.label, tool: t });
  const groups = new Map<string, { name: string; effect: string }[]>();
  for (const n of [...names].sort()) {
    const o = owner.get(n);
    const key = o?.label ?? "Other";
    const list = groups.get(key) ?? [];
    list.push({ name: n, effect: effectOf(o?.tool) });
    groups.set(key, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === "Other" ? 1 : b === "Other" ? -1 : a.localeCompare(b)))
    .map(([connector, tools]) => ({ connector, tools }));
}

export function DeviceToolList({
  id,
  name,
  tools,
  connectors,
  busy,
  onSave,
}: {
  /** Unique id base (the token id). */
  id: string;
  name: string;
  tools: string[];
  connectors: readonly ToolConnector[];
  busy: boolean;
  onSave: (tools: string[]) => Promise<void> | void;
}) {
  const [adding, setAdding] = useState("");
  const listed = new Set(tools);
  const addable = connectors
    .flatMap((c) => (c.tools ?? []).map((t) => ({ c: c.label, t: t.name })))
    .filter((x) => !listed.has(x.t))
    .sort((a, b) => a.t.localeCompare(b.t));
  const remove = (tool: string) => {
    if (!confirm(`Remove ${tool} from ${name}'s tools? It can no longer use it.`)) return;
    // fire-and-forget OK: the save reports its errors in the Devices tab
    void onSave(tools.filter((t) => t !== tool));
  };
  const add = () => {
    if (!adding) return;
    if (!confirm(`Add ${adding} to ${name}'s tools? It can use it from its next call.`)) return;
    // fire-and-forget OK: the save reports its errors in the Devices tab
    void onSave([...tools, adding]);
    setAdding("");
  };
  const groups = groupTools(tools, connectors);
  return (
    <div className="flex flex-col gap-3" data-testid="device-tool-list">
      {groups.length === 0 && (
        <p className="text-[13px] text-text-dim">No tool listed: it can only read.</p>
      )}
      {groups.map((g) => (
        <div key={g.connector}>
          <p className="text-xs font-medium text-text-dim">
            {g.connector} ({g.tools.length})
          </p>
          <ul className="mt-1 divide-y divide-border rounded-md border border-border bg-bg">
            {g.tools.map((t) => (
              <li key={t.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
                <code className="font-mono text-[12px] text-text break-all">{t.name}</code>
                <span className="text-[12px] text-text-muted flex-1 min-w-[8rem]">{t.effect}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => remove(t.name)}
                  aria-label={`Remove ${t.name}`}
                  className="text-[12px] text-text-dim underline underline-offset-2 hover:text-red disabled:opacity-50"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {addable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={`add-tool-${id}`} className="sr-only">
            Tool to add
          </label>
          <select
            id={`add-tool-${id}`}
            value={adding}
            disabled={busy}
            onChange={(e) => setAdding(e.target.value)}
            className="max-w-full rounded-lg border border-border bg-bg px-2 py-1 text-[13px] text-text"
          >
            <option value="">Add a tool…</option>
            {addable.map((x) => (
              <option key={x.t} value={x.t}>
                {x.t} ({x.c})
              </option>
            ))}
          </select>
          <button type="button" className={BTN} disabled={busy || !adding} onClick={add}>
            Add
          </button>
        </div>
      )}
    </div>
  );
}
