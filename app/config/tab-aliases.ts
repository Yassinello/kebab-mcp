/**
 * Legacy dashboard tab ids → the tab that replaced them (UX audit 2026-11):
 * the proposal queue is part of the Inbox, the Approvals tab is the
 * Activity log. Bookmarks keep working. Shared by the page (server), the
 * tab switch and the sidebar (client): no React, no Node import.
 */
const TAB_ALIASES: Readonly<Record<string, string>> = {
  proposals: "inbox",
  approvals: "activity",
};

export function resolveTab(tab: string | null | undefined): string {
  const t = tab || "overview";
  return TAB_ALIASES[t] ?? t;
}
