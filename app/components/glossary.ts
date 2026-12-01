/**
 * UX audit 2026-11 (U13) — the one glossary of the dashboard: what the
 * owner reads for a mode (access level), a tool effect, a budget, and what
 * a client whose profile is Asks first can do with a connector. Every screen that names
 * one of these (Devices, the chief-of-staff flow, Connectors, Overview)
 * reads it from here, so the words never drift apart.
 *
 * The level names come from src/core/access-levels.ts (also read by the
 * OAuth consent page and the refusals); this file adds the one-line
 * descriptions.
 */
import {
  ACCESS_LEVEL_LABELS,
  ACCESS_LEVEL_SUBTITLES,
  type AccessLevel,
} from "@/core/access-levels";
import type { AssistCapability, HealthReason } from "@/core/connector-status";

export interface GlossaryEntry {
  label: string;
  description: string;
}

export const ACCESS_LEVELS_GLOSSARY: Record<AccessLevel, GlossaryEntry> = {
  read: { label: ACCESS_LEVEL_LABELS.read, description: ACCESS_LEVEL_SUBTITLES.read },
  memory: { label: ACCESS_LEVEL_LABELS.memory, description: ACCESS_LEVEL_SUBTITLES.memory },
  assist: { label: ACCESS_LEVEL_LABELS.assist, description: ACCESS_LEVEL_SUBTITLES.assist },
  full: { label: ACCESS_LEVEL_LABELS.full, description: ACCESS_LEVEL_SUBTITLES.full },
};

/** Tool effects (src/core/types.ts ToolEffect) plus `egress` and plain reads. */
export type EffectKey = "read" | "memory" | "outbound" | "external" | "open" | "egress";

export const EFFECTS_GLOSSARY: Record<EffectKey, GlossaryEntry> = {
  read: { label: "Reads", description: "Reads data. Changes nothing." },
  memory: {
    label: "Your memory",
    description: "Writes to your profile, notes or skills.",
  },
  outbound: {
    label: "Sends or invites",
    description: "Reaches other people: a message, an email, an invitation.",
  },
  external: {
    label: "Changes in your apps",
    description: "Creates or edits something in a connected app (a draft, a page, an event).",
  },
  open: {
    label: "Unlimited actions",
    description:
      "Can delete or act without limits. Never available to a client whose profile is Asks first.",
  },
  egress: {
    label: "Web & paid calls",
    description: "Opens a web page or spends a paid quota.",
  },
};

/** Daily budget kinds (src/core/budgets.ts) in the owner's words. */
export const BUDGETS_GLOSSARY: Record<string, GlossaryEntry> = {
  outbound: {
    label: EFFECTS_GLOSSARY.outbound.label,
    description: "Sends or invites it asked you to approve today.",
  },
  proposals: {
    label: "Proposals",
    description: "Changes to your profile, facts or skills it proposed today.",
  },
  external: {
    label: EFFECTS_GLOSSARY.external.label,
    description: "Drafts, pages or events it created in your apps today.",
  },
  egress: {
    label: EFFECTS_GLOSSARY.egress.label,
    description: "Web pages opened or paid calls made today.",
  },
  vaultWrites: { label: "Note writes", description: "Notes written in its own folder today." },
};

export function budgetLabel(kind: string): string {
  return BUDGETS_GLOSSARY[kind]?.label ?? kind;
}

/** U24: what a client whose profile is Asks first can do with a connector. */
export const ASSISTANT_CAPABILITY_GLOSSARY: Record<AssistCapability, GlossaryEntry> = {
  read: {
    label: "Read only",
    description: "An assistant can read it. It changes nothing there.",
  },
  approval: {
    label: "Writes need your approval",
    description: "An assistant can read it; anything it sends or changes waits for your OK.",
  },
  none: {
    label: "Not available to assistants",
    description: "A client whose profile is Asks first cannot use it unless you allow its tools.",
  },
};

/**
 * An Asks first client's work folder (its vault write zone). Security
 * spec §7.5 rule 8 hides only the notes under `Agents/` from the other
 * clients' listings: `outsideAgents` says so where the owner picks a folder.
 */
export const WORK_FOLDER_GLOSSARY = {
  label: "Work folder",
  description: "The only vault folder where it can write its notes.",
  outsideAgents:
    "Outside Agents/, its notes stay visible to your other AI clients' searches; they are still marked agent: and framed as untrusted when read.",
} as const;

/** U22: why a connector is degraded. */
export const HEALTH_REASON_GLOSSARY: Record<HealthReason, string> = {
  token_rejected: "token rejected",
  not_configured: "not configured",
  reconnect_needed: "reconnect needed",
  unreachable: "unreachable",
  timeout: "timed out",
  rate_limited: "rate limited",
  check_failed: "check failed",
};

/**
 * U22: the one status of a connector, as Connectors and Health show it.
 * `bad` = turned on but its last check failed ("Not working · token rejected").
 */
export function connectorStatusText(h: { state: string; reason?: HealthReason | undefined }): {
  tone: "ok" | "warn" | "off" | "bad";
  label: string;
} {
  switch (h.state) {
    case "ok":
      return { tone: "ok", label: "Active" };
    case "degraded":
      return {
        tone: "bad",
        label: `Not working · ${HEALTH_REASON_GLOSSARY[h.reason ?? "check_failed"]}`,
      };
    case "setup":
      return h.reason === "reconnect_needed"
        ? { tone: "warn", label: "Reconnect needed" }
        : { tone: "warn", label: "Needs setup" };
    default:
      return { tone: "off", label: "Off" };
  }
}
