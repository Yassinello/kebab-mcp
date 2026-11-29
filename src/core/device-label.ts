/**
 * UX audit 2026-11 (U12, Overview) — how the Overview names a device: its
 * label, else "Unnamed device · <first 4 of its id>". Never a raw token id.
 *
 * Pure module (client and server). Kept private to the Overview routes
 * (assistants, hub) until it is reconciled with the Devices tab's helper.
 */

/** Labels that mean "nobody named it" (devices.ts default, OAuth fallbacks). */
const PLACEHOLDER_LABELS = new Set(["", "unnamed", "corrupt entry"]);

/**
 * Display name of a device. `label` is the owner's name for it; `id` is the
 * stable device id (or token id) used only for the 4-character suffix.
 */
export function overviewDeviceName(label: string | null | undefined, id: string): string {
  const raw = (label ?? "").trim();
  // Labels produced from a token id by older code paths.
  const legacy = /^(?:AI client|Unnamed client)\s*\(?([0-9a-f]{4,})\)?$/i.exec(raw);
  if (legacy) return `Unnamed device · ${legacy[1]!.slice(0, 4)}`;
  if (PLACEHOLDER_LABELS.has(raw.toLowerCase())) {
    const short = id.replace(/[^A-Za-z0-9]/g, "").slice(0, 4);
    return short ? `Unnamed device · ${short}` : "Unnamed device";
  }
  return raw;
}
