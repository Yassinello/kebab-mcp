/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6) — the shapes of the admin
 * profile API and the words the dashboard uses for modes and tool states.
 *
 * Pure module (no React, no Node import): shared by the Profiles list, the
 * profile editor and their tests.
 */
import {
  ACCESS_LEVEL_LABELS,
  ACCESS_LEVEL_SUBTITLES,
  type AccessLevel,
} from "@/core/access-levels";
import type { ToolRule } from "@/core/tool-rules";
import { deriveToolTitle } from "@/core/tool-annotations";
import { hasDeviceName } from "@/core/device-name";

export type ProfileMode = AccessLevel;
export type { ToolRule };

export interface ClientRef {
  id: string;
  label: string | null;
  clientName: string | null;
  kind: "token" | "oauth";
  lastSeenAt: string | null;
  suspended: boolean;
  mainKey: boolean;
}

export interface ProfileSummary {
  id: string;
  name: string;
  role: string | null;
  mode: ProfileMode;
  custom: boolean;
  origin: "builtin" | "owner" | "migration";
  connectors: string[] | null;
  clients: ClientRef[];
  /** Not in the list contract yet; read when the server sends it. */
  contextDocs?: string[] | undefined;
  /** One line on what the profile may do ("6 always allowed · 2 ask you"), when the server sends it. */
  summary?: string | undefined;
}

export interface ProfilesList {
  profiles: ProfileSummary[];
  approvalMode: "link" | "confirm";
  defaultProfileId: string;
}

export interface Budgets {
  outbound?: number | undefined;
  proposals?: number | undefined;
  external?: number | undefined;
  egress?: number | undefined;
  vaultWrites?: number | undefined;
}

export interface BrainProfile {
  id: string;
  name: string;
  role?: string | undefined;
  mode: ProfileMode;
  rules: Record<string, ToolRule>;
  /** Rules for a whole group (`<connector>:read` | `<connector>:write`), also for tools added later. */
  groupRules?: Record<string, ToolRule> | null;
  tools: string[] | null;
  connectors: string[] | null;
  accounts: Record<string, string[]>;
  skillTags: string[] | null;
  /** Context doc names, in order; "default" is About you. */
  contextDocs: string[];
  vaultRead: string[] | null;
  vaultWrite: string[] | null;
  budgets: Budgets | null;
  approvalTtlSeconds: number | null;
  origin: "builtin" | "owner" | "migration";
  createdAt: string;
  updatedAt: string;
}

export interface ProfileDetail {
  profile: BrainProfile;
  clients: ClientRef[];
  contextDocs: { name: string; exists: boolean }[];
}

export interface ToolRow {
  name: string;
  title: string;
  description: string;
  state: ToolRule;
  rule: ToolRule | null;
  locked: boolean;
  lockReason: string | null;
  ownApproval: boolean;
  /** States the owner cannot pick for this tool, each with its reason. */
  unavailable?: Partial<Record<ToolRule, string>> | undefined;
}

export interface PermissionConnector {
  /** Connector id. */
  id: string;
  label: string;
  enabled: boolean;
  configured: boolean;
  /** Where the grid shows it, as the sidebar groups the dashboard (absent = "connector"). */
  category?: "brain" | "connector" | "doggybrain" | undefined;
  /** A Your brain sub-section when it is not its own ("Memory" for Notes and Facts). */
  section?: string | undefined;
  /** Every client of the profile reaches it: no on/off switch. */
  alwaysOn?: boolean | undefined;
  accountsSupported: boolean;
  accounts: { id: string; label: string }[];
  read: ToolRow[];
  write: ToolRow[];
}

export interface PermissionsGrid {
  approvalMode: "link" | "confirm";
  groups: PermissionConnector[];
}

export interface ClientChange {
  tool: string;
  from: ToolRule;
  to: ToolRule;
}

export interface DiffResult {
  clients: { client: ClientRef; changes: ClientChange[] }[];
}

/** Fields a PATCH may carry (partial; `rules` replaces the whole map). */
export type ProfilePatch = Partial<
  Pick<
    BrainProfile,
    | "name"
    | "role"
    | "mode"
    | "rules"
    | "connectors"
    | "accounts"
    | "skillTags"
    | "contextDocs"
    | "vaultRead"
    | "vaultWrite"
    | "budgets"
    | "approvalTtlSeconds"
  >
>;

/** The doc name of About you in `contextDocs`. */
export const ABOUT_YOU_DOC = "default";

/**
 * The documents a profile actually serves, in order. An empty `contextDocs`
 * serves About you (my_context falls back to it), so About you is included
 * by default: [] reads as [About you].
 */
export function effectiveContextDocs(docs: readonly string[]): string[] {
  return docs.length === 0 ? [ABOUT_YOU_DOC] : [...docs];
}

/** The stored form of a list of documents: About you alone is stored as [] (the default). */
export function storedContextDocs(docs: readonly string[]): string[] {
  return docs.length === 1 && docs[0] === ABOUT_YOU_DOC ? [] : [...docs];
}

/** Spec §1.3, in display order (words from src/core/access-levels.ts). */
export const MODES: readonly { id: ProfileMode; label: string; subtitle: string }[] = (
  ["full", "assist", "memory", "read"] as const
).map((id) => ({ id, label: ACCESS_LEVEL_LABELS[id], subtitle: ACCESS_LEVEL_SUBTITLES[id] }));

export function modeLabel(mode: ProfileMode): string {
  return MODES.find((m) => m.id === mode)?.label ?? mode;
}

/** "Acts directly", or "Custom · based on Acts directly". */
export function modeSummary(mode: ProfileMode, custom: boolean): string {
  return custom ? `Custom · based on ${modeLabel(mode)}` : modeLabel(mode);
}

/**
 * The mode as a profile card shows it — or null when it would only repeat
 * the name (a migrated "Read only" profile on Read only).
 */
export function profileModeTag(p: {
  name: string;
  mode: ProfileMode;
  custom: boolean;
}): string | null {
  if (!p.custom && p.name.trim().toLowerCase() === modeLabel(p.mode).toLowerCase()) return null;
  return modeSummary(p.mode, p.custom);
}

/** One line on what a profile may do: the server's summary, else a local fallback. */
export function profileSummaryLine(p: {
  mode: ProfileMode;
  custom: boolean;
  summary?: string | undefined;
}): string {
  if (p.summary?.trim()) return p.summary.trim();
  return p.custom ? `Some tools differ from ${modeLabel(p.mode)}.` : ACCESS_LEVEL_SUBTITLES[p.mode];
}

/** The three tool states, as Claude's permission menus word them. */
export const STATES: readonly { id: ToolRule; label: string; hint: string }[] = [
  { id: "allow", label: "Always allow", hint: "Runs without asking" },
  {
    id: "approval",
    label: "Needs approval",
    hint: "Each call waits until you approve it in Inbox. The AI is told to ask you.",
  },
  { id: "blocked", label: "Blocked", hint: "Hidden from clients using this profile" },
];

/** "6 always allowed · 2 ask you · 1 blocked" — zero counts left out ("" when all are zero). */
export function stateCountsLabel(c: Partial<Record<ToolRule, number>>): string {
  const allow = c.allow ?? 0;
  const approval = c.approval ?? 0;
  const blocked = c.blocked ?? 0;
  const parts: string[] = [];
  if (allow > 0) parts.push(`${allow} always allowed`);
  if (approval > 0) parts.push(`${approval} ${approval === 1 ? "asks" : "ask"} you`);
  if (blocked > 0) parts.push(`${blocked} blocked`);
  return parts.join(" · ");
}

type RuleFields = Pick<BrainProfile, "rules" | "tools"> & {
  groupRules?: Record<string, ToolRule> | null | undefined;
};

/** How far a profile's grid is from its mode: one per tool rule, per group rule, and one for a tool list. */
export function customChangeCount(p: RuleFields): number {
  return (
    Object.keys(p.rules ?? {}).length + Object.keys(p.groupRules ?? {}).length + (p.tools ? 1 : 0)
  );
}

/**
 * One line on a profile, from its stored fields only (no tool catalog):
 * the mode's own sentence, or what the owner changed —
 * "3 changes from Acts directly: 2 ask you · 1 blocked".
 */
export function localProfileSummary(p: RuleFields & { mode: ProfileMode }): string {
  const n = customChangeCount(p);
  if (n === 0) return ACCESS_LEVEL_SUBTITLES[p.mode];
  const counts: Partial<Record<ToolRule, number>> = {};
  for (const r of [...Object.values(p.rules ?? {}), ...Object.values(p.groupRules ?? {})]) {
    counts[r] = (counts[r] ?? 0) + 1;
  }
  const parts = [stateCountsLabel(counts), p.tools ? "limited to a tool list" : ""].filter(Boolean);
  return `${n} change${n === 1 ? "" : "s"} from ${modeLabel(p.mode)}: ${parts.join(" · ")}`;
}

export function stateLabel(s: ToolRule): string {
  return STATES.find((x) => x.id === s)?.label ?? s;
}

/** A tool's human title: the server's, else one derived from its id ("vault_write" → "Vault write"). */
export function toolDisplayTitle(row: { name: string; title?: string | null | undefined }): string {
  const t = row.title?.trim();
  return t && t !== row.name ? t : deriveToolTitle(row.name);
}

/** The name a client shows: what the owner called it, else what it calls itself. */
export function clientDisplayName(c: ClientRef): string {
  // The main key without a name of its own ("unnamed"): "Main key".
  if (c.mainKey && !hasDeviceName(c.label)) return "Main key";
  return c.label || c.clientName || (c.kind === "oauth" ? "Connected app" : "Unnamed key");
}

/** Approval lifetime choices (seconds). */
export const APPROVAL_TTLS: readonly { seconds: number; label: string }[] = [
  { seconds: 15 * 60, label: "15 minutes" },
  { seconds: 3600, label: "1 hour" },
  { seconds: 4 * 3600, label: "4 hours" },
  { seconds: 24 * 3600, label: "24 hours" },
];

/** Thrown for a non-2xx answer: carries the server's `error` and body. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
    readonly body: Record<string, unknown>
  ) {
    super(message);
  }
}

export async function api<T>(
  url: string,
  init: { method?: string; body?: unknown } = {}
): Promise<T> {
  const res = await fetch(url, {
    method: init.method ?? "GET",
    credentials: "include",
    ...(init.body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }
      : {}),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof data.error === "string" ? data.error : null;
    const message =
      typeof data.message === "string" ? data.message : (code ?? `Request failed (${res.status})`);
    throw new ApiError(message, res.status, code, data);
  }
  return data as T;
}

export const profileUrl = (id: string, sub = ""): string =>
  `/api/admin/profiles/${encodeURIComponent(id)}${sub}`;

export const profileHref = (id: string): string =>
  `/config?tab=profiles&id=${encodeURIComponent(id)}`;
