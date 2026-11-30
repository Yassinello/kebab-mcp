"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { ToolLog } from "@/core/logging";
import type { InstanceConfig } from "@/core/types";
import { PRODUCT } from "@/core/constants/brand";
import type { ConnectorSummary } from "../tabs";
import type { DocEntry } from "./documentation";
import { OutlineIcon } from "../../components/outline-icon";
import { TabPanel, UnderlineTabs, useSubTab } from "../../components/page-tabs";
import { GeneralSection } from "./settings/general-section";
import {
  DEVELOPER_SECTIONS,
  SETTINGS_SECTIONS,
  settingsHref,
  type SettingsSection,
} from "../tab-aliases";

/**
 * Simplification 2026-11 ("Il y a bcp d'options dans l'UI, ça fait limite
 * peur"): one Settings page with sections and an in-page section list —
 * General, Storage, Health (with the technical logs), Documentation — and,
 * behind "Developer mode", Tools and Playground. The old top-level tabs
 * redirect here (tab-aliases.ts). The section lives in `?section=`; each
 * section's code loads on its own.
 */

function SectionLoading() {
  return <p className="text-sm text-text-muted">Loading…</p>;
}

const StorageTab = dynamic(() => import("./storage").then((m) => ({ default: m.StorageTab })), {
  ssr: false,
  loading: SectionLoading,
});
const YourDataPage = dynamic(
  () => import("./your-data-page").then((m) => ({ default: m.YourDataPage })),
  // ssr: false — counts and file handling need the browser.
  { ssr: false, loading: SectionLoading }
);
const HealthTab = dynamic(() => import("./health").then((m) => ({ default: m.HealthTab })), {
  // ssr: false — health polls /api/health on an interval.
  ssr: false,
  loading: SectionLoading,
});
const LogsTab = dynamic(() => import("./logs").then((m) => ({ default: m.LogsTab })), {
  // ssr: false — the logs are a live stream.
  ssr: false,
  loading: SectionLoading,
});
const DocumentationTab = dynamic(
  () => import("./documentation").then((m) => ({ default: m.DocumentationTab })),
  { ssr: true, loading: SectionLoading }
);
const ToolsTab = dynamic(() => import("./tools").then((m) => ({ default: m.ToolsTab })), {
  ssr: true,
  loading: SectionLoading,
});
const PlaygroundTab = dynamic(
  () => import("./playground").then((m) => ({ default: m.PlaygroundTab })),
  // ssr: false — browser-only APIs (fetch loops, client state).
  { ssr: false, loading: SectionLoading }
);

const SECTION_META: Record<SettingsSection, { label: string; icon: string; text: string }> = {
  general: {
    label: "General",
    icon: "settings",
    text: "Your name, time zone and language, plus backup and updates.",
  },
  storage: {
    label: "Storage",
    icon: "database",
    text: "Where your credentials, skills and notes are kept.",
  },
  data: {
    label: "Your data",
    icon: "package",
    text: "Take your brain to go, bring it into another instance, or keep a readable copy.",
  },
  health: {
    label: "Health",
    icon: "heart",
    text: "Is the server well? Live diagnostics and the technical logs.",
  },
  documentation: {
    label: "Documentation",
    icon: "book",
    text: "Guides and answers, and where to get help.",
  },
  tools: {
    label: "Tools",
    icon: "terminal",
    text: "Every tool your AI clients can call, and your custom tools.",
  },
  playground: {
    label: "Playground",
    icon: "play",
    text: "Run a tool by hand and see exactly what it returns.",
  },
};

const DEVELOPER_MODE_KEY = "kebab.settings.developerMode";

/** Developer mode: remembered per browser; off by default. */
function useDeveloperMode(): [boolean, (next: boolean) => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    try {
      setOn(localStorage.getItem(DEVELOPER_MODE_KEY) === "1");
    } catch {
      // localStorage unavailable — developer mode stays off
    }
  }, []);
  const set = (next: boolean) => {
    setOn(next);
    try {
      localStorage.setItem(DEVELOPER_MODE_KEY, next ? "1" : "0");
    } catch {
      // localStorage unavailable — the choice lasts for this page only
    }
  };
  return [on, set];
}

const isDeveloperSection = (s: SettingsSection) => DEVELOPER_SECTIONS.includes(s);

const FOCUS = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent";

function DeveloperToggle({ on, onChange }: { on: boolean; onChange: (next: boolean) => void }) {
  return (
    <div className="flex items-start gap-3">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby="developer-mode-label"
        aria-describedby="developer-mode-help"
        onClick={() => onChange(!on)}
        className={`mt-0.5 w-9 h-5 shrink-0 rounded-full relative transition-colors ${FOCUS} ${
          on ? "bg-accent" : "bg-border"
        }`}
      >
        <span
          aria-hidden="true"
          className={`w-3.5 h-3.5 rounded-full bg-bg shadow-sm absolute top-[3px] transition-all ${
            on ? "left-[19px]" : "left-[3px]"
          }`}
        />
      </button>
      <span className="min-w-0">
        <span id="developer-mode-label" className="block text-sm font-medium text-text">
          Developer mode
        </span>
        <span id="developer-mode-help" className="block text-xs text-text-muted">
          Shows Tools and Playground.
        </span>
      </span>
    </div>
  );
}

function SectionNav({
  current,
  developer,
  onDeveloperChange,
}: {
  current: SettingsSection;
  developer: boolean;
  onDeveloperChange: (next: boolean) => void;
}) {
  const router = useRouter();
  const shown = SETTINGS_SECTIONS.filter((s) => developer || !isDeveloperSection(s));
  const base = shown.filter((s) => !isDeveloperSection(s));
  const dev = shown.filter(isDeveloperSection);
  const item = (s: SettingsSection) => {
    const active = s === current;
    return (
      <li key={s}>
        <Link
          href={settingsHref(s)}
          scroll={false}
          aria-current={active ? "page" : undefined}
          className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${FOCUS} ${
            active
              ? "bg-bg-nav-active text-text font-medium"
              : "text-text-dim hover:bg-bg-muted hover:text-text"
          }`}
        >
          <span className={active ? "text-text" : "text-text-muted"}>
            <OutlineIcon name={SECTION_META[s].icon} size={16} />
          </span>
          {SECTION_META[s].label}
        </Link>
      </li>
    );
  };
  return (
    <div className="md:sticky md:top-6 md:self-start">
      {/* Phones: one select instead of a list. */}
      <div className="md:hidden">
        <label htmlFor="settings-section-select" className="block text-xs text-text-muted mb-1">
          Section
        </label>
        <select
          id="settings-section-select"
          value={current}
          onChange={(e) => router.push(settingsHref(e.target.value as SettingsSection))}
          className="w-full min-h-11 bg-bg border border-border rounded-lg px-3 text-sm text-text"
        >
          {shown.map((s) => (
            <option key={s} value={s}>
              {isDeveloperSection(s)
                ? `Developer · ${SECTION_META[s].label}`
                : SECTION_META[s].label}
            </option>
          ))}
        </select>
      </div>
      <nav aria-label="Settings sections" className="hidden md:block">
        <ul className="space-y-0.5">{base.map(item)}</ul>
        {dev.length > 0 && (
          <>
            <p
              id="settings-developer-group"
              className="px-3 mt-5 mb-1.5 text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted"
            >
              Developer
            </p>
            <ul className="space-y-0.5" aria-labelledby="settings-developer-group">
              {dev.map(item)}
            </ul>
          </>
        )}
      </nav>
      <div className="mt-4 md:mt-6 md:px-3 md:pt-4 md:border-t md:border-border">
        <DeveloperToggle on={developer} onChange={onDeveloperChange} />
      </div>
    </div>
  );
}

const DOC_LINKS: { label: string; href: string }[] = [
  { label: "GitHub repository", href: PRODUCT.repoUrl },
  { label: "Report a problem", href: `${PRODUCT.repoUrl}/issues` },
  { label: "Release notes", href: `${PRODUCT.repoUrl}/releases` },
];

const HEALTH_VIEWS = ["status", "logs"] as const;

function HealthSection({
  logs,
  rootScope,
  tenantIds,
}: {
  logs: ToolLog[];
  rootScope: boolean;
  tenantIds: string[];
}) {
  const [view, setView] = useSubTab(HEALTH_VIEWS, "status");
  return (
    <div>
      <UnderlineTabs
        label="Health views"
        idBase="health"
        value={view}
        onChange={setView}
        tabs={[
          { id: "status", label: "Status" },
          { id: "logs", label: "Technical logs" },
        ]}
      />
      <TabPanel idBase="health" value={view}>
        {view === "status" ? (
          <HealthTab rootScope={rootScope} tenantIds={tenantIds} />
        ) : (
          // Phase 48 / ISO-02: the scope selector shows for a root admin only.
          <LogsTab initialLogs={logs} initialIsRootScope={rootScope} />
        )}
      </TabPanel>
    </div>
  );
}

export function SettingsTab({
  section = "general",
  config,
  baseUrl,
  hasAuthToken,
  scopeBadge,
  connectors = [],
  disabledTools,
  logs = [],
  rootScope = true,
  tenantIds = [],
  docs = [],
}: {
  /** `?section=`, resolved server-side (tab-aliases.ts). */
  section?: SettingsSection;
  config: InstanceConfig;
  baseUrl: string;
  hasAuthToken: boolean;
  /**
   * Phase 48 / FACADE-04: identifies whether the operator is viewing
   * global settings or a specific tenant's override. Shown as a small
   * read-only badge above the fields of the General section.
   */
  scopeBadge?: { mode: "global" | "tenant"; tenantId?: string } | null;
  connectors?: ConnectorSummary[];
  /** Server-fetched disabled tool names (Tools section). */
  disabledTools?: string[] | undefined;
  /** Recent tool calls (Health → Technical logs). */
  logs?: ToolLog[];
  /** No tenant cookie: root admin (Health metrics and logs scope). */
  rootScope?: boolean;
  tenantIds?: string[];
  /** Documentation entries, loaded for the Documentation section only. */
  docs?: DocEntry[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [developerPref, setDeveloperPref] = useDeveloperMode();
  // A link to a developer section (an old ?tab=tools bookmark) shows it
  // even when developer mode is off.
  const developer = developerPref || isDeveloperSection(section);
  const onDeveloperChange = (next: boolean) => {
    setDeveloperPref(next);
    if (!next && isDeveloperSection(section)) router.push(settingsHref("general"));
  };
  const sub = searchParams?.get("sub");
  const meta = SECTION_META[section];

  let body: ReactNode;
  switch (section) {
    case "storage":
      body = <StorageTab />;
      break;
    case "data":
      body = <YourDataPage highlightImport={searchParams?.get("import") === "1"} />;
      break;
    case "health":
      body = <HealthSection logs={logs} rootScope={rootScope} tenantIds={tenantIds} />;
      break;
    case "documentation":
      body = (
        <div className="space-y-8">
          <ul className="flex flex-wrap gap-2" aria-label="Help links">
            {DOC_LINKS.map((l) => (
              <li key={l.href}>
                <a
                  href={l.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-sm text-text-dim hover:bg-bg-muted hover:text-text ${FOCUS}`}
                >
                  {l.label}
                  <OutlineIcon name="external" size={13} />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </li>
            ))}
          </ul>
          <DocumentationTab docs={docs} />
        </div>
      );
      break;
    case "tools":
      body = <ToolsTab connectors={connectors} initialDisabledTools={disabledTools} />;
      break;
    case "playground":
      body = <PlaygroundTab />;
      break;
    case "general":
    default:
      body = (
        <GeneralSection
          config={config}
          baseUrl={baseUrl}
          hasAuthToken={hasAuthToken}
          scopeBadge={scopeBadge}
          openBlock={sub === "mcp" || sub === "advanced" ? sub : null}
        />
      );
      break;
  }

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-[12.5rem_minmax(0,1fr)] md:gap-10">
      <SectionNav current={section} developer={developer} onDeveloperChange={onDeveloperChange} />
      <section aria-labelledby="settings-section-title" className="min-w-0">
        <div className="mb-6">
          <h2 id="settings-section-title" className="text-lg font-semibold text-text">
            {meta.label}
          </h2>
          <p className="text-sm text-text-dim mt-1">{meta.text}</p>
        </div>
        <div className={section === "general" ? "max-w-2xl" : ""}>{body}</div>
      </section>
    </div>
  );
}
