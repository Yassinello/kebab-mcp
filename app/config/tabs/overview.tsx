"use client";

/**
 * The Overview — UX audit 2026-11 (Chantier 3, U20/U21/U23): assistant
 * first. From top to bottom (0: profiles v3, once after the update: "Your AI
 * clients now use profiles", overview/profiles-upgrade.tsx):
 *
 *   1. one card per Asks first client (alive? what today, what it waits
 *      for, today's budget), named with its profile ("Captain · Railway
 *      bot") — or one sentence and "Create a chief of staff";
 *   2. the brain: profile, facts, skills, notes, what changed this week and
 *      by whom, one next action, the two-part Getting started checklist;
 *   3. this week's usage, only when there is some.
 *
 * The server part (connector health, updates, version, MCP endpoint, recent
 * tool calls) lives in Health (app/config/tabs/health/server-section.tsx).
 */
import { useCallback, useEffect, useState } from "react";
import type { ToolLog } from "@/core/logging";
import { deviceDisplayName } from "@/core/device-name";
import { UsageCard } from "./overview/usage-card";
import { HubSection } from "./overview/hub-card";
import {
  firstConnectedClient,
  gettingStartedSteps,
  neverConnected,
  type HubData,
} from "./overview/hub-state";
import { WaitingCard } from "./overview/waiting-card";
import { ConnectFirstClientCard, FirstClientCheer } from "./overview/first-client";
import { AssistantsSection } from "./overview/assistants";
import { parseAssistants, type AssistantSummary } from "./overview/assistant-state";
import { DevicePresetModal } from "./device-preset-modal";
import { ProfilesUpgradeCard } from "./overview/profiles-upgrade";

interface DeviceProfileInfo {
  tokenId: string;
  deviceId?: string | null;
  label?: string | null;
  access?: string;
  profileId?: string | null;
  profileName?: string | null;
  suspendedAt?: string | null;
  lastActivityAt?: string | null;
  clients?: unknown[];
}

/**
 * Asks first clients the assistants list does not have yet and that never
 * called: shown as "Not connected yet" rather than left out.
 */
function notConnectedAssistants(
  devices: readonly DeviceProfileInfo[],
  listed: readonly AssistantSummary[]
): AssistantSummary[] {
  const known = new Set(listed.map((a) => a.id));
  return devices
    .filter(
      (d) =>
        d.access === "assist" &&
        !d.suspendedAt &&
        !(d.label ?? "").includes("(revoked") &&
        !d.lastActivityAt &&
        (d.clients?.length ?? 0) === 0 &&
        !known.has(d.deviceId ?? d.tokenId) &&
        !known.has(d.tokenId)
    )
    .map((d) => ({
      id: d.deviceId ?? d.tokenId,
      name: deviceDisplayName(d),
      state: "idle" as const,
      lastCallAt: null,
      today: { reads: 0, done: 0, proposed: 0, asked: 0, refused: 0, failed: 0 },
      waiting: { approvals: 0, proposals: 0 },
      budget: [],
    }));
}

export interface OverviewTabProps {
  baseUrl: string;
  tenantId?: string | null | undefined;
  // Still passed by the tab registry; the server figures now live in Health.
  totalTools?: number;
  enabledCount?: number;
  connectorCount?: number;
  logs?: ToolLog[];
  version?: string;
  commitSha?: string | undefined;
}

export function OverviewTab({ baseUrl, tenantId }: OverviewTabProps) {
  const [assistants, setAssistants] = useState<AssistantSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [inboxAvailable, setInboxAvailable] = useState(false);
  const [brainDone, setBrainDone] = useState(false);
  const [hub, setHub] = useState<HubData | null>(null);
  /** Something waits for the owner: "Open Inbox" is the screen's primary. */
  const [waiting, setWaiting] = useState(0);
  const [creating, setCreating] = useState(false);
  /** device id → its profile (profiles v3). */
  const [profileNames, setProfileNames] = useState<Map<string, { id: string; name: string }>>(
    new Map()
  );
  const [devices, setDevices] = useState<DeviceProfileInfo[]>([]);
  /** A client on the main key that looks like a bot. */
  const [botOnMainKey, setBotOnMainKey] = useState<string | null>(null);

  const loadAssistants = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/assistants", { credentials: "include" });
      if (res.status === 403) {
        // Tenant-scoped admin: assistants are managed at root scope only.
        setAssistants([]);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      setAssistants(parseAssistants(await res.json()));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    // fire-and-forget OK: the section shows its own error state
    void loadAssistants();
    const id = setInterval(() => void loadAssistants(), 60_000);
    // The owner Inbox may not exist on this version: link to it only when
    // its summary answers.
    // fire-and-forget OK: without an answer the cards link to Approvals / Proposals
    void fetch("/api/admin/inbox/summary", { credentials: "include" })
      .then(async (r) => {
        setInboxAvailable(r.ok);
        // Only the status matters: release the body (a 404 page) right away.
        await r.body?.cancel();
      })
      .catch(() => setInboxAvailable(false));
    // fire-and-forget OK: profile names and the main-key hint are extras
    void fetch("/api/admin/devices", { credentials: "include" })
      .then(async (r) => {
        if (!r.ok) return;
        const body = (await r.json()) as {
          devices?: DeviceProfileInfo[];
          main?: { unattended?: { client?: string; reason?: string } | null } | null;
        };
        const m = new Map<string, { id: string; name: string }>();
        for (const d of body.devices ?? []) {
          if (!d.profileName) continue;
          const p = { id: d.profileId ?? "", name: d.profileName };
          m.set(d.tokenId, p);
          if (d.deviceId) m.set(d.deviceId, p);
        }
        setProfileNames(m);
        setDevices(body.devices ?? []);
        // Only the server's main-key signal (a reason it gave), never a name.
        const u = body.main?.unattended;
        setBotOnMainKey(u && u.client && u.reason ? u.client : null);
      })
      .catch(() => undefined);
    return () => clearInterval(id);
  }, [loadAssistants]);

  const openCreate = () => setCreating(true);
  const firstClient = hub ? firstConnectedClient(hub) : null;

  return (
    <div className="space-y-[30px]">
      {tenantId && (
        <div className="flex items-center gap-2 border border-accent/30 bg-accent/5 rounded-lg px-4 py-2.5">
          <span className="text-xs font-semibold text-accent-ink">Tenant</span>
          <span className="font-mono text-sm text-text">{tenantId}</span>
        </div>
      )}

      {!tenantId && <ProfilesUpgradeCard botOnMainKey={botOnMainKey} onBot={openCreate} />}

      {hub && neverConnected(hub) && <ConnectFirstClientCard primary={waiting === 0} />}
      {hub && firstClient && <FirstClientCheer client={firstClient} />}

      {/* Redesign 2026-11: what waits for your OK, always first (César inside). */}
      <WaitingCard onCount={setWaiting} />

      <AssistantsSection
        assistants={
          assistants ? [...assistants, ...notConnectedAssistants(devices, assistants)] : null
        }
        failed={failed}
        inboxAvailable={inboxAvailable}
        primary={brainDone && waiting === 0}
        onCreate={openCreate}
        profileOf={(id) => profileNames.get(id) ?? null}
      />

      <HubSection
        assistants={
          assistants
            ? {
                count: assistants.length,
                called: assistants.some((a) => a.lastCallAt !== null),
              }
            : undefined
        }
        onCreateAssistant={openCreate}
        yieldPrimary={waiting > 0}
        onLoad={(h) => {
          setHub(h);
          setBrainDone(!h.adminKeyUsedAt && gettingStartedSteps(h).every((s) => s.done));
        }}
      />

      <UsageCard />

      {creating && (
        <DevicePresetModal
          baseUrl={baseUrl}
          replaceClient={botOnMainKey}
          onClose={() => {
            setCreating(false);
            // fire-and-forget OK: refreshes the cards; errors show in the section
            void loadAssistants();
          }}
        />
      )}
    </div>
  );
}
