/**
 * 2026-11 audit (C1.1) — what the Overview says about the user's hub:
 * the "Getting started" steps and the one next action, computed from
 * GET /api/config/hub. Pure functions, unit-tested.
 */

import { SETUP_PHRASE } from "@/core/client-links";
import { PRODUCT } from "@/core/constants/brand";

export interface HubData {
  profile: {
    mode: "inline" | "vault";
    bytes: number;
    updatedAt: string | null;
    by: string | null;
    filled: boolean;
    otherProfiles: number;
  } | null;
  skills: { count: number; rituals: { installed: number; total: number } } | null;
  clients: {
    connected: number;
    devices: number;
    oauth: number;
    lastActivity: string | null;
    list: { label: string; kind: "token" | "oauth"; lastSeenAt: string | null }[];
    seen: string[];
  } | null;
  notes: { count: number; backend: string } | null;
  /** UX audit U20: facts saved in Memory/. */
  facts?: { count: number } | null;
  /** UX audit U20: what changed in the last 7 days, and by whom (device names). */
  week?: Record<BrainArea, BrainChange> | null;
  adminKeyUsedAt: string | null;
  /** Conversational onboarding state (`kebab_setup`); step "done" when finished. */
  setup: { step: string; updatedAt: string | null } | null;
  /** When the owner added the Doggybrain skill (download or "I did it"). */
  kebabSkillAddedAt: string | null;
  errors: string[];
}

export type BrainArea = "profile" | "facts" | "skills" | "notes";
export interface BrainChange {
  count: number;
  by: string[];
}

function parseWeek(v: unknown): Record<BrainArea, BrainChange> | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const one = (k: BrainArea): BrainChange => {
    const c = (o[k] ?? {}) as { count?: unknown; by?: unknown };
    return {
      count: typeof c.count === "number" && c.count > 0 ? c.count : 0,
      by: Array.isArray(c.by) ? c.by.filter((b): b is string => typeof b === "string") : [],
    };
  };
  return {
    profile: one("profile"),
    facts: one("facts"),
    skills: one("skills"),
    notes: one("notes"),
  };
}

/** Tolerant parse of the /api/config/hub body (missing parts become null). */
export function parseHub(raw: unknown): HubData {
  const d = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const obj = <T>(v: unknown): T | null => (v && typeof v === "object" ? (v as T) : null);
  return {
    profile: obj<HubData["profile"]>(d.profile),
    skills: obj<HubData["skills"]>(d.skills),
    clients: obj<HubData["clients"]>(d.clients),
    notes: obj<HubData["notes"]>(d.notes),
    facts: obj<{ count: number }>(d.facts),
    week: parseWeek(d.week),
    adminKeyUsedAt: typeof d.adminKeyUsedAt === "string" ? d.adminKeyUsedAt : null,
    setup: (() => {
      const s = obj<{ step?: unknown; updatedAt?: unknown }>(d.setup);
      if (!s || typeof s.step !== "string") return null;
      return { step: s.step, updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : null };
    })(),
    kebabSkillAddedAt: typeof d.kebabSkillAddedAt === "string" ? d.kebabSkillAddedAt : null,
    errors: Array.isArray(d.errors)
      ? (d.errors.filter((e) => typeof e === "string") as string[])
      : [],
  };
}

export const LINKS = {
  /** The AI clients page with its "connect a client" chooser open (also the header button). */
  connectClient: "/config?tab=devices&connect=1",
  profile: "/config?tab=profile",
  skills: "/config?tab=skills",
  kebabSkill: "/config?tab=skills&panel=kebab-skill",
  devices: "/config?tab=devices",
  memory: "/config?tab=memory",
  chiefOfStaffKit: `${PRODUCT.repoUrl}/blob/main/docs/CHIEF-OF-STAFF.md`,
} as const;

export interface HubStep {
  id: "client" | "setup" | "kebab-skill" | "second-client";
  label: string;
  hint: string;
  /** Where the step is done; absent when it happens in the AI client. */
  href?: string;
  /** Text to copy instead of a link (the setup phrase). */
  copy?: string;
  /** The owner can tick the step by hand (nothing to detect it). */
  manual?: boolean;
  done: boolean;
}

/**
 * The "Getting started" steps, in order. A step whose data is unavailable
 * (that part of the hub failed to load) counts as not done.
 */
export function gettingStartedSteps(hub: HubData): HubStep[] {
  const connected = hub.clients?.connected ?? 0;
  return [
    {
      id: "client",
      label: "Connect an AI client",
      hint: "Add Doggybrain to Claude, or to ChatGPT, Cursor or another AI app.",
      href: LINKS.connectClient,
      done: connected >= 1,
    },
    {
      id: "setup",
      label: `Say “${SETUP_PHRASE}”`,
      hint: "Claude then interviews you, writes your profile, installs rituals and helps you plug in connectors.",
      copy: SETUP_PHRASE,
      done: hub.setup?.step === "done",
    },
    {
      id: "kebab-skill",
      label: "Add the Doggybrain skill",
      hint: "Claude then uses your profile, skills and Doggybrain rules on its own.",
      href: LINKS.kebabSkill,
      manual: true,
      done: hub.kebabSkillAddedAt !== null,
    },
    {
      id: "second-client",
      label: "Connect a second AI client",
      hint: "Your profile, skills and notes follow you from one app to the other.",
      href: LINKS.devices,
      done: connected >= 2,
    },
  ];
}

/** The chief-of-staff part of the checklist (UX audit, two-step start). */
export interface ChiefOfStaffStep {
  id: "cos-create" | "cos-kit";
  label: string;
  hint: string;
  href?: string;
  /** Opens the creation flow instead of following a link. */
  create?: boolean;
  done: boolean;
}

/**
 * Step 2 of getting started: create a chief of staff, then deploy its kit
 * (done once the assistant has made a call). `assistants` is what the
 * Overview knows: how many exist and whether one has called.
 */
export function chiefOfStaffSteps(assistants: {
  count: number;
  called: boolean;
}): ChiefOfStaffStep[] {
  return [
    {
      id: "cos-create",
      label: "Create a chief of staff",
      hint: "An assistant that reads your mail, calendar and notes and prepares what you approve.",
      create: true,
      done: assistants.count > 0,
    },
    {
      id: "cos-kit",
      label: "Deploy its kit",
      hint: "Run the chief-of-staff kit with its token. Done when it makes its first call.",
      href: LINKS.chiefOfStaffKit,
      done: assistants.called,
    },
  ];
}

export interface NextAction {
  label: string;
  /** Link to follow; absent when the action is a phrase to copy. */
  href?: string;
  copy?: string;
  why: string;
}

/** The single most useful thing to do next. */
export function nextAction(hub: HubData): NextAction {
  if (hub.adminKeyUsedAt) {
    return {
      label: "Give your AI client its own key",
      href: LINKS.devices,
      why: "An AI client uses your admin key.",
    };
  }
  const step = gettingStartedSteps(hub).find((s) => !s.done);
  if (step) {
    return {
      label: step.label,
      why: step.hint,
      ...(step.href ? { href: step.href } : {}),
      ...(step.copy ? { copy: step.copy } : {}),
    };
  }
  if ((hub.notes?.count ?? 0) === 0) {
    return {
      label: "Open your memory",
      href: LINKS.memory,
      why: "Say “remember that…” in any AI client to save your first note.",
    };
  }
  return {
    label: "Browse your memory",
    href: LINKS.memory,
    why: "See what your AI clients saved for you.",
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Redesign 2026-11: no AI client has ever reached this hub (no connected
 * client, no activity, the main key never used). The Overview then shows
 * "Connect your first AI client". Unknown (that part failed) is not "never".
 */
export function neverConnected(hub: HubData): boolean {
  const c = hub.clients;
  if (!c) return false;
  return (
    c.connected === 0 &&
    !c.lastActivity &&
    c.list.every((x) => !x.lastSeenAt) &&
    c.seen.length === 0 &&
    !hub.adminKeyUsedAt
  );
}

/**
 * The client to cheer once, right after the first connection: exactly one
 * client has ever been seen. Null otherwise.
 */
export function firstConnectedClient(hub: HubData): string | null {
  const c = hub.clients;
  if (!c) return null;
  const seen = c.list.filter((x) => x.lastSeenAt);
  const names = new Set([...c.seen, ...seen.map((x) => x.label)]);
  if (c.connected !== 1 || names.size > 1) return null;
  return c.seen[0] ?? seen[0]?.label ?? c.list[0]?.label ?? null;
}
