"use client";

import { PRODUCT } from "@/core/constants/brand";
import { useEffect, useId, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import pkg from "../package.json";
import { DoggybrainLogo } from "./components/doggybrain-logo";
import { StorageModeBadge } from "./components/storage-mode-badge";
import { OutlineIcon } from "./components/outline-icon";
import { AppearanceControl } from "./components/theme";
import { resolveTab } from "./config/tab-aliases";

const VERSION = `v${pkg.version}`;

interface NavItem {
  href: string;
  tab: string;
  label: string;
  icon: string;
  /** Opens in a new tab (Help & docs, on the site). */
  external?: boolean;
}

interface NavGroup {
  /** Small-caps label above the group; none for the first group. */
  label: string | null;
  items: NavItem[];
}

// Redesign 2026-11 ("cockpit"): no top bar on desktop, one full-height
// sidebar. What happens (Overview, Inbox, Activity), what every AI client
// shares (Your brain) and who gets in (Access); Help & docs, Settings and
// the owner menu pinned at the bottom. Tools, Playground, Health, Storage,
// Documentation and the technical logs are sections of Settings; their old
// URLs still work (app/config/tab-aliases.ts).
export const NAV_GROUPS: NavGroup[] = [
  {
    label: null,
    items: [
      { href: "/config", tab: "overview", label: "Overview", icon: "grid" },
      // UX audit 2026-11 (U1): what waits for the owner, with its count.
      // The Proposals tab is part of it (?tab=proposals lands here).
      { href: "/config?tab=inbox", tab: "inbox", label: "Inbox", icon: "inbox" },
      // AGT-07 / U3: what each assistant did (?tab=approvals lands here).
      { href: "/config?tab=activity", tab: "activity", label: "Activity", icon: "activity" },
    ],
  },
  {
    label: "Your brain",
    items: [
      { href: "/config?tab=profile", tab: "profile", label: "About you", icon: "user" },
      { href: "/config?tab=skills", tab: "skills", label: "Skills", icon: "sparkles" },
      { href: "/config?tab=memory", tab: "memory", label: "Memory", icon: "notebook" },
      { href: "/config?tab=connectors", tab: "connectors", label: "Connectors", icon: "plug" },
    ],
  },
  {
    label: "Access",
    items: [
      { href: "/config?tab=profiles", tab: "profiles", label: "Profiles", icon: "id-card" },
      // The URL keeps its old id; ?tab=clients is an alias.
      { href: "/config?tab=devices", tab: "devices", label: "AI clients", icon: "devices" },
    ],
  },
];

export const PRIMARY_NAV: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/** Pinned at the bottom: how Doggybrain works, on the site (new tab). */
export const HELP_NAV: NavItem = {
  href: `${PRODUCT.siteUrl}/how-it-works`,
  tab: "help",
  label: "Help & docs",
  icon: "help",
  external: true,
};

/** Pinned at the bottom, above the owner menu. */
export const SETTINGS_NAV: NavItem = {
  href: "/config?tab=settings",
  tab: "settings",
  label: "Settings",
  icon: "settings",
};

/** Every link of the sidebar, top to bottom. */
export const ALL_NAV: NavItem[] = [...PRIMARY_NAV, HELP_NAV, SETTINGS_NAV];

const FOCUS_RING =
  "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** Inbox count pill (sidebar item, phone menu button). */
function CountBadge({ count, className = "" }: { count: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`min-w-[22px] rounded-full border-[1.5px] border-[#17171c] bg-accent px-[7px] text-center text-xs font-bold leading-[18px] text-on-accent tabular-nums ${className}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

function NavLink({
  item,
  active,
  disabled,
  badge,
}: {
  item: NavItem;
  active: boolean;
  disabled: boolean;
  /** Pending count shown after the label (Inbox). */
  badge?: number | null | undefined;
}) {
  return (
    <li>
      <a
        href={disabled ? undefined : item.href}
        aria-current={active ? "page" : undefined}
        aria-disabled={disabled || undefined}
        {...(item.external ? { target: "_blank", rel: "noopener" } : {})}
        // MOBILE-01: min-h-11 (~44px) keeps a thumb-sized hit area on
        // phones; md: returns to the compact desktop density.
        className={`relative flex min-h-11 items-center gap-[11px] rounded-[10px] px-2.5 py-2 text-[14.5px] transition-colors md:min-h-0 [@media(max-height:700px)]:md:py-1.5 ${FOCUS_RING} ${
          active
            ? "bg-accent-soft font-bold text-text before:absolute before:-left-3.5 before:top-2 before:bottom-2 before:w-1 before:rounded-r before:bg-accent"
            : disabled
              ? "cursor-not-allowed font-medium text-text-muted opacity-60"
              : "font-medium text-text hover:bg-bg-soft"
        }`}
      >
        <span className={active ? "text-accent-ink" : "text-text"}>
          <OutlineIcon name={item.icon} />
        </span>
        <span className="flex-1">{item.label}</span>
        {item.external && (
          <>
            <OutlineIcon name="external" size={14} className="text-text-muted" />
            <span className="sr-only">{" (opens in a new tab)"}</span>
          </>
        )}
        {!disabled && badge ? (
          <span data-testid={`nav-badge-${item.tab}`}>
            <CountBadge count={badge} />
            <span className="sr-only">{`, ${badge} waiting`}</span>
          </span>
        ) : null}
        {disabled && (
          <span className="rounded bg-bg-soft px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-text-muted">
            Locked
          </span>
        )}
      </a>
    </li>
  );
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  const first = parts[0] ?? "";
  const last = parts[parts.length - 1] ?? "";
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  return ((first[0] ?? "") + (last[0] ?? "")).toUpperCase();
}

function useCurrentTab(): string {
  const searchParams = useSearchParams();
  // Legacy ids highlight the page that replaced them: ?tab=proposals the
  // Inbox, ?tab=approvals Activity, ?tab=clients AI clients, ?tab=tools…
  // Settings.
  return resolveTab(searchParams?.get("tab"));
}

/** Fired by the Inbox after a decision (app/config/tabs/inbox.tsx). */
const INBOX_CHANGED_EVENT = "kebab:inbox-changed";
const INBOX_REFRESH_MS = 60_000;
const TITLE_COUNT_RE = /^\(\d+\+?\)\s+/;

/**
 * U1 (UX audit 2026-11): how many things wait for the owner (pending
 * previews + pending brain proposals), from GET /api/admin/inbox/summary.
 * Refreshed on window focus, every 60 s and after an Inbox decision; also
 * written in the document title as `(N) <title>`. `null` until known or
 * when the route is not reachable (signed out, setup mode).
 */
function useInboxCount(enabled: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const res = await fetch("/api/admin/inbox/summary", { credentials: "include" });
        if (!res.ok) return;
        const body = (await res.json()) as { total?: unknown };
        if (!cancelled && typeof body.total === "number") setCount(body.total);
      } catch {
        // silent-swallow-ok: the badge keeps its last value; the next refresh retries.
      }
    };
    const onFocus = () => void refresh();
    // fire-and-forget OK: first count; refresh() never throws.
    void refresh();
    const timer = setInterval(onFocus, INBOX_REFRESH_MS);
    window.addEventListener("focus", onFocus);
    window.addEventListener(INBOX_CHANGED_EVENT, onFocus);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(INBOX_CHANGED_EVENT, onFocus);
    };
  }, [enabled]);
  useEffect(() => {
    if (count === null || typeof document === "undefined") return;
    const base = document.title.replace(TITLE_COUNT_RE, "");
    document.title = count > 0 ? `(${count > 99 ? "99+" : count}) ${base}` : base;
  }, [count]);
  return count;
}

/** Sign out of this browser: expire the admin cookie, back to the sign-in page. */
async function signOut(): Promise<boolean> {
  try {
    const res = await fetch("/api/admin/sign-out", { method: "POST", credentials: "include" });
    if (!res.ok) return false;
    window.location.assign("/config");
    return true;
  } catch {
    return false;
  }
}

/**
 * The owner block at the bottom of the sidebar: initials and display name.
 * Opens a small panel (a disclosure, Escape closes it) with Appearance
 * (Light / Dark / System), the version and storage, and Sign out.
 */
function OwnerMenu({ displayName, disabled }: { displayName: string; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const panelId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const itemClass = `flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm font-medium text-text hover:bg-bg-soft ${FOCUS_RING}`;

  return (
    <div className="relative" ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        className={`flex w-full items-center gap-[11px] rounded-xl p-2 text-left transition-colors hover:bg-bg-soft aria-expanded:bg-bg-soft ${FOCUS_RING}`}
      >
        <span
          aria-hidden="true"
          className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full border-2 border-[#17171c] bg-accent font-display text-sm font-extrabold text-[#17171c]"
        >
          {getInitials(displayName)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-bold leading-tight text-text">{displayName}</span>
          <span className="sr-only">, account menu</span>
          <span aria-hidden="true" className="block text-[12.5px] text-text-muted">
            {disabled ? "Setup mode" : "Owner"}
          </span>
        </span>
        <OutlineIcon name="chevrons-up-down" size={16} className="text-text-muted" />
      </button>
      {open && (
        <div
          id={panelId}
          className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-50 rounded-[14px] border border-border bg-bg p-3 shadow-[0_14px_34px_rgba(23,23,28,0.18)]"
        >
          <AppearanceControl />
          <div className="-mx-3 mb-1.5 mt-3 h-px bg-border" />
          <p className="flex flex-wrap items-center gap-1.5 px-2 pb-1 text-xs text-text-muted">
            <span>{VERSION}</span>
            <span aria-hidden="true">·</span>
            <span>Storage</span>
            <StorageModeBadge />
          </p>
          <a href={PRODUCT.repoUrl} target="_blank" rel="noopener" className={itemClass}>
            <OutlineIcon name="github" size={16} />
            <span className="flex-1">GitHub repository</span>
            <OutlineIcon name="external" size={14} className="text-text-muted" />
            <span className="sr-only">{" (opens in a new tab)"}</span>
          </a>
          <button
            type="button"
            className={itemClass}
            onClick={() => {
              setSignOutFailed(false);
              // fire-and-forget OK: signOut() never throws; failure is shown below.
              void signOut().then((ok) => setSignOutFailed(!ok));
            }}
          >
            <OutlineIcon name="log-out" size={16} />
            Sign out
          </button>
          {signOutFailed && (
            <p role="alert" className="px-2 pt-1 text-xs text-red">
              Could not sign out. Try again.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function Sidebar({
  displayName = "Owner",
  setupMode = false,
  mobileOpen = false,
  onClose,
  inboxCount: inboxCountProp,
}: {
  displayName?: string | undefined;
  setupMode?: boolean | undefined;
  /** Phones: the menu button of the top bar opens the sidebar as a drawer. */
  mobileOpen?: boolean | undefined;
  /** Phones: close the drawer (its close button). */
  onClose?: (() => void) | undefined;
  /** The Inbox count, when the shell already fetches it (else fetched here). */
  inboxCount?: number | null | undefined;
}) {
  const pathname = usePathname();
  const currentTab = useCurrentTab();
  const onConfig = pathname === "/config";
  const disabled = setupMode && pathname !== "/welcome";
  const ownCount = useInboxCount(!setupMode && inboxCountProp === undefined);
  const inboxCount = inboxCountProp === undefined ? ownCount : inboxCountProp;
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (mobileOpen) closeRef.current?.focus();
  }, [mobileOpen]);
  const groupLabel =
    "px-2.5 pb-1.5 pt-2.5 text-[11px] font-bold uppercase tracking-[0.09em] text-text-muted [@media(max-height:700px)]:md:pt-1";
  return (
    <aside
      id="sidebar"
      className={`${mobileOpen ? "fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] shadow-[6px_0_0_rgba(0,0,0,0.12)]" : "hidden"}
        md:sticky md:top-0 md:z-auto md:flex md:h-screen md:w-64 md:max-w-none md:shadow-none
        flex-col gap-5 overflow-y-auto border-r border-border bg-bg-sidebar px-3.5 pb-3.5 pt-[22px]
        [@media(max-height:700px)]:md:gap-3.5 [@media(max-height:700px)]:md:pt-4`}
    >
      <div className="flex items-center justify-between gap-2">
        <a
          href={disabled ? undefined : "/config"}
          className={`flex items-center gap-1 rounded-lg px-0.5 text-text ${FOCUS_RING}`}
        >
          <DoggybrainLogo size={46} />
          <span className="font-display text-[21px] font-extrabold leading-none tracking-[-0.03em]">
            {PRODUCT.name}
          </span>
        </a>
        {mobileOpen && (
          <button
            ref={closeRef}
            type="button"
            aria-label="Close menu"
            onClick={onClose}
            className={`inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-control bg-bg text-text md:hidden ${FOCUS_RING}`}
          >
            <OutlineIcon name="x" size={20} />
          </button>
        )}
      </div>

      <nav
        className="flex flex-1 flex-col gap-5 [@media(max-height:700px)]:md:gap-3.5"
        aria-label="Dashboard"
      >
        {NAV_GROUPS.map((group, gi) => {
          const labelId = group.label ? `nav-group-${gi}` : undefined;
          return (
            <div key={group.label ?? `group-${gi}`}>
              {group.label && (
                <p id={labelId} className={groupLabel}>
                  {group.label}
                </p>
              )}
              <ul className="flex flex-col gap-0.5" aria-labelledby={labelId}>
                {group.items.map((item) => (
                  <NavLink
                    key={item.href}
                    item={item}
                    active={onConfig && currentTab === item.tab}
                    disabled={disabled}
                    badge={item.tab === "inbox" ? inboxCount : null}
                  />
                ))}
              </ul>
            </div>
          );
        })}

        {/* Pinned at the bottom: help on the site, Settings, the owner. */}
        <div className="mt-auto flex flex-col gap-2 border-t border-border pt-3">
          <ul className="flex flex-col gap-0.5">
            <NavLink item={HELP_NAV} active={false} disabled={false} />
            <NavLink
              item={SETTINGS_NAV}
              active={onConfig && currentTab === SETTINGS_NAV.tab}
              disabled={disabled}
            />
          </ul>
        </div>
      </nav>
      <OwnerMenu displayName={displayName} disabled={disabled} />
    </aside>
  );
}

/**
 * Phones (< 768 px): a slim bar with the menu button (the Inbox count on
 * it) and the logo. The menu opens the sidebar as a drawer.
 */
function MobileTopBar({
  mobileOpen,
  onOpen,
  inboxCount,
}: {
  mobileOpen: boolean;
  onOpen: () => void;
  inboxCount: number | null;
}) {
  return (
    <header className="sticky top-0 z-40 flex items-center gap-3 border-b border-border bg-bg-app px-4 py-2 md:hidden">
      <button
        type="button"
        aria-label={inboxCount ? `Open menu, ${inboxCount} waiting in Inbox` : "Open menu"}
        aria-expanded={mobileOpen}
        aria-controls="sidebar"
        onClick={onOpen}
        className={`relative inline-flex h-11 w-11 items-center justify-center rounded-[10px] border border-control bg-bg text-text ${FOCUS_RING}`}
      >
        <OutlineIcon name="menu" size={20} />
        {inboxCount ? (
          <span data-testid="menu-badge-inbox" className="absolute -right-2 -top-1.5">
            <CountBadge
              count={inboxCount}
              className="min-w-[18px] px-[5px] text-[11px] leading-4"
            />
          </span>
        ) : null}
      </button>
      <a
        href="/config"
        className={`flex items-center gap-1 rounded-md font-display text-lg font-extrabold tracking-[-0.03em] text-text ${FOCUS_RING}`}
      >
        <DoggybrainLogo size={36} />
        {PRODUCT.name}
      </a>
    </header>
  );
}

/**
 * UX 2026-11 (page alignment): every dashboard page sits in the same
 * container — one left offset from the sidebar, one maximum width, one top
 * padding and one title block — whatever the tab. Tabs never add their own
 * outer padding or centring: a narrower reading column is a left-aligned
 * `max-w-*` inside the container, so the left edge never moves.
 */
// UX 2026-12: the page fills the width next to the sidebar — 24px from it,
// 32px from the right edge, never centred in the free space — with a
// generous maximum width only on very wide screens (≥ 2200px).
export const PAGE_MAIN = "min-w-0 px-4 pb-12 pt-[22px] md:px-10 xl:px-14 md:pb-16 md:pt-10";
export const PAGE_CONTAINER = "w-full min-[2200px]:max-w-[1880px]";

/** The title block of a dashboard page: title, one-line subtitle, its primary action. */
export function PageTitle({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string | undefined;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col items-start justify-between gap-3 md:flex-row md:items-end md:gap-5">
      <div className="min-w-0">
        <h1
          data-testid="page-title"
          className="font-display text-[28px] font-extrabold leading-[1.05] tracking-[-0.035em] text-text md:text-[34px]"
        >
          {title}
        </h1>
        {subtitle && <p className="mt-1.5 text-[15px] text-text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="shrink-0 pb-1 pr-1">{actions}</div>}
    </div>
  );
}

export function AppShell({
  children,
  title,
  subtitle,
  actions,
  displayName = "Owner",
  setupMode,
}: {
  children: React.ReactNode;
  title: string;
  subtitle?: string;
  /** The page's primary action, at the right of its title. */
  actions?: React.ReactNode;
  displayName?: string;
  setupMode?: boolean;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const inboxCount = useInboxCount(!setupMode);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen]);
  return (
    <div className="min-h-screen bg-bg-app md:grid md:grid-cols-[16rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-bg focus:px-3 focus:py-2 focus:text-sm focus:text-accent-ink focus:shadow"
      >
        Skip to content
      </a>
      <MobileTopBar
        mobileOpen={mobileOpen}
        onOpen={() => setMobileOpen(true)}
        inboxCount={inboxCount}
      />
      {mobileOpen && (
        <div
          aria-hidden="true"
          data-testid="drawer-scrim"
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-40 bg-[rgba(23,23,28,0.45)] md:hidden"
        />
      )}
      <Sidebar
        displayName={displayName}
        setupMode={setupMode}
        mobileOpen={mobileOpen}
        onClose={() => setMobileOpen(false)}
        inboxCount={setupMode ? null : inboxCount}
      />
      <main id="main" className={PAGE_MAIN}>
        <div className={PAGE_CONTAINER} data-testid="page-container">
          <PageTitle title={title} subtitle={subtitle} actions={actions} />
          {children}
        </div>
      </main>
    </div>
  );
}
