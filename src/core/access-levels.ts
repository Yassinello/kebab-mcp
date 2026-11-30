/**
 * Access levels of a device (audit 2026-11, personal brain spec §7.2).
 *
 * Pure module: no Node import, so client components (consent form, Devices
 * tab) can read the same constants as the server.
 *
 *   - `read`:   read-only tools only (load skills, read profile and notes).
 *   - `memory`: also tools whose only effect is writing the user's own
 *               profile, notes or skills (`effect: "memory"`).
 *   - `assist`: for an agent running without supervision. Reads; a tool that
 *               loads a URL or changes a third-party workspace only when it
 *               is on the device's tool list; messages to other people only
 *               through the out-of-band approval; nothing unbounded. See
 *               src/core/tool-access.ts.
 *   - `full`:   every tool, including sends and third-party changes
 *               (outgoing messages still need out-of-band approval).
 *
 * Order: read < memory < assist < full.
 */
export type AccessLevel = "read" | "memory" | "assist" | "full";

export const ACCESS_LEVELS: readonly AccessLevel[] = ["read", "memory", "assist", "full"];

export function isAccessLevel(v: unknown): v is AccessLevel {
  return v === "read" || v === "memory" || v === "assist" || v === "full";
}

/**
 * AGT-01 — whether a human can pick `assist` (dashboard, OAuth consent, admin
 * device API). On since lot A3: the transport approval gate (AGT-02), the
 * budgets (AGT-06b) and the audit (AGT-07) are in place. Two rules stay
 * whatever this says: a key that opens the dashboard is never `assist`
 * (AGT-05, src/core/devices.ts), and `kebab_config` never proposes `assist`
 * (AGT-10, src/core/config-proposals.ts).
 */
export const ASSIST_LEVEL_SELECTABLE: boolean = true;

/** A level a human may choose today (see ASSIST_LEVEL_SELECTABLE). */
export function isSelectableAccessLevel(v: unknown): v is AccessLevel {
  if (!isAccessLevel(v)) return false;
  return v !== "assist" || ASSIST_LEVEL_SELECTABLE;
}

/**
 * The levels, as the owner reads them in the dashboard: the four modes of a
 * profile (profiles v3, docs/specs/profiles-cdc.md §1.3).
 */
export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = {
  full: "Acts directly",
  assist: "Asks first",
  memory: "Notes only",
  read: "Read only",
};

/** The one-line subtitle of each mode (spec §1.3). */
export const ACCESS_LEVEL_SUBTITLES: Record<AccessLevel, string> = {
  full: 'Uses every tool without asking. Emails and messages still follow "Review before sending".',
  assist:
    "For a client nobody watches (a bot, a scheduled agent). Reads freely; asks you before changing or sending anything.",
  memory: "Reads, and saves notes, facts and About you. Cannot act in your apps.",
  read: "Reads your brain and apps. Changes nothing.",
};

/**
 * The levels a select offers for a device: every selectable level, plus
 * `assist` (disabled) for a device that already has it, so its current
 * value is shown and saving another setting never changes it.
 */
export function accessLevelOptions(
  current?: AccessLevel
): { value: AccessLevel; label: string; disabled: boolean }[] {
  return ACCESS_LEVELS.filter((l) => isSelectableAccessLevel(l) || l === current).map((l) => ({
    value: l,
    label: ACCESS_LEVEL_LABELS[l],
    disabled: !isSelectableAccessLevel(l),
  }));
}

const ACCESS_RANK: Record<AccessLevel, number> = { read: 0, memory: 1, assist: 2, full: 3 };

/** The most restrictive of several access levels (`full` for an empty list). */
export function mostRestrictiveAccess(levels: readonly AccessLevel[]): AccessLevel {
  let out: AccessLevel = "full";
  for (const l of levels) if (ACCESS_RANK[l] < ACCESS_RANK[out]) out = l;
  return out;
}

/**
 * AGT-06a — why a device is refused outright, whatever the route:
 *   - `revoked`:       rotated or revoked (SEC-06 tombstone);
 *   - `suspended`:     suspended by the owner, until resumed;
 *   - `expired`:       past its `expiresAt`;
 *   - `missing_entry`: a MANAGED token without a readable entry (AGT-04);
 *   - `missing_profile`: the client's profile is gone or unreadable (PRF-03).
 */
export type DeviceRefusal =
  | "revoked"
  | "suspended"
  | "expired"
  | "missing_entry"
  | "missing_profile";

/** What a refused token is told (never more than its own state). */
export function deviceRefusalMessage(reason: DeviceRefusal | undefined): string {
  switch (reason) {
    case "suspended":
      return "Unauthorized: this device is suspended. The owner can resume it in Kebab House → AI clients.";
    case "expired":
      return "Unauthorized: this device key has expired. The owner can extend it in Kebab House → AI clients.";
    case "missing_profile":
      return "Unauthorized: the profile of this AI client no longer exists. The owner can choose another profile in Kebab House → AI clients.";
    case "missing_entry":
      return "Unauthorized: this device key has no settings on this instance any more. The owner must create a new one in Kebab House → AI clients.";
    default:
      return "Unauthorized: this token has been revoked or rotated";
  }
}
