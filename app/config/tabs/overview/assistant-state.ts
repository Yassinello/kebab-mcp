/**
 * UX audit 2026-11 (U20) — what the Overview knows about the unattended
 * assistants, from GET /api/admin/assistants. Pure functions, unit-tested.
 */

export type AssistantState = "active" | "idle" | "suspended" | "expired";

export interface AssistantToday {
  reads: number;
  done: number;
  proposed: number;
  asked: number;
  refused: number;
  failed: number;
}

export interface AssistantSummary {
  id: string;
  name: string;
  state: AssistantState;
  lastCallAt: string | null;
  today: AssistantToday;
  waiting: { approvals: number; proposals: number };
  budget: { kind: string; used: number | null; limit: number | null }[];
}

const STATES: readonly AssistantState[] = ["active", "idle", "suspended", "expired"];

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

/** Tolerant parse of the /api/admin/assistants body. */
export function parseAssistants(raw: unknown): AssistantSummary[] {
  const list = (raw as { assistants?: unknown } | null)?.assistants;
  if (!Array.isArray(list)) return [];
  const out: AssistantSummary[] = [];
  for (const a of list as Record<string, unknown>[]) {
    if (!a || typeof a.id !== "string" || typeof a.name !== "string") continue;
    const t = (a.today ?? {}) as Record<string, unknown>;
    const w = (a.waiting ?? {}) as Record<string, unknown>;
    out.push({
      id: a.id,
      name: a.name,
      state: STATES.includes(a.state as AssistantState) ? (a.state as AssistantState) : "idle",
      lastCallAt: typeof a.lastCallAt === "string" ? a.lastCallAt : null,
      today: {
        reads: num(t.reads),
        done: num(t.done),
        proposed: num(t.proposed),
        asked: num(t.asked),
        refused: num(t.refused),
        failed: num(t.failed),
      },
      waiting: { approvals: num(w.approvals), proposals: num(w.proposals) },
      budget: Array.isArray(a.budget)
        ? (a.budget as Record<string, unknown>[])
            .filter((b) => b && typeof b.kind === "string")
            .map((b) => ({
              kind: b.kind as string,
              used: typeof b.used === "number" ? b.used : null,
              limit: typeof b.limit === "number" ? b.limit : null,
            }))
        : [],
    });
  }
  return out;
}

export const STATE_COPY: Record<AssistantState, { label: string; tone: "ok" | "off" | "warn" }> = {
  active: { label: "Active", tone: "ok" },
  idle: { label: "Idle", tone: "off" },
  suspended: { label: "Suspended", tone: "warn" },
  expired: { label: "Expired", tone: "warn" },
};

/** Today's actions in one line: only the outcomes that happened. */
export function todayLine(t: AssistantToday): string {
  const parts: string[] = [];
  const add = (n: number, one: string, many = one) => {
    if (n > 0) parts.push(`${n} ${n === 1 ? one : many}`);
  };
  add(t.reads, "read", "reads");
  add(t.done, "done");
  add(t.proposed, "proposed");
  add(t.asked, "waiting for your approval");
  add(t.refused, "refused");
  add(t.failed, "failed");
  return parts.length ? parts.join(" · ") : "Nothing yet today";
}

export function waitingTotal(a: AssistantSummary): number {
  return a.waiting.approvals + a.waiting.proposals;
}

/** Where "what it waits for" leads: the Inbox when it exists. */
export function waitingHref(a: AssistantSummary, inboxAvailable: boolean): string {
  if (inboxAvailable) return "/config?tab=inbox";
  return a.waiting.approvals > 0 ? "/config?tab=approvals" : "/config?tab=proposals";
}

export function waitingLine(a: AssistantSummary): string {
  const parts: string[] = [];
  const { approvals, proposals } = a.waiting;
  if (approvals > 0) parts.push(`${approvals} ${approvals === 1 ? "approval" : "approvals"}`);
  if (proposals > 0) parts.push(`${proposals} ${proposals === 1 ? "proposal" : "proposals"}`);
  return parts.length ? `Waits for you: ${parts.join(", ")}` : "Waits for nothing";
}
