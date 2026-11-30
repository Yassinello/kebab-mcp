/**
 * Legacy dashboard tab ids → where they live now. Bookmarks keep working.
 * Shared by the page (server), the tab switch and the sidebar (client): no
 * React, no Node import.
 *
 * - UX audit 2026-11: the proposal queue is part of the Inbox, the
 *   Approvals tab is the Activity log.
 * - Simplification 2026-11: "Devices" is shown as "AI clients"
 *   (`?tab=clients` is an alias of `?tab=devices`, which stays canonical).
 * - Simplification 2026-11: Tools, Playground, Health, Storage,
 *   Documentation and Logs are sections of the one Settings page
 *   (`/config?tab=settings&section=<id>`); the page redirects their old
 *   URLs there (see `legacyConfigRedirect`).
 */
const TAB_ALIASES: Readonly<Record<string, string>> = {
  proposals: "inbox",
  approvals: "activity",
  clients: "devices",
};

/** The one "connect a client" entry point: the AI clients page opens its chooser. */
export const CONNECT_CLIENT_HREF = "/config?tab=devices&connect=1";

/** The sections of the Settings page, in display order. */
export const SETTINGS_SECTIONS = [
  "general",
  "storage",
  "data",
  "health",
  "documentation",
  "tools",
  "playground",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Sections shown only in developer mode (or when a link opens one). */
export const DEVELOPER_SECTIONS: readonly SettingsSection[] = ["tools", "playground"];

interface SettingsTarget {
  section: SettingsSection;
  /** Sub-view forced by the old URL (Custom tools, Technical logs). */
  sub?: string;
}

/** Old top-level tabs that are now a section of Settings. */
const SETTINGS_TAB_ALIASES: Readonly<Record<string, SettingsTarget>> = {
  tools: { section: "tools" },
  "custom-tools": { section: "tools", sub: "custom" },
  playground: { section: "playground" },
  health: { section: "health" },
  logs: { section: "health", sub: "logs" },
  storage: { section: "storage" },
  documentation: { section: "documentation" },
};

export function resolveTab(tab: string | null | undefined): string {
  const t = tab || "overview";
  if (Object.hasOwn(SETTINGS_TAB_ALIASES, t)) return "settings";
  return TAB_ALIASES[t] ?? t;
}

/** `?section=` of the Settings page; anything unknown is General. */
export function resolveSettingsSection(section: string | null | undefined): SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(section ?? "")
    ? (section as SettingsSection)
    : "general";
}

/** `/config?…` link to a Settings section, e.g. settingsHref("health"). */
export function settingsHref(section: SettingsSection, extra: Record<string, string> = {}): string {
  const qs = new URLSearchParams({ tab: "settings", section, ...extra });
  return `/config?${qs.toString()}`;
}

/**
 * The canonical URL for an old dashboard link, or null when the link is
 * already canonical. Other query parameters (`edit`, `tenant`…) are kept.
 */
export function legacyConfigRedirect(
  params: Readonly<Record<string, string | string[] | undefined>>
): string | null {
  const tab = typeof params.tab === "string" ? params.tab : "";
  const sub = typeof params.sub === "string" ? params.sub : "";
  let target: SettingsTarget | null = null;
  if (Object.hasOwn(SETTINGS_TAB_ALIASES, tab)) {
    target = SETTINGS_TAB_ALIASES[tab] ?? null;
  } else if (tab === "settings" && sub === "storage") {
    // C1.5 sub-tab link (?tab=settings&sub=storage).
    target = { section: "storage" };
  } else if (tab === "settings" && sub === "devices") {
    return "/config?tab=devices";
  } else if (tab === "profile" && sub === "data") {
    // "Take your brain to go": the old About you → Your data sub-tab.
    return settingsHref("data");
  }
  if (!target) return null;

  const qs = new URLSearchParams({ tab: "settings", section: target.section });
  for (const [k, v] of Object.entries(params)) {
    if (k === "tab" || k === "section" || typeof v !== "string") continue;
    if (k === "sub" && (target.sub || tab === "settings")) continue;
    qs.set(k, v);
  }
  if (target.sub) qs.set("sub", target.sub);
  return `/config?${qs.toString()}`;
}
