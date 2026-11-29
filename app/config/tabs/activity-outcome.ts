/**
 * Activity tab (UX audit 2026-11, U3–U5) — how an audit event of an
 * assistant reads to the owner. Pure, client-safe.
 *
 *   - U5: the outcome says what really happened. A call that only created
 *     a brain proposal is "Proposed" (nothing was written), one that
 *     prepared an outgoing action is "Waiting for you" while the preview
 *     waits (then Approved / Sent / Rejected / Expired), a refusal is
 *     "Refused". Events stored before the `proposed` outcome existed
 *     (they say `executed`) are recognised by the proposal event the same
 *     device recorded during the call.
 *   - U4: a proposal or preview id links to its Inbox item.
 *   - The bookkeeping events a tool call already explains (the proposal
 *     `created` / the preview `created` of that call) are folded into it.
 */

export interface ActivityEvent {
  id: string;
  deviceId: string;
  at: string;
  kind: "tool_call" | "approval" | "proposal" | "egress";
  tool?: string;
  effect?: string;
  outcome: string;
  target?: string;
  reason?: string;
}

export type OutcomeTone = "ok" | "wait" | "warn" | "off";

export interface ActivityRow {
  event: ActivityEvent;
  label: string;
  tone: OutcomeTone;
  /** The Inbox item this event is about. */
  link: { href: string; id: string } | null;
  /** The target without the linked id (e.g. "profile:default"). */
  rest: string | null;
}

/** Tools that, for an unattended assistant, only create a proposal. */
const PROPOSING_TOOLS = new Set(["my_context_update", "skill_propose", "memory_remember"]);

/** A legacy call and its proposal event are recorded within this window. */
const SAME_CALL_MS = 10_000;

const PROPOSAL_RE = /\b(prp_[0-9a-f]{16})\b/;
const PREVIEW_RE = /\bpreview:([a-f0-9]{32})\b/;

export function proposalIdIn(target: string | undefined): string | null {
  return (target && PROPOSAL_RE.exec(target)?.[1]) || null;
}

export function previewIdIn(target: string | undefined): string | null {
  return (target && PREVIEW_RE.exec(target)?.[1]) || null;
}

/** `prp_c93ad04bff7fb2dc` → `prp_c93a…b2dc` (full value in a title). */
export function truncateMiddle(s: string, max = 13): string {
  if (s.length <= max) return s;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.6);
  return `${s.slice(0, head)}…${s.slice(s.length - (keep - head))}`;
}

export type PreviewStatus = "pending" | "approved" | "consumed" | "rejected" | "expired";

const PREVIEW_LABEL: Record<PreviewStatus, [string, OutcomeTone]> = {
  pending: ["Waiting for you", "wait"],
  approved: ["Approved", "ok"],
  consumed: ["Sent", "ok"],
  rejected: ["Rejected", "off"],
  expired: ["Expired", "off"],
};

const DECISION_LABEL: Record<string, string> = {
  accepted: "Accepted",
  accepted_edited: "Accepted with edits",
  rejected: "Rejected",
};

/** The owner-facing outcome of one event. */
export function outcomeLabel(
  ev: Pick<ActivityEvent, "kind" | "outcome" | "reason">,
  previewStatus?: PreviewStatus
): { label: string; tone: OutcomeTone } {
  const o = ev.outcome;
  if (o === "refused") return { label: "Refused", tone: "warn" };
  if (o === "failed") return { label: "Failed", tone: "warn" };
  if (ev.kind === "tool_call") {
    if (o === "proposed") return { label: "Proposed", tone: "wait" };
    if (o === "approval_requested") {
      const [label, tone] = PREVIEW_LABEL[previewStatus ?? "pending"];
      return { label, tone };
    }
    if (o === "started") return { label: "Started", tone: "off" };
    if (o === "executed") return { label: "Done", tone: "ok" };
  }
  if (ev.kind === "approval") {
    if (o === "created") {
      const [label, tone] = PREVIEW_LABEL[previewStatus ?? "pending"];
      return { label, tone };
    }
    if (o === "consumed") return { label: "Sent", tone: "ok" };
    if (o === "approved" || o === "rejected" || o === "expired") {
      const [label, tone] = PREVIEW_LABEL[o];
      return { label, tone };
    }
  }
  if (ev.kind === "proposal") {
    if (o === "created") return { label: "Proposed", tone: "wait" };
    if (o === "decided") {
      return { label: DECISION_LABEL[ev.reason ?? ""] ?? "Decided", tone: "ok" };
    }
    if (o === "conflict") return { label: "Conflict", tone: "warn" };
  }
  if (ev.kind === "egress" && o === "reached") return { label: "Reached", tone: "ok" };
  return { label: o, tone: "off" };
}

function inboxLink(id: string): { href: string; id: string } {
  return { href: `/config?tab=inbox&item=${encodeURIComponent(id)}`, id };
}

function restOf(target: string | undefined, id: string | null): string | null {
  if (!target) return null;
  if (!id) return target;
  const rest = target.replace(`preview:${id}`, "").replace(id, "").replace(/\s+/g, " ").trim();
  return rest || null;
}

/**
 * The rows of an activity list (events newest first, as the audit route
 * returns them): outcome, link and folded bookkeeping events.
 */
export function activityRows(
  events: readonly ActivityEvent[],
  previewStatus: (id: string) => PreviewStatus | undefined = () => undefined
): ActivityRow[] {
  const hidden = new Set<string>();
  const proposalOfCall = new Map<string, string>();

  // A proposal `created` event folded into the call that made it.
  for (const ev of events) {
    if (ev.kind !== "proposal" || ev.outcome !== "created") continue;
    const pid = proposalIdIn(ev.target);
    if (!pid) continue;
    const t = Date.parse(ev.at);
    const call = events.find(
      (c) =>
        c.kind === "tool_call" &&
        c.deviceId === ev.deviceId &&
        !proposalOfCall.has(c.id) &&
        (proposalIdIn(c.target) === pid ||
          (c.outcome === "executed" &&
            PROPOSING_TOOLS.has(c.tool ?? "") &&
            Math.abs(Date.parse(c.at) - t) <= SAME_CALL_MS))
    );
    if (call) {
      proposalOfCall.set(call.id, pid);
      hidden.add(ev.id);
    }
  }
  // A preview `created` event folded into the call that asked for it.
  for (const ev of events) {
    if (ev.kind !== "approval" || ev.outcome !== "created") continue;
    const id = previewIdIn(ev.target);
    if (!id) continue;
    const asked = events.some(
      (c) =>
        c.kind === "tool_call" &&
        c.outcome === "approval_requested" &&
        c.deviceId === ev.deviceId &&
        previewIdIn(c.target) === id
    );
    if (asked) hidden.add(ev.id);
  }

  const out: ActivityRow[] = [];
  for (const ev of events) {
    if (hidden.has(ev.id)) continue;
    const pid = proposalOfCall.get(ev.id) ?? proposalIdIn(ev.target);
    const vid = pid ? null : previewIdIn(ev.target);
    const base =
      proposalOfCall.has(ev.id) && ev.outcome === "executed"
        ? { label: "Proposed", tone: "wait" as const }
        : outcomeLabel(ev, vid ? previewStatus(vid) : undefined);
    const id = pid ?? vid;
    out.push({
      event: ev,
      label: base.label,
      tone: base.tone,
      link: id ? inboxLink(id) : null,
      rest: restOf(ev.target, id),
    });
  }
  return out;
}
