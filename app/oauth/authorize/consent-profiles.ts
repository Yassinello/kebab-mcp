/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2 "Connexion OAuth") — the
 * profiles the consent page offers, and the profile a re-consenting client
 * already uses. Server only (the page is server-rendered).
 *
 * The profile store (`src/core/brain-profiles.ts`, PRF-01) is built on
 * another branch. Until it lands here, this helper reads its records
 * directly with the key scheme of spec §1.2 (`brainprofile:<id>`, root
 * space; `brainprofile:tombstones` is not a profile) and synthesizes
 * `default` when it is missing, like the store does. Any failure falls back
 * to the synthesized `default` alone, so the page always renders. Once the
 * store is merged, this file should call its list function instead.
 */
import { getTenantKVStore, kvScanAll } from "@/core/kv-store";
import { isAccessLevel, type AccessLevel } from "@/core/access-levels";

export interface ConsentProfile {
  id: string;
  name: string;
  mode: AccessLevel;
}

export const DEFAULT_CONSENT_PROFILE: ConsentProfile = {
  id: "default",
  name: "Assistant",
  mode: "full",
};

const PREFIX = "brainprofile:";
const ID_RE = /^(default|[a-z0-9][a-z0-9-]{0,39}|m-[0-9a-f]{8})$/;

function parse(id: string, raw: string | null): ConsentProfile | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== "object") return null;
    const name = typeof v.name === "string" && v.name.trim() ? v.name.trim() : null;
    if (!name || !isAccessLevel(v.mode)) return null;
    return { id, name, mode: v.mode };
  } catch {
    return null;
  }
}

/** Every profile, `default` first; never empty. */
export async function loadConsentProfiles(): Promise<ConsentProfile[]> {
  try {
    const kv = getTenantKVStore(null);
    const keys = await kvScanAll(kv, `${PREFIX}*`);
    const ids = keys
      .map((k) => k.slice(k.lastIndexOf(PREFIX) + PREFIX.length))
      .filter((id) => ID_RE.test(id));
    const read = await Promise.all(ids.map(async (id) => parse(id, await kv.get(PREFIX + id))));
    const list = read.filter((p): p is ConsentProfile => p !== null);
    const def = list.find((p) => p.id === "default") ?? DEFAULT_CONSENT_PROFILE;
    const rest = list
      .filter((p) => p.id !== "default")
      .sort((a, b) => a.name.localeCompare(b.name));
    return [def, ...rest];
  } catch {
    // silent-swallow-ok: the consent page still offers the default profile.
    return [DEFAULT_CONSENT_PROFILE];
  }
}

/** The profile an existing OAuth device uses (`profileId` of its entry), if any. */
export async function consentProfileOf(deviceId: string): Promise<string | null> {
  if (!/^[0-9a-f]{8}$/.test(deviceId)) return null;
  try {
    const raw = await getTenantKVStore(null).get(`devices:${deviceId}`);
    const v = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    return v && typeof v.profileId === "string" ? v.profileId : null;
  } catch {
    // silent-swallow-ok: without it the form preselects the default profile.
    return null;
  }
}
