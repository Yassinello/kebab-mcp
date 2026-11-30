/**
 * PRF-13 (profiles spec §3) — the role line. When the caller's profile has
 * a role, MCP `initialize.instructions` and the projections (CLAUDE.md,
 * AGENTS.md, SOUL.md) carry one line naming it:
 *
 *   You work as <displayName>'s <role>. <displayName> calls this role "<name>".
 *
 * Without a role nothing is added (byte-identical output).
 */
import type { CallerMeta } from "./token-scope";

/** The owner's name from the instance settings; "the owner" when not set. */
async function ownerName(): Promise<string | null> {
  try {
    const { getInstanceConfigAsync } = await import("./config");
    const name = (await getInstanceConfigAsync()).displayName?.trim();
    // "User" is the built-in placeholder (src/core/config.ts), not a name.
    return name && name !== "User" ? name : null;
  } catch {
    // silent-swallow-ok: the line falls back to "the owner".
    return null;
  }
}

/** The role line for a caller, or null when its profile has no role. */
export async function profileRoleLine(
  meta: Pick<CallerMeta, "profileName" | "profileRole"> | null | undefined
): Promise<string | null> {
  const role = meta?.profileRole?.trim();
  if (!role) return null;
  const owner = await ownerName();
  const name = meta?.profileName ?? "";
  return owner
    ? `You work as ${owner}'s ${role}. ${owner} calls this role "${name}".`
    : `You work as the owner's ${role}. The owner calls this role "${name}".`;
}
