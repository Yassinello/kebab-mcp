/**
 * AGT-04 (personal brain spec §7.4) — managed tokens.
 *
 * A token minted by the dashboard, an invite or a preset carries a
 * recognisable prefix. Unlike a legacy static token (no device entry = full
 * access), a managed token MUST have a readable device entry: without one it
 * is refused (401). A lost KV can therefore never turn an agent's token into
 * a full-access token.
 *
 * Pure module (no config, no KV) so auth, devices and tests share it.
 */
import { randomBytes } from "node:crypto";

/** Prefix of every managed token ("kebab managed"). */
export const MANAGED_TOKEN_PREFIX = "kbm_";

export function isManagedToken(rawToken: string): boolean {
  return rawToken.startsWith(MANAGED_TOKEN_PREFIX);
}

/** Mint a managed token: the prefix + 64 hex chars (256 bits). */
export function mintManagedToken(): string {
  return `${MANAGED_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
}
