"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { formatRelativeTime } from "@/core/relative-time";
import { BUTTON } from "../../../components/buttons";
import {
  api,
  clientDisplayName,
  modeSummary,
  profileUrl,
  stateLabel,
  toolDisplayTitle,
  type ClientChange,
  type ClientRef,
  type PermissionConnector,
  type PermissionsGrid,
  type ProfileSummary,
  type ToolRule,
} from "./api";
import { Dialog } from "./dialog";

export const MAIN_KEY_NOTE =
  "This is your main key: it also opens your dashboard, so it can undo these limits. Give this client its own connection to make them stick.";

/** tool → { title, state } for a grid; a connector off in the profile blocks its tools. */
function gridStates(
  groups: PermissionConnector[]
): Map<string, { title: string; state: ToolRule }> {
  const out = new Map<string, { title: string; state: ToolRule }>();
  for (const g of groups) {
    if (!g.configured) continue;
    for (const r of [...g.read, ...g.write]) {
      out.set(r.name, { title: toolDisplayTitle(r), state: g.enabled ? r.state : "blocked" });
    }
  }
  return out;
}

/** What a client gains and loses moving from one grid to another. */
export function moveChanges(
  from: PermissionConnector[],
  to: PermissionConnector[]
): ClientChange[] {
  const a = gridStates(from);
  const b = gridStates(to);
  const out: ClientChange[] = [];
  for (const tool of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(tool)?.state ?? "blocked";
    const y = b.get(tool)?.state ?? "blocked";
    if (x !== y)
      out.push({ tool: b.get(tool)?.title ?? a.get(tool)?.title ?? tool, from: x, to: y });
  }
  return out;
}

export const RANK: Record<ToolRule, number> = { blocked: 0, approval: 1, allow: 2 };

/** Spec §6.2 "Clients": who uses this profile, and "Move to another profile". */
export function ClientsBlock({
  profileId,
  clients,
  profiles,
  grid,
  onMoved,
}: {
  profileId: string;
  clients: ClientRef[];
  profiles: ProfileSummary[];
  /** This profile's saved grid (what its clients can do today). */
  grid: PermissionConnector[];
  onMoved: () => void;
}) {
  const targets = profiles.filter((p) => p.id !== profileId);
  if (clients.length === 0) {
    return (
      <div className="space-y-2 text-sm text-text-dim">
        <p>No AI client uses this profile yet.</p>
        <p>
          Choose it when you{" "}
          <Link
            href="/config?tab=devices&connect=1"
            className="text-accent-ink underline underline-offset-2 hover:no-underline"
          >
            connect an AI client
          </Link>
          , or move a client here from another profile.
        </p>
      </div>
    );
  }
  return (
    <ul
      className="divide-y divide-border border-y border-border"
      aria-label="Clients of this profile"
    >
      {clients.map((c) => (
        <ClientItem key={c.id} client={c} targets={targets} grid={grid} onMoved={onMoved} />
      ))}
    </ul>
  );
}

function ClientItem({
  client: c,
  targets,
  grid,
  onMoved,
}: {
  client: ClientRef;
  targets: ProfileSummary[];
  grid: PermissionConnector[];
  onMoved: () => void;
}) {
  const [target, setTarget] = useState("");
  const [confirm, setConfirm] = useState<{
    to: ProfileSummary;
    changes: ClientChange[] | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectId = useId();
  const name = clientDisplayName(c);

  const start = async () => {
    const to = targets.find((p) => p.id === target);
    if (!to) return;
    setError(null);
    setConfirm({ to, changes: null });
    try {
      const other = await api<PermissionsGrid>(profileUrl(to.id, "/permissions"));
      setConfirm({ to, changes: moveChanges(grid, other.groups) });
    } catch {
      // Without the other grid, the move can still be confirmed.
      setConfirm({ to, changes: [] });
    }
  };

  const move = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      await api("/api/admin/devices", {
        method: "POST",
        body: { action: "set-profile-id", id: c.id, profileId: confirm.to.id },
      });
      setConfirm(null);
      onMoved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not move the client.");
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const gains = confirm?.changes?.filter((ch) => RANK[ch.to] > RANK[ch.from]) ?? [];
  const loses = confirm?.changes?.filter((ch) => RANK[ch.to] < RANK[ch.from]) ?? [];

  return (
    <li className="py-3" data-client={c.id}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-text break-words">{name}</p>
          <p className="text-xs text-text-muted">
            {c.kind === "oauth" ? "Connected app" : "Key"}
            {" · "}
            {c.lastSeenAt ? `last call ${formatRelativeTime(c.lastSeenAt)}` : "never called"}
            {c.suspended ? " · paused" : ""}
          </p>
        </div>
        {targets.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={selectId} className="sr-only">
              Move {name} to another profile
            </label>
            <select
              id={selectId}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="max-w-full rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-text focus-visible:outline-3 focus-visible:outline-accent"
            >
              <option value="">Move to another profile…</option>
              {targets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({modeSummary(p.mode, p.custom)})
                </option>
              ))}
            </select>
            <button
              type="button"
              className={BUTTON.secondary}
              disabled={!target}
              onClick={() => void start()}
            >
              Move
            </button>
          </div>
        )}
      </div>
      {c.mainKey && (
        <p className="mt-2 rounded-md border border-amber-primary/40 bg-amber-soft px-3 py-2 text-xs text-text">
          {MAIN_KEY_NOTE}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red">
          {error}
        </p>
      )}
      {confirm && (
        <Dialog
          title={`Move ${name} to ${confirm.to.name}?`}
          confirmLabel="Move the client"
          onConfirm={() => void move()}
          onCancel={() => setConfirm(null)}
          busy={busy}
          confirmDisabled={confirm.changes === null}
          wide
        >
          <p>It uses the new profile from its next call.</p>
          {confirm.changes === null ? (
            <p>Comparing the two profiles…</p>
          ) : confirm.changes.length === 0 ? (
            <p>It keeps the same permissions.</p>
          ) : (
            <div data-testid="move-summary" className="space-y-2">
              <ChangeList title="It gains" changes={gains} />
              <ChangeList title="It loses" changes={loses} />
            </div>
          )}
        </Dialog>
      )}
    </li>
  );
}

const SHOWN = 8;

export function ChangeList({ title, changes }: { title: string; changes: ClientChange[] }) {
  if (changes.length === 0) return null;
  return (
    <div>
      <p className="font-medium text-text">{title}</p>
      <ul className="mt-0.5 space-y-0.5 text-[13px]">
        {changes.slice(0, SHOWN).map((ch) => (
          <li key={ch.tool} className="break-words">
            {ch.tool}: {stateLabel(ch.from)} → {stateLabel(ch.to)}
          </li>
        ))}
        {changes.length > SHOWN && <li>and {changes.length - SHOWN} more</li>}
      </ul>
    </div>
  );
}
