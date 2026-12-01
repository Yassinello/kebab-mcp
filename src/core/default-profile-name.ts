/**
 * The name of the default profile (id `default`), shared by the server and
 * the dashboard (pure module: no Node import).
 *
 * New instances call it "Chief of Staff". Instances that still carry the
 * name it had before ("Assistant", never chosen by the owner: it was the
 * built-in name) read it as "Chief of Staff" — the profile store renames it
 * on read and the migration pass stores the new name
 * (src/core/brain-profiles.ts, src/core/brain-profiles-migration.ts). A
 * name the owner chose is never touched.
 */
export const DEFAULT_PROFILE_NAME = "Chief of Staff";

/** The built-in name of the default profile before v0.1.36. */
export const LEGACY_DEFAULT_PROFILE_NAME = "Assistant";

/** The name `default` shows: the legacy built-in name becomes the new one; any other is kept. */
export function defaultProfileName(stored: string): string {
  return stored === LEGACY_DEFAULT_PROFILE_NAME ? DEFAULT_PROFILE_NAME : stored;
}
