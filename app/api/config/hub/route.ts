import { NextResponse } from "next/server";
import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { toMsg } from "@/core/error-utils";
import { getContextKVStore, getCurrentTenantId } from "@/core/request-context";
import { DEFAULT_PROFILE, listProfiles } from "@/core/profiles";
import { listDevices, type DeviceRow } from "@/core/devices";
import { readWeekUsage, recentWeeks, usageCountersEnabled } from "@/core/usage";
import { listSkills } from "@/connectors/skills/store";
import { templateCatalog } from "@/connectors/skills/lib/templates";
import { getVaultBackend } from "@/connectors/vault/lib/select";
import { readSetupState, setupStateKey } from "@/connectors/context/tools/setup";
import { loadMemoryNotes } from "@/connectors/memory/lib/store";
import { parseMemoryNote } from "@/connectors/memory/lib/format";
import { listProposalEntries, type ProposalType } from "@/core/brain-proposals";
import { listAuditEvents } from "@/core/audit";
import { VAULT_ZONED_WRITE_TOOLS } from "@/core/tool-access";
import { overviewDeviceName } from "@/core/device-label";

/**
 * 2026-11 audit (C1.1) — GET /api/config/hub: the state behind the
 * Overview's "Your Doggybrain" card and "Getting started" checklist.
 *
 * Every part is computed independently: one failing source (vault
 * unreachable, devices unreadable…) leaves its field `null` and adds a
 * line to `errors`, the rest still renders.
 */

/** Contract 2: written by the MCP transport when a client authenticates with the admin key. */
const ADMIN_TOKEN_MCP_LAST_KEY = "security:admin-token-mcp-last";

/**
 * When the owner added the Doggybrain skill (contract 3). Written by the
 * dashboard when they download it, or when they tick "I did it" (it may
 * have been added from another device or unzipped by hand). The download
 * route itself stays free of side effects.
 */
const KEBAB_SKILL_ADDED_KEY = "hub:kebab-skill-added";

/** Weeks of usage counters scanned to find the AI clients in use. */
const CLIENT_WEEKS = 4;
const NOTES_TIMEOUT_MS = 4000;

interface HubClient {
  label: string;
  kind: "token" | "oauth";
  lastSeenAt: string | null;
}

interface HubSummary {
  profile: {
    mode: "inline" | "vault";
    bytes: number;
    updatedAt: string | null;
    by: string | null;
    /** Inline content present, or the profile lives in the vault. */
    filled: boolean;
    otherProfiles: number;
  } | null;
  skills: { count: number; rituals: { installed: number; total: number } } | null;
  clients: {
    /** Distinct AI clients seen in use (devices with activity, OAuth clients, usage counters). */
    connected: number;
    devices: number;
    oauth: number;
    lastActivity: string | null;
    list: HubClient[];
    /** Client names seen by the usage counters over the last weeks. */
    seen: string[];
  } | null;
  notes: { count: number; backend: string } | null;
  /** UX audit U20: facts saved in Memory/ (one note per subject). */
  facts: { count: number } | null;
  /**
   * UX audit U20: what changed in the brain over the last 7 days and who
   * changed it (device names, never token ids).
   */
  week: Record<BrainArea, BrainChange> | null;
  /** ISO time an AI client last used the admin key (contract 2), else null. */
  adminKeyUsedAt: string | null;
  /** Conversational onboarding ("Set up my Doggybrain"), default profile. */
  setup: { step: string; updatedAt: string | null } | null;
  /** ISO time the owner added the Doggybrain skill, else null. */
  kebabSkillAddedAt: string | null;
  errors: string[];
}

type BrainArea = "profile" | "facts" | "skills" | "notes";
interface BrainChange {
  count: number;
  by: string[];
}

const WEEK_MS = 7 * 24 * 3600 * 1000;

async function settle<T>(label: string, errors: string[], fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    errors.push(`${label}: ${toMsg(err)}`);
    return null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    );
  });
}

function latest(dates: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const d of dates) {
    if (!d || Number.isNaN(Date.parse(d))) continue;
    if (!best || Date.parse(d) > Date.parse(best)) best = d;
  }
  return best;
}

async function profilePart(): Promise<HubSummary["profile"]> {
  const all = await listProfiles();
  const def = all.find((p) => p.name === "default");
  if (!def) return null;
  return {
    mode: def.mode,
    bytes: def.bytes,
    updatedAt: def.updatedAt,
    by: def.by ?? null,
    filled: def.mode === "vault" || def.bytes > 0,
    otherProfiles: all.length - 1,
  };
}

async function skillsPart(): Promise<HubSummary["skills"]> {
  const [skills, catalog] = await Promise.all([listSkills(), templateCatalog()]);
  return {
    count: skills.length,
    rituals: { installed: catalog.filter((t) => t.installed).length, total: catalog.length },
  };
}

async function clientsPart(): Promise<HubSummary["clients"]> {
  // Devices are managed at root scope only (see /api/admin/devices).
  const rows: DeviceRow[] = getCurrentTenantId() === null ? await listDevices() : [];
  const active = rows.filter((r) => !r.label.includes("(revoked"));
  const seen = new Set<string>();
  if (usageCountersEnabled()) {
    const weeks = await Promise.all(recentWeeks(CLIENT_WEEKS).map((w) => readWeekUsage(w, 50)));
    for (const w of weeks) for (const c of w.clients) if (c.count > 0) seen.add(c.name);
  }
  const inUse = active.filter((r) => r.kind === "oauth" || r.lastSeenAt !== null).length;
  return {
    connected: Math.max(inUse, seen.size),
    devices: active.filter((r) => r.kind !== "oauth").length,
    oauth: active.filter((r) => r.kind === "oauth").length,
    lastActivity: latest(active.map((r) => r.lastSeenAt)),
    list: active.map((r) => ({
      label: r.label,
      kind: r.kind === "oauth" ? "oauth" : "token",
      lastSeenAt: r.lastSeenAt,
    })),
    seen: [...seen].sort(),
  };
}

async function notesPart(): Promise<HubSummary["notes"]> {
  const backend = getVaultBackend();
  const stats = await withTimeout(backend.stats(), NOTES_TIMEOUT_MS, "Notes count");
  return { count: stats.totalNotes, backend: backend.kind };
}

async function factsPart(): Promise<HubSummary["facts"]> {
  const { notes } = await withTimeout(
    loadMemoryNotes(getVaultBackend()),
    NOTES_TIMEOUT_MS,
    "Facts"
  );
  return { count: notes.reduce((n, note) => n + parseMemoryNote(note.content).facts.length, 0) };
}

const AREA_OF: Record<ProposalType, BrainArea> = {
  profile: "profile",
  fact: "facts",
  skill: "skills",
};

/**
 * Accepted proposals (profile, facts, skills) and the assistants' note
 * writes of the last 7 days, plus the profile's own "updated by" and this
 * week's notes counter.
 */
async function weekPart(profile: HubSummary["profile"]): Promise<HubSummary["week"]> {
  const now = Date.now();
  const week: Record<BrainArea, { count: number; by: Set<string> }> = {
    profile: { count: 0, by: new Set() },
    facts: { count: 0, by: new Set() },
    skills: { count: 0, by: new Set() },
    notes: { count: 0, by: new Set() },
  };
  const root = getCurrentTenantId() === null;
  const [entries, events, devices, usage] = await Promise.all([
    listProposalEntries().catch(() => []),
    root ? listAuditEvents({ limit: 1000 }).catch(() => []) : Promise.resolve([]),
    root ? listDevices().catch(() => []) : Promise.resolve([] as DeviceRow[]),
    usageCountersEnabled()
      ? readWeekUsage(recentWeeks(1)[0]!, 1).catch(() => null)
      : Promise.resolve(null),
  ]);
  for (const { proposal, decision } of entries) {
    if (!decision || decision.status === "rejected") continue;
    if (now - Date.parse(decision.decidedAt) > WEEK_MS) continue;
    const area = week[AREA_OF[proposal.type]];
    area.count++;
    area.by.add(overviewDeviceName(proposal.author.label, proposal.author.deviceId));
  }
  const names = new Map(
    devices.map((d) => [
      d.deviceId ?? d.tokenId,
      overviewDeviceName(d.label, d.deviceId ?? d.tokenId),
    ])
  );
  for (const e of events) {
    if (now - Date.parse(e.at) > WEEK_MS) continue;
    if (e.kind !== "tool_call" || e.outcome !== "executed") continue;
    if (e.tool === undefined || !VAULT_ZONED_WRITE_TOOLS.has(e.tool)) continue;
    week.notes.count++;
    week.notes.by.add(names.get(e.deviceId) ?? overviewDeviceName(null, e.deviceId));
  }
  // The weekly counter also sees notes written by every other client.
  if (usage && usage.notes > week.notes.count) {
    week.notes.count = usage.notes;
    week.notes.by.add("other clients");
  }
  if (profile?.updatedAt && now - Date.parse(profile.updatedAt) <= WEEK_MS) {
    week.profile.count = Math.max(week.profile.count, 1);
    if (profile.by) {
      // "Chief of staff (proposal)": the profile meta notes how it changed.
      week.profile.by.add(overviewDeviceName(profile.by.replace(/\s*\(proposal\)$/, ""), ""));
    }
  }
  const out = {} as Record<BrainArea, BrainChange>;
  for (const k of Object.keys(week) as BrainArea[]) {
    out[k] = { count: week[k].count, by: [...week[k].by].sort() };
  }
  return out;
}

async function adminKeyPart(): Promise<string | null> {
  const raw = await getContextKVStore().get(ADMIN_TOKEN_MCP_LAST_KEY);
  const v = (raw ?? "").trim();
  return v && !Number.isNaN(Date.parse(v)) ? v : null;
}

async function setupPart(): Promise<HubSummary["setup"]> {
  // Admin requests carry no caller profile: this reads the default profile's state.
  const s = await readSetupState();
  if (s.step === "done") return { step: s.step, updatedAt: s.updatedAt || null };
  // A setup finished from a client bound to another profile ("hat") is stored
  // under that profile's key: it counts as done for the checklist too.
  const kv = getContextKVStore();
  for (const p of await listProfiles()) {
    if (p.name === DEFAULT_PROFILE) continue;
    const raw = await kv.get(setupStateKey(p.name));
    try {
      const other = raw ? (JSON.parse(raw) as { step?: string; updatedAt?: string }) : null;
      if (other?.step === "done") return { step: "done", updatedAt: other.updatedAt || null };
    } catch {
      // unreadable state: ignore it
    }
  }
  return { step: s.step, updatedAt: s.updatedAt || null };
}

async function kebabSkillPart(): Promise<string | null> {
  const v = ((await getContextKVStore().get(KEBAB_SKILL_ADDED_KEY)) ?? "").trim();
  return v && !Number.isNaN(Date.parse(v)) ? v : null;
}

async function getHandler(): Promise<Response> {
  const errors: string[] = [];
  const [profile, skills, clients, notes, adminKeyUsedAt, setup, kebabSkillAddedAt] =
    await Promise.all([
      settle("profile", errors, profilePart),
      settle("skills", errors, skillsPart),
      settle("clients", errors, clientsPart),
      settle("notes", errors, notesPart),
      settle("admin key", errors, adminKeyPart),
      settle("setup", errors, setupPart),
      settle("Doggybrain skill", errors, kebabSkillPart),
    ]);
  const [facts, week] = await Promise.all([
    settle("facts", errors, factsPart),
    settle("week", errors, () => weekPart(profile)),
  ]);
  const body: HubSummary = {
    profile,
    skills,
    clients,
    notes,
    facts,
    week,
    adminKeyUsedAt,
    setup,
    kebabSkillAddedAt,
    errors,
  };
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/config/hub {"mark": "kebab-skill"} — records that the owner
 * added the Doggybrain skill (checklist item). Idempotent: the first
 * time is kept.
 */
async function postHandler(ctx: PipelineContext): Promise<Response> {
  let mark: unknown = null;
  try {
    mark = ((await ctx.request.json()) as { mark?: unknown } | null)?.mark;
  } catch {
    // fall through to the 400 below
  }
  if (mark !== "kebab-skill") {
    return NextResponse.json({ ok: false, error: "unknown_mark" }, { status: 400 });
  }
  const existing = await kebabSkillPart();
  const at = existing ?? new Date().toISOString();
  if (!existing) await getContextKVStore().set(KEBAB_SKILL_ADDED_KEY, at);
  return NextResponse.json({ ok: true, kebabSkillAddedAt: at });
}

// UX 2026-12: the credentials step resolves the vault to the storage in use
// (GitHub saved in Connectors, the Memory → Storage pick) for the counts.
const steps = [rehydrateStep, authStep("admin"), hydrateCredentialsStep];
export const GET = composeRequestPipeline(steps, getHandler);
export const POST = composeRequestPipeline(steps, postHandler);
