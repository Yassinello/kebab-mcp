"use client";

import dynamic from "next/dynamic";
import type { ToolLog } from "@/core/logging";
import type { InstanceConfig } from "@/core/types";
import { TabErrorBoundary } from "./error-boundary";
import { Cesar } from "../components/cesar";
import { resolveTab, type SettingsSection } from "./tab-aliases";

// PERF-02 (v0.11 Phase 43):
// Overview stays eager — it's the default landing. Any `next/dynamic`
// wrapper on Overview would force a network round-trip on first paint
// and defeats the zero-chunk-request promise for the default route.
import { OverviewTab } from "./tabs/overview";

// Type-only re-export for `DocEntry` lives on the eager side so page.tsx
// can still `import { type DocEntry } from "./tabs"` without pulling the
// runtime module into the tabs.tsx chunk.
import type { DocEntry } from "./tabs/documentation";

/**
 * Lightweight loading skeleton shown while a dynamic tab chunk fetches.
 * Intentionally minimal — goal is layout-shift prevention, not a
 * designed loading experience. Matches the Tailwind dashboard palette.
 */
function TabLoadingSkeleton({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 py-8 text-sm text-text-muted">
      <Cesar pose="walk" size={56} animated />
      Loading {label}…
    </div>
  );
}

// Lazy-loaded tabs. Each `dynamic(() => import("./tabs/<name>"))` call
// produces a dedicated chunk the Next runtime fetches on first
// navigation and caches for the session.
//
// `ssr: true` for tabs whose content is deterministic server-side (SEO
// + no-FOUC). `ssr: false` for tabs that poll / stream — SSRing a stale
// snapshot would mislead the user and defeat the point of those tabs.
//
// Simplification 2026-11: Tools, Playground, Health, Storage,
// Documentation and the technical logs are sections of Settings; the
// Settings page lazy-loads each section on its own.
const ConnectorsTab = dynamic(
  () => import("./tabs/connectors").then((m) => ({ default: m.ConnectorsTab })),
  { ssr: true, loading: () => <TabLoadingSkeleton label="Connectors" /> }
);
const SkillsTab = dynamic(() => import("./tabs/skills").then((m) => ({ default: m.SkillsTab })), {
  ssr: true,
  loading: () => <TabLoadingSkeleton label="Skills" />,
});
const SettingsTab = dynamic(
  () => import("./tabs/settings").then((m) => ({ default: m.SettingsTab })),
  { ssr: true, loading: () => <TabLoadingSkeleton label="Settings" /> }
);
// C1.2 / C1.3: the brain pages — About you, Memory — and AI clients.
const ProfileTab = dynamic(
  () => import("./tabs/profile").then((m) => ({ default: m.ProfileTab })),
  { ssr: true, loading: () => <TabLoadingSkeleton label="About you" /> }
);
// Profiles v3 (PRF-10): the list, and one profile (`&id=`) in its editor.
const ProfilesTab = dynamic(
  () => import("./tabs/profiles").then((m) => ({ default: m.ProfilesTab })),
  // ssr: false — fetched and edited client-side from the admin routes.
  { ssr: false, loading: () => <TabLoadingSkeleton label="Profiles" /> }
);
const MemoryTab = dynamic(
  () => import("./tabs/memory").then((m) => ({ default: m.MemoryTab })),
  // ssr: false — the page is driven by client-side browsing and search.
  { ssr: false, loading: () => <TabLoadingSkeleton label="Memory" /> }
);
const DevicesTab = dynamic(
  () => import("./tabs/devices").then((m) => ({ default: m.DevicesTab })),
  { ssr: true, loading: () => <TabLoadingSkeleton label="AI clients" /> }
);
// Inbox (UX audit 2026-11): everything that waits for the owner — outgoing
// actions to approve and brain proposals. `?tab=proposals` lands here.
const InboxTab = dynamic(
  () => import("./tabs/inbox").then((m) => ({ default: m.InboxTab })),
  // ssr: false — the queue is fetched and decided client-side.
  { ssr: false, loading: () => <TabLoadingSkeleton label="Inbox" /> }
);
// AGT-07 / U3: what each assistant did (audit). `?tab=approvals` lands here.
const ActivityTab = dynamic(
  () => import("./tabs/activity").then((m) => ({ default: m.ActivityTab })),
  // ssr: false — fetched client-side from the admin routes.
  { ssr: false, loading: () => <TabLoadingSkeleton label="Activity" /> }
);

// Re-export the DocEntry type for page.tsx. Keeping this under `export
// type` ensures Turbopack does NOT pull the runtime documentation tab
// module into the consumer's chunk.
export type { DocEntry };

export interface ConnectorSummary {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  reason: string;
  toolCount: number;
  requiredEnvVars: string[];
  guide?: string | undefined;
  core?: boolean | undefined;
  tools: {
    name: string;
    description: string;
    deprecated?: string | undefined;
    destructive: boolean;
    /** What the tool does when it is not a read (U10). */
    effect?: "memory" | "outbound" | "external" | "open" | undefined;
  }[];
}

export function ConfigTabs({
  activeTab,
  settingsSection = "general",
  connectors,
  totalTools,
  enabledCount,
  logs,
  baseUrl,
  config,
  docs,
  vaultEnabled,
  hasAuthToken,
  version,
  commitSha,
  tenantId,
  disabledTools,
  tenantIds,
}: {
  activeTab: string;
  /** `?section=` of the Settings page (resolved server-side). */
  settingsSection?: SettingsSection;
  connectors: ConnectorSummary[];
  totalTools: number;
  enabledCount: number;
  logs: ToolLog[];
  baseUrl: string;
  config: InstanceConfig;
  docs: DocEntry[];
  vaultEnabled: boolean;
  hasAuthToken: boolean;
  version: string;
  commitSha?: string | undefined;
  tenantId?: string | null | undefined;
  /** Server-fetched disabled tool names — avoids client-side loading spinner. */
  disabledTools?: string[] | undefined;
  /** Phase 53: tenant IDs discovered from MCP_AUTH_TOKEN_* env vars. */
  tenantIds?: string[] | undefined;
}) {
  let tab: React.ReactNode;
  let section: string;

  switch (resolveTab(activeTab)) {
    case "connectors":
      section = "Connectors";
      tab = <ConnectorsTab connectors={connectors} />;
      break;
    case "skills":
      section = "Skills";
      tab = <SkillsTab />;
      break;
    case "settings":
      section = "Settings";
      // Phase 48 / FACADE-04: scope badge — tenant-scoped admins see
      // their override namespace, root admins see the global config.
      // Phase 48 / ISO-02: the technical logs' tenant selector surfaces
      // only for a root admin (no tenant header). Phase 53: the Health
      // metrics' tenant list comes from MCP_AUTH_TOKEN_* env vars.
      tab = (
        <SettingsTab
          section={settingsSection}
          config={config}
          baseUrl={baseUrl}
          hasAuthToken={hasAuthToken}
          scopeBadge={tenantId ? { mode: "tenant", tenantId } : { mode: "global" }}
          connectors={connectors}
          disabledTools={disabledTools}
          logs={logs}
          rootScope={tenantId == null}
          tenantIds={tenantIds ?? []}
          docs={docs}
        />
      );
      break;
    case "devices":
      section = "AI clients";
      tab = <DevicesTab tenantId={tenantId} baseUrl={baseUrl} connectors={connectors} />;
      break;
    case "profiles":
      section = "Profiles";
      tab = <ProfilesTab />;
      break;
    case "profile":
      section = "About you";
      tab = <ProfileTab vaultEnabled={vaultEnabled} initialPath={config.contextPath} />;
      break;
    case "memory":
      section = "Memory";
      tab = <MemoryTab />;
      break;
    // The old Proposals and Approvals URLs keep working (tab-aliases.ts).
    case "inbox":
      section = "Inbox";
      tab = <InboxTab />;
      break;
    case "activity":
      section = "Activity";
      tab = <ActivityTab />;
      break;
    case "overview":
    default:
      section = "Overview";
      tab = (
        <OverviewTab
          baseUrl={baseUrl}
          totalTools={totalTools}
          enabledCount={enabledCount}
          connectorCount={connectors.length}
          logs={logs}
          version={version}
          commitSha={commitSha}
          tenantId={tenantId}
        />
      );
      break;
  }

  return <TabErrorBoundary section={section}>{tab}</TabErrorBoundary>;
}
