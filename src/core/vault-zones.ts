/**
 * AGT-08 (personal brain spec §7.4, §7.5 rules 7 and 8) — vault zones.
 *
 * A zone is a list of folders, each with a trailing slash ("Agents/cos/").
 * A path is in a zone when it starts with one of its folders, compared
 * AFTER normalisation of both sides:
 *   - Unicode NFC (a composed "é" and a decomposed "e + ◌́" are the same);
 *   - runs of slashes collapsed, a leading slash stripped;
 *   - an empty, `.` or `..` segment, a backslash, a NUL byte or a %-escape
 *     makes the path invalid (refused, never "fixed" into another path).
 *
 * The comparison with a zone folder is case-sensitive (GitHub paths are):
 * `agents/cos/x.md` is NOT in the zone `Agents/cos/`. The reserved folders
 * (`Memory/`, the profile note) are matched case-insensitively, so a
 * case-insensitive checkout (Obsidian on macOS) cannot be used to reach them.
 *
 * Pure module (no KV, no config).
 */

/** Agents' working notes live here (spec §7.5 rule 7). */
export const AGENTS_FOLDER = "Agents/";

/** Never writable by an `assist` device (spec §7.5 rule 7). */
export const MEMORY_FOLDER = "Memory/";

/** Default vault path of the profile note (vault-mode profile). */
export const DEFAULT_CONTEXT_PATH = "System/context.md";

export class VaultZonePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultZonePathError";
  }
}

/**
 * Normalise a vault path (or folder) for a zone comparison. Throws a
 * `VaultZonePathError` on a path that could name something else than what
 * it says. A trailing slash is kept (it marks a folder).
 */
export function normalizeZonePath(path: string): string {
  if (typeof path !== "string") throw new VaultZonePathError("Path must be a string");
  if (/\0/.test(path)) throw new VaultZonePathError("Path cannot contain null bytes");
  if (path.includes("\\")) throw new VaultZonePathError("Path cannot contain a backslash");
  if (/%[0-9a-f]{2}/i.test(path)) {
    throw new VaultZonePathError("Path cannot contain %-encoded characters");
  }
  const nfc = path.normalize("NFC");
  const collapsed = nfc.replace(/\/{2,}/g, "/").replace(/^\//, "");
  const folder = collapsed.endsWith("/");
  const body = folder ? collapsed.slice(0, -1) : collapsed;
  if (body === "") return "";
  for (const seg of body.split("/")) {
    if (seg === "." || seg === "..") {
      throw new VaultZonePathError("Path cannot contain '.' or '..' segments");
    }
    if (seg.trim() === "") throw new VaultZonePathError("Path cannot contain an empty segment");
  }
  return folder ? `${body}/` : body;
}

/** A zone folder, normalised, with its trailing slash. */
export function normalizeZoneFolder(folder: string): string {
  const n = normalizeZonePath(folder);
  if (n === "") throw new VaultZonePathError("A zone folder cannot be the vault root");
  return n.endsWith("/") ? n : `${n}/`;
}

/** True when a (normalised) path is inside one of the (normalised) folders. */
export function isInZone(path: string, folders: readonly string[]): boolean {
  return folders.some((f) => path.startsWith(f));
}

/** A folder, as a prefix with a trailing slash ("" for the root). */
function asFolderPrefix(folder: string): string {
  return folder === "" || folder.endsWith("/") ? folder : `${folder}/`;
}

/** True when a (normalised) folder is inside one of the zone folders. */
export function isFolderInZone(folder: string, zone: readonly string[]): boolean {
  return isInZone(asFolderPrefix(folder), zone);
}

/** True when a (normalised) folder contains a zone folder (an ancestor of it). */
export function isFolderAboveZone(folder: string, zone: readonly string[]): boolean {
  const prefix = asFolderPrefix(folder);
  return zone.some((f) => f.startsWith(prefix) && f !== prefix);
}

/**
 * The intersection of two zones (each a union of folders): the folders
 * that are inside both. Used when a token has an entry in the root and in a
 * tenant namespace (the most restrictive answer wins).
 */
export function intersectZones(a: readonly string[], b: readonly string[]): string[] {
  const out = new Set<string>();
  for (const x of a) {
    for (const y of b) {
      if (x.startsWith(y)) out.add(x);
      else if (y.startsWith(x)) out.add(y);
    }
  }
  return [...out];
}

function lower(s: string): string {
  return s.normalize("NFC").toLowerCase();
}

/**
 * Under `Agents/` (case-sensitive, like the zones: an agent can only write
 * where its own folder says, so it cannot create `agents/…` to escape the
 * rule, and a user's own `agents/` folder is left alone).
 */
export function isAgentsPath(path: string): boolean {
  return path.normalize("NFC").replace(/^\/+/, "").startsWith(AGENTS_FOLDER);
}

/**
 * Rule 7: a path an `assist` device may never write, whatever its zone:
 * anything under `Memory/`, and the profile note (vault mode), compared
 * case-insensitively. `contextPath` is the configured profile path.
 */
export function isReservedForAssist(path: string, contextPath: string): boolean {
  return isMemoryPath(path) || isProfileNotePath(path, contextPath);
}

/** Under `Memory/` (the facts of `memory_remember`), case-insensitively. */
export function isMemoryPath(path: string): boolean {
  return lower(path).startsWith(lower(MEMORY_FOLDER));
}

/**
 * The profile note (vault mode), case-insensitively, with or without its
 * `.md`. `contextPath` is the configured profile path.
 */
export function isProfileNotePath(path: string, contextPath: string): boolean {
  const p = lower(path);
  let ctx: string;
  try {
    ctx = lower(normalizeZonePath(contextPath || DEFAULT_CONTEXT_PATH));
  } catch {
    // An unreadable profile path: refuse nothing extra here; the zone check
    // still applies.
    return false;
  }
  return p === ctx || p === `${ctx}.md` || `${p}.md` === ctx;
}

/**
 * Rule 7 at configuration time: the first folder of a write zone that
 * would let an `assist` device write `Memory/` or the profile note, or
 * `null`. A folder above `Memory/` (none can be, since the root is not a
 * zone folder) or containing the profile path is refused.
 */
export function reservedZoneFolder(zone: readonly string[], contextPath: string): string | null {
  const memory = lower(MEMORY_FOLDER);
  let ctx: string | null;
  try {
    ctx = lower(normalizeZonePath(contextPath || DEFAULT_CONTEXT_PATH));
  } catch {
    ctx = null;
  }
  for (const folder of zone) {
    const f = lower(folder);
    if (f.startsWith(memory) || memory.startsWith(f)) return folder;
    if (ctx !== null && ctx.startsWith(f)) return folder;
  }
  return null;
}
