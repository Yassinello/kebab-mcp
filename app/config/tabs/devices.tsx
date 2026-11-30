"use client";

/**
 * /config?tab=devices — "AI clients" (2026-11). Root-scope gated.
 *
 *   - the main key first (the key the instance was set up with: the
 *     bootstrap token from /welcome or the first MCP_AUTH_TOKEN entry): its
 *     name, the clients detected on it, full access, Rotate behind a warning;
 *   - a calm callout when an assistant that runs without its owner seems to
 *     use the main key, which opens the chief-of-staff flow;
 *   - then the dedicated keys and the OAuth sign-ins, each with the clients
 *     detected on it, its profile (profiles v3, spec §6.2: a link to the
 *     profile, its mode), its last call and its state. The opened row holds
 *     the lifecycle (rename, suspend, rotate, revoke) and "Change profile":
 *     what a client may do lives on its profile, not here;
 *   - "Custom settings": the clients not on a profile yet (the migration left
 *     them as they were). Only they keep the per-client settings of before
 *     (access level, tool list, work folder, scope), with "Move to a
 *     profile";
 *   - the main key, and a key several clients share, say that its profile's
 *     limits only stick with a connection of its own (spec §4.4);
 *   - one "Connect a client" button: a chooser in plain words
 *     (device-connect-chooser.tsx), then "Which profile".
 *
 * Clients are detected by the server from what each request says about
 * itself (src/core/client-seen.ts): the owner creates nothing.
 */

import { useCallback, useEffect, useState } from "react";
import { OutlineIcon } from "../../components/outline-icon";
import { ListSection, RowChevron, RowList, StatusDot } from "../../components/list-rows";
import { BUTTON } from "../../components/buttons";
import { DeviceInstallSnippet } from "./device-install-snippet";
import { DeviceProfilesPicker } from "./device-profiles-picker";
import { DeviceAgentSummary, type DeviceActivityView } from "./device-agent-summary";
import { DevicePresetModal } from "./device-preset-modal";
import { ConnectChooser } from "./device-connect-chooser";
import { MainKeyCard, mainKeyName } from "./device-main-key";
import { usedByLine, type DetectedClient } from "./device-clients";
import type { AccessLevel } from "@/core/access-levels";
import { deviceDisplayName } from "@/core/device-name";
import { AccessLevelBadge, AccessLevelEditor } from "./device-access";
import { DeviceToolList, type ToolInfo } from "./device-tools";
import {
  ChangeProfile,
  ProfileLine,
  SharedKeyNote,
  currentProfile,
  useProfiles,
} from "./device-profile";

interface DeviceRow {
  tokenId: string;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  /** v0.20 per-token connector allowlist. null = all connectors (full access). */
  connectors: string[] | null;
  /** Skills v2 — skill tag scope. null = every skill. */
  skillTags?: string[] | null;
  /** Doggybrain — profile served by my_context. null = default. */
  profile?: string | null;
  /** PRP-06 — profiles served in order (composed). null = `profile` applies. */
  profiles?: string[] | null;
  /** Audit 2026-11 — what the device may do with tools that change things. */
  access?: AccessLevel;
  /** Signed-in app (OAuth) or a device key created here. */
  kind?: "token" | "oauth";
  /** AGT-06a — set while the device is suspended (refused everywhere). */
  suspendedAt?: string | null;
  /** AGT-06a — end of validity, if any. */
  expiresAt?: string | null;
  /** AGT-04 — per-token tool list. null = no list. */
  tools?: string[] | null;
  /** AGT-08 — vault folders. null = no restriction. */
  vaultWrite?: string[] | null;
  vaultRead?: string[] | null;
  /** AGT-11 — last call and today's budget usage (`assist` only). */
  activity?: DeviceActivityView | null;
  /** U9 — the latest audit event, else lastSeenAt: the one "last activity". */
  lastActivityAt?: string | null;
  deviceId?: string | null;
  /** AI clients — the clients detected on this key. */
  clients?: DetectedClient[];
  /** AI clients — the key the instance was set up with. */
  main?: boolean;
  source?: "env" | "bootstrap";
  /** Profiles v3 — the profile it uses; null = custom settings (not migrated). */
  profileId?: string | null;
  profileName?: string | null;
}

interface UnattendedHint {
  client: string;
  reason: string;
}

/** U9: one "last activity" for the row and the detail. */
function lastActivity(r: DeviceRow): string | null {
  // An older server without `lastActivityAt`: the audit's last call, else lastSeenAt.
  return r.lastActivityAt !== undefined
    ? r.lastActivityAt
    : (r.activity?.lastCallAt ?? r.lastSeenAt);
}

const SMALL_BTN =
  "px-3 py-1.5 text-[13px] font-medium rounded-lg border border-border bg-bg text-text-dim hover:bg-bg-muted hover:text-text disabled:opacity-50";

/** Only a refused device gets a dot at first glance: suspended or expired. */
function refusedStatus(r: {
  suspendedAt?: string | null;
  expiresAt?: string | null;
}): string | null {
  if (r.suspendedAt) return "Suspended";
  if (r.expiresAt && Date.parse(r.expiresAt) <= Date.now()) return "Expired";
  return null;
}

/** What kind of entry a row is, in a word or two. */
function typeOf(r: DeviceRow): string {
  if (r.kind === "oauth") return "Signed in";
  if (r.access === "assist") return "Assistant key";
  return "Key";
}

/** Minimal connector descriptor the scope picker needs. */
export interface ScopeConnector {
  id: string;
  label: string;
  core?: boolean | undefined;
  toolCount?: number | undefined;
  /** U10: the connector's tools, to show a device's tool list by connector. */
  tools?: ToolInfo[] | undefined;
}

/**
 * Connectors pre-selected by the "Team scope" preset — the typical
 * delegated set (scraping / outreach) an operator hands to autonomous
 * agents. Filtered against what's actually available before use.
 */
const TEAM_PRESET_IDS = ["apify", "unipile"];

function fmtDate(iso: string): string {
  if (iso === "unknown") return "—";
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "—";
}

function RootOnly({ msg }: { msg: string }) {
  return (
    <div className="rounded-lg border border-border bg-bg-muted p-6">
      <h2 className="text-lg font-semibold">Root admin only</h2>
      <p className="text-sm text-text-dim mt-2">{msg}</p>
    </div>
  );
}

/** The calm callout: a bot seems to use the main key. */
function UnattendedCallout({ hint, onFix }: { hint: UnattendedHint; onFix: () => void }) {
  const why =
    hint.reason === "schedule"
      ? "it calls at the same times every day"
      : hint.reason === "server"
        ? "it calls from a server"
        : "it runs without anyone at the keyboard";
  return (
    <div
      role="note"
      data-testid="unattended-hint"
      className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-bg-muted px-4 py-3"
    >
      <p className="min-w-0 flex-1 basis-64 text-sm text-text">
        <strong className="font-medium">
          A bot seems to use your main key, which also opens your dashboard. Give it its own profile
          and key.
        </strong>{" "}
        <span className="text-text-dim">
          {hint.client} looks like one ({why}).
        </span>
      </p>
      <button type="button" className={BUTTON.secondary} onClick={onFix}>
        Give it its own key
      </button>
    </div>
  );
}

export function DevicesTab({
  tenantId,
  baseUrl,
  connectors = [],
}: {
  tenantId?: string | null | undefined;
  baseUrl?: string | undefined;
  /**
   * All known connectors, used to populate the per-token scope picker.
   * Core connectors are always in scope and hidden from the picker.
   */
  connectors?: ScopeConnector[] | undefined;
}) {
  const isRoot = !tenantId;
  const [rows, setRows] = useState<DeviceRow[] | null>(null);
  const [hint, setHint] = useState<UnattendedHint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [rotated, setRotated] = useState<{ label: string; token: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [scopeEditId, setScopeEditId] = useState<string | null>(null);
  const profiles = useProfiles();

  // Connectors the operator can pick from. Scope-exempt core connectors
  // (skills) are always in scope, so they never appear in the picker.
  // SEC-03: `admin` is core but must be granted explicitly to a scoped token.
  const pickable = connectors.filter((c) => !c.core || c.id === "admin");

  const resolvedBaseUrl = baseUrl || (typeof window !== "undefined" ? window.location.origin : "");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch("/api/admin/devices");
      if (res.status === 403) {
        const body = await res.json();
        setError(body.error === "root_only" ? "root_only" : "forbidden");
        return;
      }
      if (!res.ok) return setError(`Failed to load AI clients (HTTP ${res.status})`);
      const body = (await res.json()) as {
        devices?: DeviceRow[];
        main?: { unattended?: UnattendedHint | null } | null;
      };
      setRows(body.devices || []);
      setHint(body.main?.unattended ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network error");
    }
  }, []);

  useEffect(() => {
    if (isRoot) void load();
  }, [isRoot, load]);

  // Redesign 2026-11: "Connect an AI client" (the page header's primary
  // button, Getting started, Settings) links to ?connect=1: open the chooser.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("connect") === "1") setChooserOpen(true);
  }, []);
  const closeChooser = () => {
    setChooserOpen(false);
    const url = new URL(window.location.href);
    if (url.searchParams.has("connect")) {
      url.searchParams.delete("connect");
      window.history.replaceState(window.history.state, "", url.toString());
    }
  };

  /** After a profile change: the rows and the profiles' client lists. */
  const reloadAll = async () => {
    await Promise.all([load(), profiles.reload()]);
  };

  if (!isRoot) return <RootOnly msg="AI clients are managed by the root operator only." />;
  if (error === "root_only")
    return <RootOnly msg="Server returned root-only. Open /config without a tenant header." />;

  const post = async (body: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
    const res = await fetch("/api/admin/devices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      setError(String(data.message || data.error || `HTTP ${res.status}`));
      return null;
    }
    return data;
  };

  const mutate = async (
    init: RequestInit & { url: string },
    ok?: (b: Record<string, unknown>) => void
  ) => {
    const { url, ...rest } = init;
    const res = await fetch(url, rest);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setError(body.message || body.error || `HTTP ${res.status}`);
    ok?.(body);
    await load();
  };

  const startRename = (r: DeviceRow) => {
    setEditingId(r.tokenId);
    setEditValue(deviceDisplayName(r) === r.label ? r.label : "");
  };
  const commitRename = async (tokenId: string) => {
    const label = editValue.trim();
    if (!label) return setEditingId(null);
    setBusy(tokenId);
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "rename", tokenId, label }),
    });
    setBusy(null);
    setEditingId(null);
  };
  const onRotate = async (r: DeviceRow) => {
    if (!confirm(`Rotate "${deviceDisplayName(r)}"? Old token stops working immediately.`)) return;
    setBusy(r.tokenId);
    await mutate(
      {
        url: "/api/admin/devices",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "rotate", tokenId: r.tokenId }),
      },
      (body) => {
        if (typeof body.newToken === "string")
          setRotated({ label: deviceDisplayName(r), token: body.newToken });
      }
    );
    setBusy(null);
  };
  const onRevoke = async (r: DeviceRow) => {
    if (!confirm(`Revoke "${deviceDisplayName(r)}"?`)) return;
    setBusy(r.tokenId);
    await mutate({
      url: `/api/admin/devices?tokenId=${encodeURIComponent(r.tokenId)}`,
      method: "DELETE",
    });
    setBusy(null);
  };
  const saveScope = async (
    tokenId: string,
    connectorIds: string[] | null,
    skillTags: string[] | null,
    profile: string | null,
    profiles: string[] | null
  ) => {
    setBusy(tokenId);
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set-connectors", tokenId, connectors: connectorIds }),
    });
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set-skill-tags", tokenId, skillTags }),
    });
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set-profile", tokenId, profile }),
    });
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set-profiles", tokenId, profiles }),
    });
    setBusy(null);
    setScopeEditId(null);
  };

  const saveAccess = async (tokenId: string, access: string) => {
    setBusy(tokenId);
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set-access", tokenId, access }),
    });
    setBusy(null);
  };

  /** AGT-06a: suspend or resume; every other setting stays as it is. */
  const setSuspended = async (r: DeviceRow, suspend: boolean) => {
    if (
      suspend &&
      !confirm(`Suspend "${deviceDisplayName(r)}"? It is refused until you resume it.`)
    )
      return;
    setBusy(r.tokenId);
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: suspend ? "suspend" : "resume", tokenId: r.tokenId }),
    });
    setBusy(null);
  };

  const scopeSummary = (r: DeviceRow): string => {
    const conn = r.tools
      ? `Selected tools (${r.tools.length})`
      : r.connectors === null
        ? r.access === "assist"
          ? "Reads; sends under approval"
          : "All connectors"
        : r.connectors.length === 0
          ? "None (skills only)"
          : `${r.connectors.length} connector${r.connectors.length === 1 ? "" : "s"}`;
    const tags = r.skillTags;
    const prof = r.profiles?.length
      ? ` · profiles: ${r.profiles.join(", ")}`
      : r.profile
        ? ` · profile: ${r.profile}`
        : "";
    if (!tags) return `${conn}${prof}`;
    return `${conn} · skills: ${tags.length ? tags.map((t) => `#${t}`).join(" ") : "none"}${prof}`;
  };

  const saveTools = async (tokenId: string, tools: string[]) => {
    setBusy(tokenId);
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set-tools", tokenId, tools }),
    });
    setBusy(null);
  };

  /** The work folder of an Asks first client: its one vault write folder. */
  const saveWorkFolder = async (tokenId: string, folder: string) => {
    setBusy(tokenId);
    await mutate({
      url: "/api/admin/devices",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set-vault-zones", tokenId, vaultWrite: [folder] }),
    });
    setBusy(null);
  };

  const renderRow = (r: DeviceRow) => {
    const open = scopeEditId === r.tokenId;
    const seen = lastActivity(r);
    const refused = refusedStatus(r);
    const name = deviceDisplayName(r);
    const detailsId = `device-${r.tokenId}-details`;
    const toggle = () => setScopeEditId(open ? null : r.tokenId);
    const current = currentProfile(r, profiles.profiles);
    const shared = (r.clients?.length ?? 0) > 1;
    return (
      <li key={r.tokenId} className="border-b border-border">
        <div
          onClick={toggle}
          className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 sm:px-2 py-4 cursor-pointer"
        >
          <span className="text-text-dim shrink-0 self-start mt-0.5">
            <OutlineIcon name={r.kind === "oauth" ? "plug" : "key"} size={20} />
          </span>
          <div className="flex-1 min-w-[11rem]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {editingId === r.tokenId ? (
                <input
                  autoFocus
                  aria-label={`New name for ${name}`}
                  value={editValue}
                  maxLength={40}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void commitRename(r.tokenId);
                    if (e.key === "Escape") setEditingId(null);
                  }}
                  onBlur={() => void commitRename(r.tokenId)}
                  className="px-2 py-1 bg-bg border border-border rounded-md text-sm w-48"
                />
              ) : (
                <p className="text-[15px] font-medium text-text break-words">{name}</p>
              )}
              {refused && <StatusDot tone="warn" label={refused} />}
            </div>
            <p className="text-[13px] text-text-dim mt-0.5" data-testid="device-line">
              {typeOf(r)} · {usedByLine(r.clients, seen)}
            </p>
            <ProfileLine current={current} />
          </div>
          <div
            className="ml-auto flex items-center gap-3 shrink-0"
            onClick={(e) => e.stopPropagation()}
            role="presentation"
          >
            {/* U7: a custom-settings client shows its level; the others, their profile. */}
            {!current && <AccessLevelBadge level={r.access ?? "full"} name={name} />}
            <RowChevron open={open} onClick={toggle} label={name} controls={detailsId} />
          </div>
        </div>
        {open && (
          <div id={detailsId} className="pl-1 sm:pl-11 pr-1 sm:pr-2 pb-6 space-y-5">
            <p className="text-[13px] text-text-dim">
              <code className="font-mono text-[12px]">{r.tokenId}</code>
              {fmtDate(r.createdAt) !== "—" && ` · added ${fmtDate(r.createdAt)}`}
              {r.clients && r.clients.length > 0 && (
                <>
                  {" · "}
                  {r.clients
                    .map((c) => `${c.name} (${c.calls} call${c.calls === 1 ? "" : "s"})`)
                    .join(", ")}
                </>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {!current && (
                <span className="text-[13px] text-text-dim mr-2">{scopeSummary(r)}</span>
              )}
              <button
                type="button"
                disabled={busy === r.tokenId}
                onClick={() => startRename(r)}
                className={SMALL_BTN}
              >
                Rename
              </button>
              <button
                type="button"
                disabled={busy === r.tokenId}
                onClick={() => void onRotate(r)}
                className={SMALL_BTN}
              >
                Rotate
              </button>
              <button
                type="button"
                disabled={busy === r.tokenId}
                onClick={() => void setSuspended(r, !r.suspendedAt)}
                className={SMALL_BTN}
              >
                {r.suspendedAt ? "Resume" : "Suspend"}
              </button>
              <button
                type="button"
                disabled={busy === r.tokenId}
                onClick={() => void onRevoke(r)}
                className="px-3 py-1.5 text-[13px] font-medium rounded-lg border border-red/30 text-red hover:bg-red-bg disabled:opacity-50"
              >
                Revoke
              </button>
            </div>
            {shared && <SharedKeyNote main={false} onOwnConnection={() => setChooserOpen(true)} />}
            {profiles.profiles && (
              <ChangeProfile
                clientId={r.tokenId}
                clientName={name}
                current={current}
                profiles={profiles.profiles}
                onChanged={() => void reloadAll()}
                label={current ? undefined : "Move to a profile…"}
              />
            )}
            {current ? (
              <DeviceAgentSummary
                row={{
                  ...r,
                  lastSeenAt: seen,
                  activity: r.activity ? { ...r.activity, lastCallAt: seen } : r.activity,
                }}
                name={name}
                settingsOnProfile
              />
            ) : (
              <>
                <AccessLevelEditor
                  tokenId={r.tokenId}
                  name={name}
                  level={r.access ?? "full"}
                  busy={busy === r.tokenId}
                  onSave={(level) => saveAccess(r.tokenId, level)}
                />
                <DeviceAgentSummary
                  row={{
                    ...r,
                    lastSeenAt: seen,
                    activity: r.activity ? { ...r.activity, lastCallAt: seen } : r.activity,
                  }}
                  name={name}
                  busy={busy === r.tokenId}
                  onSaveWorkFolder={(folder) => saveWorkFolder(r.tokenId, folder)}
                />
                <ScopeEditor
                  row={r}
                  isEditing={open}
                  pickable={pickable}
                  busy={busy === r.tokenId}
                  onSave={saveScope}
                  onCancel={() => setScopeEditId(null)}
                  onSaveTools={(tools) => saveTools(r.tokenId, tools)}
                  name={name}
                  toolConnectors={connectors}
                />
              </>
            )}
          </div>
        )}
      </li>
    );
  };

  const main = rows?.find((r) => r.main) ?? null;
  const others = (rows ?? []).filter((r) => !r.main);
  const keys = others.filter((r) => r.profileId && r.kind !== "oauth");
  const signedIn = others.filter((r) => r.profileId && r.kind === "oauth");
  const custom = others.filter((r) => !r.profileId);

  const renameMain = async (label: string) => {
    if (!main) return;
    setBusy(main.tokenId);
    if (await post({ action: "rename", tokenId: main.tokenId, label })) await load();
    setBusy(null);
  };
  const rotateMain = async (): Promise<string | null> => {
    if (!main) return null;
    setBusy(main.tokenId);
    const data = await post({ action: "rotate", tokenId: main.tokenId });
    setBusy(null);
    if (!data || typeof data.newToken !== "string") return null;
    await load();
    return data.newToken;
  };

  return (
    <div className="min-w-0">
      <ListSection
        id="devices-title"
        title="Keys and sign-ins"
        description="How your AI clients reach your Doggybrain, which clients use each key, and the profile each one uses. Open a row to change its profile, rotate or revoke it."
      >
        {error && error !== "root_only" && (
          <div
            role="alert"
            className="mb-3 rounded-lg border border-red/20 bg-red-bg text-red px-3 py-2 text-xs"
          >
            {error}
          </div>
        )}
        {!rows && !error && <p className="text-sm text-text-muted">Loading AI clients…</p>}
        {hint && main && <UnattendedCallout hint={hint} onFix={() => setPresetOpen(true)} />}
        {main && (
          <MainKeyCard
            row={main}
            busy={busy === main.tokenId}
            onRename={renameMain}
            onRotate={rotateMain}
            profile={
              <>
                <ProfileLine current={currentProfile(main, profiles.profiles)} />
                {profiles.profiles && (
                  <ChangeProfile
                    clientId={main.tokenId}
                    clientName={mainKeyName(main)}
                    current={currentProfile(main, profiles.profiles)}
                    profiles={profiles.profiles}
                    onChanged={() => void reloadAll()}
                    label={main.profileId ? undefined : "Move to a profile…"}
                  />
                )}
                <SharedKeyNote main onOwnConnection={() => setChooserOpen(true)} />
              </>
            }
          />
        )}
        {rows && rows.length === 0 && (
          <p className="border-t border-b border-border py-8 text-sm text-text-dim">
            No AI client yet. Use <strong>Connect an AI client</strong>: Claude and ChatGPT sign in
            with your Doggybrain URL, other tools get their own key.
          </p>
        )}
        {keys.length > 0 && (
          <section aria-labelledby="keys-title" className="mb-8">
            <h3 id="keys-title" className="mb-2 text-sm font-semibold text-text-dim">
              Dedicated keys
            </h3>
            <RowList>{keys.map(renderRow)}</RowList>
          </section>
        )}
        {signedIn.length > 0 && (
          <section aria-labelledby="signed-in-title" className="mb-8">
            <h3 id="signed-in-title" className="mb-2 text-sm font-semibold text-text-dim">
              Signed in with your Doggybrain URL
            </h3>
            <RowList>{signedIn.map(renderRow)}</RowList>
          </section>
        )}
        {custom.length > 0 && (
          <section aria-labelledby="custom-title" data-testid="custom-settings">
            <h3 id="custom-title" className="text-sm font-semibold text-text-dim">
              Custom settings
            </h3>
            <p className="mt-0.5 mb-2 text-[13px] text-text-muted">
              These clients still have settings of their own. Move each one to a profile to manage
              what it may do on the Profiles page.
            </p>
            <RowList>{custom.map(renderRow)}</RowList>
          </section>
        )}
      </ListSection>
      {chooserOpen && (
        <ConnectChooser
          baseUrl={resolvedBaseUrl}
          onClose={closeChooser}
          onAssistant={() => {
            closeChooser();
            setPresetOpen(true);
          }}
          onCreated={() => {
            // fire-and-forget OK: UI refresh after a key was created
            void load();
          }}
        />
      )}
      {presetOpen && (
        <DevicePresetModal
          baseUrl={resolvedBaseUrl}
          replaceClient={hint?.client ?? null}
          onClose={() => {
            setPresetOpen(false);
            // fire-and-forget OK: UI refresh after the preset modal closes
            void load();
          }}
        />
      )}
      {rotated && (
        <DeviceInstallSnippet
          label={rotated.label}
          token={rotated.token}
          baseUrl={resolvedBaseUrl}
          onClose={() => setRotated(null)}
        />
      )}
    </div>
  );
}

/**
 * Inline editor shown in an open device row: connector scope ("All
 * connectors" clears it to null; otherwise the checked subset is saved as
 * the token's allowlist), skill tags and profile. Core connectors are
 * always in scope and never shown here.
 */
function ScopeEditor({
  row,
  name,
  isEditing,
  pickable,
  busy,
  onSave,
  onCancel,
  onSaveTools,
  toolConnectors,
}: {
  row: DeviceRow;
  name: string;
  toolConnectors: ScopeConnector[];
  isEditing: boolean;
  pickable: ScopeConnector[];
  busy: boolean;
  onSaveTools: (tools: string[]) => Promise<void> | void;
  onSave: (
    tokenId: string,
    connectors: string[] | null,
    skillTags: string[] | null,
    profile: string | null,
    profiles: string[] | null
  ) => void | Promise<void>;
  onCancel: () => void;
}) {
  // Local draft: "all" = full access (null); "subset" = the checked set.
  const [mode, setMode] = useState<"all" | "subset">(row.connectors === null ? "all" : "subset");
  const [selected, setSelected] = useState<Set<string>>(new Set(row.connectors ?? []));
  // Skills v2: "" = every skill (no tag scope).
  const [skillTagsDraft, setSkillTagsDraft] = useState((row.skillTags ?? []).join(", "));
  // Doggybrain: profile served by my_context ("" = default).
  const [profileDraft, setProfileDraft] = useState(row.profile ?? "");
  const [profileNames, setProfileNames] = useState<string[]>([]);
  // PRP-06: composed profiles, in order ([] = the single profile applies).
  const [profilesDraft, setProfilesDraft] = useState<string[]>(row.profiles ?? []);
  useEffect(() => {
    if (!isEditing) return;
    let cancelled = false;
    // fire-and-forget OK: profile list for the picker; failure keeps "default" only
    void fetch("/api/config/profiles", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : { profiles: [] }))
      .then((d: { profiles?: { name: string }[] }) => {
        if (cancelled) return;
        setProfileNames((d.profiles ?? []).map((p) => p.name).filter((n) => n !== "default"));
      })
      .catch(() => {
        // fire-and-forget OK: the picker falls back to "default" only
      });
    return () => {
      cancelled = true;
    };
  }, [isEditing]);

  // Preset ids that actually exist in the current connector set (a preset
  // for a connector that isn't configured would be a dead checkbox).
  const pickableIds = new Set(pickable.map((c) => c.id));
  const teamPresetIds = TEAM_PRESET_IDS.filter((id) => pickableIds.has(id));

  // Re-sync the draft whenever the picker (re)opens for this row.
  useEffect(() => {
    if (isEditing) {
      setMode(row.connectors === null ? "all" : "subset");
      setSelected(new Set(row.connectors ?? []));
      setSkillTagsDraft((row.skillTags ?? []).join(", "));
      setProfileDraft(row.profile ?? "");
      setProfilesDraft(row.profiles ?? []);
    }
  }, [isEditing, row.connectors, row.skillTags, row.profile, row.profiles]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const save = () => {
    const tags = skillTagsDraft
      .split(/[,\s]+/)
      .map((t) => t.replace(/^#/, "").trim())
      .filter(Boolean);
    const skillTags = tags.length ? tags : null;
    const profile = profileDraft ? profileDraft : null;
    const profiles = profilesDraft.length ? profilesDraft : null;
    if (mode === "all") return void onSave(row.tokenId, null, skillTags, profile, profiles);
    return void onSave(row.tokenId, Array.from(selected), skillTags, profile, profiles);
  };

  // U8: a device with a tool list, or an Asks first client, never reads
  // "All connectors (full access)": its scope is its tools.
  const toolScoped = row.tools !== null && row.tools !== undefined;
  const assist = row.access === "assist";
  const allLabel = toolScoped
    ? "Any connector of its tools"
    : assist
      ? "Any connector (reads; sends under approval)"
      : "All connectors (full access)";

  return (
    <div className="flex flex-col gap-3 rounded-lg bg-bg-muted px-4 py-4">
      {toolScoped && (
        <div className="flex flex-col gap-2" data-testid="scope-tools">
          <p className="text-sm font-medium text-text">Selected tools ({row.tools!.length})</p>
          <DeviceToolList
            id={row.tokenId}
            name={name}
            tools={row.tools!}
            connectors={toolConnectors}
            busy={busy}
            onSave={onSaveTools}
          />
        </div>
      )}
      {!toolScoped && assist && (
        <p className="text-sm font-medium text-text" data-testid="scope-tools">
          No tool list: it reads, and sends only under your approval
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="radio"
            name={`scope-${row.tokenId}`}
            checked={mode === "all"}
            onChange={() => setMode("all")}
          />
          {allLabel}
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="radio"
            name={`scope-${row.tokenId}`}
            checked={mode === "subset"}
            onChange={() => setMode("subset")}
          />
          Only selected connectors
        </label>
      </div>
      {mode === "subset" && (
        <>
          {teamPresetIds.length > 0 && (
            <div className="flex items-center gap-2 text-[11px]">
              <span className="text-text-muted">Quick preset:</span>
              <button
                type="button"
                onClick={() => setSelected(new Set(teamPresetIds))}
                className="px-2 py-0.5 rounded border border-border hover:bg-bg-muted"
                title="Select the typical team connectors (scraping / outreach)"
              >
                Team scope ({teamPresetIds.length})
              </button>
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
            {pickable.length === 0 && (
              <p className="text-[11px] text-text-muted col-span-full">
                No configurable connectors available.
              </p>
            )}
            {pickable.map((c) => (
              <label key={c.id} className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
                <span>
                  {c.label}
                  {typeof c.toolCount === "number" && (
                    <span className="text-text-muted"> ({c.toolCount})</span>
                  )}
                </span>
              </label>
            ))}
          </div>
        </>
      )}
      <p className="text-[11px] text-text-muted">
        Core tools (skills, profile) are always available and not listed here.
      </p>
      <div className="flex flex-col gap-1">
        <label className="text-xs font-medium" htmlFor={`skill-tags-${row.tokenId}`}>
          Skill tags visible to this token
        </label>
        <input
          id={`skill-tags-${row.tokenId}`}
          value={skillTagsDraft}
          onChange={(e) => setSkillTagsDraft(e.target.value)}
          placeholder="empty = every skill · e.g. perso, cadens"
          className="px-2 py-1 bg-bg border border-border rounded text-xs max-w-sm"
        />
        <p className="text-[11px] text-text-muted">
          Only skills tagged with one of these appear in this client (skills_list, skill_load,
          prompts, native bundle).
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-xs font-medium" htmlFor={`profile-${row.tokenId}`}>
          Profile served by my_context
        </label>
        <select
          id={`profile-${row.tokenId}`}
          value={profileDraft}
          onChange={(e) => setProfileDraft(e.target.value)}
          className="px-2 py-1 bg-bg border border-border rounded text-xs max-w-sm"
        >
          <option value="">default</option>
          {profileNames.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
          {profileDraft && !profileNames.includes(profileDraft) && (
            <option value={profileDraft}>{profileDraft} (missing)</option>
          )}
        </select>
        <p className="text-[11px] text-text-muted">
          One profile per hat: create them in Settings → Profiles.
        </p>
      </div>
      <DeviceProfilesPicker
        id={`profiles-${row.tokenId}`}
        value={profilesDraft}
        available={["default", ...profileNames]}
        onChange={setProfilesDraft}
      />
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={save}
          className="px-2.5 py-1 text-[11px] rounded bg-accent text-white hover:bg-accent/90 disabled:opacity-50"
        >
          Save scope
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="px-2.5 py-1 text-[11px] rounded border border-border hover:bg-bg-muted"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
