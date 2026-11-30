/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6) — the shapes of the admin
 * profile API and the words the dashboard uses for modes and tool states.
 *
 * Pure module (no React, no Node import): shared by the Profiles list, the
 * profile editor and their tests.
 */
import type { AccessLevel } from "@/core/access-levels";
import type { ToolRule } from "@/core/tool-rules";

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
  /** Connector id, or "brain" for the brain's own tools. */
  id: string;
  label: string;
  enabled: boolean;
  configured: boolean;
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

/** Spec §1.3, in display order. */
export const MODES: readonly { id: ProfileMode; label: string; subtitle: string }[] = [
  {
    id: "full",
    label: "Acts directly",
    subtitle:
      'Uses every tool without asking. Emails and messages still follow "Review before sending".',
  },
  {
    id: "assist",
    label: "Asks first",
    subtitle:
      "For a client nobody watches (a bot, a scheduled agent). Reads freely; asks you before changing or sending anything.",
  },
  {
    id: "memory",
    label: "Notes only",
    subtitle: "Reads, and saves notes, facts and About you. Cannot act in your apps.",
  },
  { id: "read", label: "Read only", subtitle: "Reads." },
];

export function modeLabel(mode: ProfileMode): string {
  return MODES.find((m) => m.id === mode)?.label ?? mode;
}

/** "Acts directly", or "Custom · based on Acts directly". */
export function modeSummary(mode: ProfileMode, custom: boolean): string {
  return custom ? `Custom · based on ${modeLabel(mode)}` : modeLabel(mode);
}

/** The three tool states, as Claude's permission menus word them. */
export const STATES: readonly { id: ToolRule; label: string; hint: string }[] = [
  { id: "allow", label: "Always allow", hint: "Runs without asking you" },
  { id: "approval", label: "Needs approval", hint: "You approve each call in Kebab's Inbox" },
  { id: "blocked", label: "Blocked", hint: "Hidden from this profile" },
];

export function stateLabel(s: ToolRule): string {
  return STATES.find((x) => x.id === s)?.label ?? s;
}

/** The name a client shows: what the owner called it, else what it calls itself. */
export function clientDisplayName(c: ClientRef): string {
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
