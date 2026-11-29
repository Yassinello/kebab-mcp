/**
 * U12 (UX audit 2026-11) — one way to name a device in the dashboard.
 *
 * Its label when the owner (or the client) gave it one; otherwise
 * `Unnamed device · <first 4 characters of its id>`. Never a raw id
 * dressed as a name ("AI client a0a8c523", "Device a0a8c523", "unnamed").
 *
 * Pure, client-safe.
 */

export interface NamedDevice {
  label?: string | null | undefined;
  tokenId?: string | null | undefined;
  deviceId?: string | null | undefined;
}

/** Labels that are placeholders, not names. */
const PLACEHOLDER_RE =
  /^(unnamed|corrupt entry|local client|(ai client|device|unnamed client)\s*\(?[a-z0-9_-]*\)?)$/i;

/** Whether a label is a real name (not empty, not a placeholder or an id). */
export function hasDeviceName(label: string | null | undefined): label is string {
  const l = (label ?? "").trim();
  return l.length > 0 && !PLACEHOLDER_RE.test(l);
}

export function deviceDisplayName(d: NamedDevice): string {
  if (hasDeviceName(d.label)) return d.label.trim();
  const id = (d.tokenId ?? d.deviceId ?? "").replace(/^dev_/, "");
  return id ? `Unnamed device · ${id.slice(0, 4)}` : "Unnamed device";
}
