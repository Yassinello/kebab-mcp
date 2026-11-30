/**
 * PRF-13 (profiles spec §3) — the role line. When the caller's profile has
 * a role, MCP `initialize.instructions` and the projections (CLAUDE.md,
 * AGENTS.md, SOUL.md) carry one line naming it:
 *
 *   You work as <displayName>'s <role>. <displayName> calls this role "<name>".
 *
 * Without a role nothing is added (byte-identical output).
 *
 * The owner's name: the instance `displayName` (not the "User"
 * placeholder), else the first `# Heading` of About you when it reads like a
 * name ("# Yassine Benali"), else "the owner". A role written "my chief of
 * staff" loses its "my " ("You work as Yassine's chief of staff").
 */
import type { CallerMeta } from "./token-scope";

/** Heading words that title a document rather than name a person. */
const NOT_A_NAME = new Set([
  "about",
  "am",
  "bio",
  "context",
  "current",
  "hello",
  "i",
  "identity",
  "intro",
  "introduction",
  "kebab",
  "me",
  "my",
  "myself",
  "notes",
  "overview",
  "owner",
  "personal",
  "preferences",
  "profile",
  "projects",
  "role",
  "summary",
  "the",
  "user",
  "who",
  "you",
]);

/**
 * The name a `# Heading` holds, or null: 1 to 3 words of letters (a hyphen
 * or an apostrophe inside a word allowed), each capitalised, none of them a
 * word that titles a document ("About me", "Profile").
 */
export function nameFromHeading(markdown: string): string | null {
  const body = markdown.replace(/^\u{FEFF}/u, "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const m = /^#[ \t]+(.+?)[ \t#]*$/m.exec(body);
  if (!m?.[1]) return null;
  const words = m[1].trim().split(/\s+/);
  if (words.length > 3) return null;
  for (const w of words) {
    if (!/^\p{Lu}[\p{L}]*(?:['’-]\p{L}+)*$/u.test(w)) return null;
    if (NOT_A_NAME.has(w.toLowerCase())) return null;
  }
  return words.join(" ");
}

/** The instance's display name, unless unset or the "User" placeholder. */
async function displayName(): Promise<string | null> {
  try {
    const { getInstanceConfigAsync } = await import("./config");
    const name = (await getInstanceConfigAsync()).displayName?.trim();
    // "User" is the built-in placeholder (src/core/config.ts), not a name.
    return name && name !== "User" ? name : null;
  } catch {
    // silent-swallow-ok: the next fallback applies.
    return null;
  }
}

/** The name heading About you (stored inline), or null. */
async function aboutYouName(): Promise<string | null> {
  try {
    const { DEFAULT_PROFILE, getProfileContent } = await import("./profiles");
    const content = await getProfileContent(DEFAULT_PROFILE);
    return content ? nameFromHeading(content) : null;
  } catch {
    // silent-swallow-ok: the line falls back to "the owner".
    return null;
  }
}

/** The owner's name for the role line; null = "the owner". */
async function ownerName(): Promise<string | null> {
  return (await displayName()) ?? (await aboutYouName());
}

/** The role as the line says it: trimmed, without a leading "my ". */
function roleWording(role: string): string {
  return role.replace(/^my\s+/i, "").trim();
}

/** The role line for a caller, or null when its profile has no role. */
export async function profileRoleLine(
  meta: Pick<CallerMeta, "profileName" | "profileRole"> | null | undefined
): Promise<string | null> {
  const role = roleWording(meta?.profileRole?.trim() ?? "");
  if (!role) return null;
  const owner = await ownerName();
  const name = meta?.profileName ?? "";
  return owner
    ? `You work as ${owner}'s ${role}. ${owner} calls this role "${name}".`
    : `You work as the owner's ${role}. The owner calls this role "${name}".`;
}
