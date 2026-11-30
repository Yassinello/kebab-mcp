/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2 "Connexion OAuth") — the
 * profiles the consent page offers, and the profile a re-consenting client
 * already uses. Server only (the page is server-rendered).
 *
 * Read through the profile store (`src/core/brain-profiles.ts`, PRF-01):
 * `default` first (synthesized when it is not stored), malformed records
 * skipped. Any failure falls back to the synthesized `default` alone, so the
 * page always renders.
 */
import { DEFAULT_BRAIN_PROFILE_ID, listBrainProfiles } from "@/core/brain-profiles";
import { getDeviceProfileId } from "@/core/devices";
import type { AccessLevel } from "@/core/access-levels";

export interface ConsentProfile {
  id: string;
  name: string;
  mode: AccessLevel;
}

export const DEFAULT_CONSENT_PROFILE: ConsentProfile = {
  id: DEFAULT_BRAIN_PROFILE_ID,
  name: "Assistant",
  mode: "full",
};

/** Every profile, `default` first; never empty. */
export async function loadConsentProfiles(): Promise<ConsentProfile[]> {
  try {
    const list = (await listBrainProfiles()).map((p) => ({ id: p.id, name: p.name, mode: p.mode }));
    const def = list.find((p) => p.id === DEFAULT_BRAIN_PROFILE_ID) ?? DEFAULT_CONSENT_PROFILE;
    return [def, ...list.filter((p) => p.id !== DEFAULT_BRAIN_PROFILE_ID)];
  } catch {
    // silent-swallow-ok: the consent page still offers the default profile.
    return [DEFAULT_CONSENT_PROFILE];
  }
}

/** The profile an existing OAuth device uses (`profileId` of its entry), if any. */
export async function consentProfileOf(deviceId: string): Promise<string | null> {
  if (!/^[0-9a-f]{8}$/.test(deviceId)) return null;
  try {
    return await getDeviceProfileId(deviceId);
  } catch {
    // silent-swallow-ok: without it the form preselects the default profile.
    return null;
  }
}
