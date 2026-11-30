/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.3) — PRF-09, what the admin
 * API shows of profiles: their clients, the permission grid, the diff of a
 * draft. Read-only; writes go through src/core/brain-profiles.ts.
 */
import { withTimeout } from "./timeout";
import { getApprovalMode } from "./approvals";
import {
  listBoundDevices,
  registryTools,
  type BoundDevice,
  type BrainProfile,
  type RegistryTool,
} from "./brain-profiles";
import { readSeenClients } from "./client-seen";
import { getMainKey } from "./devices";
import { getKnownConnectorIds, loadConnectorManifest, resolveRegistryAsync } from "./registry";
import { callerMetaForProfile, getScopeExemptConnectorIds } from "./token-scope";
import type { ToolGateContext } from "./tool-access";
import { toolGateContext } from "./tool-gate-context";
import { describeToolState, type ToolRule } from "./tool-rules";

/** A client as a profile page lists it. */
export interface ClientRef {
  id: string;
  label: string | null;
  clientName: string | null;
  kind: "token" | "oauth";
  lastSeenAt: string | null;
  suspended: boolean;
  mainKey: boolean;
}

async function clientRefOf(d: BoundDevice, mainId: string | null): Promise<ClientRef> {
  const seen = await readSeenClients(d.deviceId).catch(() => []);
  const last = seen[0];
  return {
    id: d.id,
    label: d.label,
    clientName: d.clientName ?? last?.name ?? null,
    kind: d.oauth ? "oauth" : "token",
    lastSeenAt: last ? new Date(last.lastSeen).toISOString() : null,
    suspended: d.suspended,
    mainKey: mainId === d.id,
  };
}

/** The clients of every profile, by profile id. */
export async function clientsByProfile(): Promise<Map<string, ClientRef[]>> {
  const mainId = (await getMainKey().catch(() => null))?.tokenId ?? null;
  const out = new Map<string, ClientRef[]>();
  for (const d of await listBoundDevices()) {
    const list = out.get(d.profileId) ?? [];
    list.push(await clientRefOf(d, mainId));
    out.set(d.profileId, list);
  }
  return out;
}

export async function clientsOf(profileId: string): Promise<ClientRef[]> {
  return (await clientsByProfile()).get(profileId) ?? [];
}

/** What the Profiles page lists of a profile. */
export interface ProfileSummary {
  id: string;
  name: string;
  role: string | null;
  mode: BrainProfile["mode"];
  /** The grid differs from the mode's: a rule or a tool list. */
  custom: boolean;
  origin: BrainProfile["origin"];
  connectors: string[] | null;
  clients: ClientRef[];
}

export function summaryOf(p: BrainProfile, clients: ClientRef[]): ProfileSummary {
  return {
    id: p.id,
    name: p.name,
    role: p.role ?? null,
    mode: p.mode,
    custom: Object.keys(p.rules).length > 0 || p.tools !== null,
    origin: p.origin,
    connectors: p.connectors,
    clients,
  };
}

export function approvalModeOrConfirm(): "link" | "confirm" {
  try {
    return getApprovalMode();
  } catch {
    // silent-swallow-ok: an undetermined mode gets the restrictive answer.
    return "confirm";
  }
}

// ── permission grid ───────────────────────────────────────────────────

/** Tools that change the owner's brain: the grid's first group, "Your brain" (§6.2). */
const BRAIN_TOOLS = [
  "my_context_update",
  "memory_remember",
  "memory_forget",
  "skill_propose",
  "skill_template_install",
  "vault_write",
  "vault_append",
  "vault_move",
  "save_article",
];

/** Connectors whose accounts a profile can limit (§3). */
const ACCOUNT_CONNECTORS = new Set(["google", "slack", "notion", "unipile"]);

/** How long the grid waits for a connector's account list before showing none. */
const ACCOUNT_LIST_TIMEOUT_MS = 3000;

/**
 * The accounts the owner can allow for a connector (spec §6.2 "Accounts"):
 * the named accounts (Google, Slack, Notion — by slug, the value the limit
 * checks) or the Unipile accounts (by id). Empty when they cannot be listed
 * in time: the grid then shows no account choice for that connector.
 */
async function knownAccountsOf(connectorId: string): Promise<{ id: string; label: string }[]> {
  try {
    const list = async (): Promise<{ id: string; label: string }[]> => {
      if (connectorId === "unipile") {
        const { getMessagingProvider } = await import("@/connectors/unipile/provider");
        const accounts = await getMessagingProvider().listAccounts();
        return accounts.map((a) => ({
          id: a.id,
          label: [a.type, a.name].filter(Boolean).join(" · ") || a.id,
        }));
      }
      const { listAccounts } = await import("./connector-accounts");
      return (await listAccounts(connectorId)).map((a) => ({ id: a.slug, label: a.name }));
    };
    return await withTimeout(list(), ACCOUNT_LIST_TIMEOUT_MS, "Account listing");
  } catch {
    // silent-swallow-ok: the account choice is optional; the limit still applies.
    return [];
  }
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
  /** Why a rule cannot be chosen for this row (the gate's ToolStateView). */
  unavailable: Partial<Record<ToolRule, string>>;
}

export interface PermissionConnector {
  id: string;
  label: string;
  enabled: boolean;
  configured: boolean;
  accountsSupported: boolean;
  accounts: { id: string; label: string }[];
  read: ToolRow[];
  write: ToolRow[];
  /**
   * The group rule stored for "<id>:read" / "<id>:write" (`groupRules`), or
   * null. It applies to every tool of the group without a rule of its own,
   * tools the connector gains later included. Always null for "Your brain"
   * (its tools follow the group of their own connector).
   */
  readRule: ToolRule | null;
  writeRule: ToolRule | null;
}

/** The gate context of a client of this profile (rules included). */
export function profileGateContext(p: BrainProfile): ToolGateContext {
  return {
    ...toolGateContext(callerMetaForProfile(p), { transport: true }),
    rules: p.rules,
    ...(p.groupRules ? { groupRules: p.groupRules } : {}),
  };
}

function firstSentence(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  return (m?.[1] ?? t).slice(0, 200);
}

function rowOf({ tool, connectorId }: RegistryTool, ctx: ToolGateContext): ToolRow {
  const view = describeToolState(tool, ctx, connectorId);
  return {
    name: tool.name,
    title: tool.title ?? tool.name,
    description: firstSentence(tool.description),
    state: view.state,
    rule: view.rule,
    locked: view.locked,
    lockReason: view.lockReason,
    ownApproval: view.ownApproval,
    // Filled by the gate's describeToolState once merged (prf-gate).
    unavailable: view.unavailable,
  };
}

/** The rule stored for one group of a connector, or null. */
function groupRuleOf(
  p: BrainProfile,
  connectorId: string,
  group: "read" | "write"
): ToolRule | null {
  return p.groupRules?.[`${connectorId}:${group}`] ?? null;
}

/** Whether the profile reaches a connector (§6.2 connector switch). */
function connectorEnabled(p: BrainProfile, id: string): boolean {
  return (
    p.connectors === null || p.connectors.includes(id) || getScopeExemptConnectorIds().includes(id)
  );
}

/** PRF-09 — the permission grid of a profile: "Your brain", then every connector. */
export async function permissionGrid(p: BrainProfile): Promise<PermissionConnector[]> {
  const ctx = profileGateContext(p);
  const tools = await registryTools();
  const configured = new Set(
    (await resolveRegistryAsync().catch(() => []))
      .filter((s) => s.enabled)
      .map((s) => s.manifest.id)
  );
  const byName = new Map(tools.map((t) => [t.tool.name, t]));
  const brain: PermissionConnector = {
    id: "brain",
    label: "Your brain",
    enabled: true,
    configured: true,
    accountsSupported: false,
    accounts: [],
    read: [],
    write: BRAIN_TOOLS.flatMap((n) => {
      const t = byName.get(n);
      return t ? [rowOf(t, ctx)] : [];
    }),
    readRule: null,
    writeRule: null,
  };
  const inBrain = new Set(brain.write.map((r) => r.name));
  const groups: PermissionConnector[] = [brain];
  for (const id of getKnownConnectorIds()) {
    const manifest = await loadConnectorManifest(id).catch(() => null);
    if (!manifest) continue;
    const own = tools.filter((t) => t.connectorId === id && !inBrain.has(t.tool.name));
    if (own.length === 0) continue;
    groups.push({
      id,
      label: manifest.label,
      enabled: connectorEnabled(p, id),
      configured: configured.has(id),
      accountsSupported: ACCOUNT_CONNECTORS.has(id),
      accounts: ACCOUNT_CONNECTORS.has(id) && configured.has(id) ? await knownAccountsOf(id) : [],
      read: own.filter((t) => !t.tool.destructive).map((t) => rowOf(t, ctx)),
      write: own.filter((t) => t.tool.destructive).map((t) => rowOf(t, ctx)),
      readRule: groupRuleOf(p, id, "read"),
      writeRule: groupRuleOf(p, id, "write"),
    });
  }
  return groups;
}

// ── diff ──────────────────────────────────────────────────────────────

export interface ToolChange {
  tool: string;
  from: ToolRule;
  to: ToolRule;
}

/** What a client of the profile can do with each tool (a removed connector blocks its tools). */
function statesOf(p: BrainProfile, tools: RegistryTool[]): Map<string, ToolRule> {
  const ctx = profileGateContext(p);
  const out = new Map<string, ToolRule>();
  for (const t of tools) {
    const state = connectorEnabled(p, t.connectorId)
      ? describeToolState(t.tool, ctx, t.connectorId).state
      : "blocked";
    out.set(t.tool.name, state);
  }
  return out;
}

/** PRF-09 — the tools whose state changes between two versions of a profile (§6.2 "Save"). */
export async function profileDiff(
  before: BrainProfile,
  after: BrainProfile
): Promise<ToolChange[]> {
  const tools = await registryTools();
  const a = statesOf(before, tools);
  const b = statesOf(after, tools);
  const changes: ToolChange[] = [];
  for (const [tool, from] of a) {
    const to = b.get(tool) ?? from;
    if (to !== from) changes.push({ tool, from, to });
  }
  return changes.sort((x, y) => x.tool.localeCompare(y.tool));
}
