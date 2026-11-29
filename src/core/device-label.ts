/**
 * UX audit 2026-11 (U12, Overview) — how the Overview names a device.
 *
 * Thin adapter over `deviceDisplayName()` (src/core/device-name.ts), the
 * single naming rule of the dashboard: its label, else
 * "Unnamed device · <first 4 of its id>". Never a raw token id.
 *
 * Pure module (client and server).
 */
import { deviceDisplayName } from "./device-name";

/**
 * Display name of a device. `label` is the owner's name for it; `id` is the
 * stable device id (or token id) used only for the 4-character suffix.
 * Labels produced from a token id by older code paths ("AI client a0a8c523")
 * keep the id they carry.
 */
export function overviewDeviceName(label: string | null | undefined, id: string): string {
  const raw = (label ?? "").trim();
  const legacy = /^(?:AI client|Unnamed client)\s*\(?([0-9a-f]{4,})\)?$/i.exec(raw);
  const suffixId = legacy?.[1] ?? id.replace(/[^A-Za-z0-9_]/g, "");
  return deviceDisplayName({ label: raw, tokenId: suffixId });
}
