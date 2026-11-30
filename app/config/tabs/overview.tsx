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
import { UsageCard } from "./overview/usage-card";
import { HubSection } from "./overview/hub-card";
import { gettingStartedSteps } from "./overview/hub-state";
import { AssistantsSection } from "./overview/assistants";
import { parseAssistants, type AssistantSummary } from "./overview/assistant-state";
import { DevicePresetModal } from "./device-preset-modal";
import { ProfilesUpgradeCard } from "./overview/profiles-upgrade";

interface DeviceProfileInfo {
  tokenId: string;
  deviceId?: string | null;
  profileName?: string | null;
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
  const [creating, setCreating] = useState(false);
  /** device id → its profile's name (profiles v3). */
  const [profileNames, setProfileNames] = useState<Map<string, string>>(new Map());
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
          main?: { unattended?: { client?: string } | null } | null;
        };
        const m = new Map<string, string>();
        for (const d of body.devices ?? []) {
          if (!d.profileName) continue;
          m.set(d.tokenId, d.profileName);
          if (d.deviceId) m.set(d.deviceId, d.profileName);
        }
        setProfileNames(m);
        setBotOnMainKey(body.main?.unattended?.client ?? null);
      })
      .catch(() => undefined);
    return () => clearInterval(id);
  }, [loadAssistants]);

  const openCreate = () => setCreating(true);

  return (
    <div className="space-y-8">
      {tenantId && (
        <div className="flex items-center gap-2 border border-accent/30 bg-accent/5 rounded-lg px-4 py-2.5">
          <span className="text-xs font-semibold text-accent">Tenant</span>
          <span className="font-mono text-sm text-text">{tenantId}</span>
        </div>
      )}

      {!tenantId && <ProfilesUpgradeCard botOnMainKey={botOnMainKey} onBot={openCreate} />}

      <AssistantsSection
        assistants={assistants}
        failed={failed}
        inboxAvailable={inboxAvailable}
        primary={brainDone}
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
        onLoad={(hub) =>
          setBrainDone(!hub.adminKeyUsedAt && gettingStartedSteps(hub).every((s) => s.done))
        }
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
