/**
 * Names that decide how the instance protects itself: its own keys, where
 * its storage lives, and the switches of its security checks (webhook
 * signatures, approval mode, enabled connectors, trusted proxies, the
 * first-run setup proof, cron and admin authentication).
 *
 * They are read from the host's environment only (2026-12 review): never
 * hydrated from the KV credential store (`cred:*`), never saved into it
 * from the dashboard, never written by a `.dbrain` import. Anyone able to
 * write the store (a crafted import, a leaked store token) must not be able
 * to turn a check off.
 *
 * One list, used by credential-store.ts (hydration), credential-save.ts
 * (dashboard saves) and brain-file.ts (imports). Dependency-free on purpose.
 */

/** Exact names (KEBAB_* and the legacy MYMCP_* spelling). */
const PROTECTED_NAMES = new Set([
  "MCP_AUTH_TOKEN",
  "ADMIN_AUTH_TOKEN",
  "CRON_SECRET",
  "DOGGYBRAIN_MASTER_KEY",
  "KEBAB_APPROVAL_MODE",
  "MYMCP_APPROVAL_MODE",
  "KEBAB_ENABLED_PACKS",
  "MYMCP_ENABLED_PACKS",
  "KEBAB_ALLOW_EPHEMERAL_SECRET",
  "MYMCP_ALLOW_EPHEMERAL_SECRET",
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_URL",
  "NODE_ENV",
]);

/** Prefixes: every name that starts with one of them. */
const PROTECTED_PREFIXES = [
  // Webhook signatures and their switches (KEBAB_WEBHOOK_SECRET_<NAME>, …ALLOW_UNSIGNED).
  "KEBAB_WEBHOOK_",
  "MYMCP_WEBHOOK_",
  // Trusted proxies / URL host (KEBAB_TRUSTED_PROXY_HOPS, KEBAB_TRUST_URL_HOST).
  "KEBAB_TRUST",
  "MYMCP_TRUST",
  // First-run setup proof (KEBAB_SETUP_TOKEN, KEBAB_SETUP_OPEN).
  "KEBAB_SETUP_",
  "MYMCP_SETUP_",
  // Admin authentication (KEBAB_ADMIN_TOKEN_FALLBACK…).
  "KEBAB_ADMIN_",
  "MYMCP_ADMIN_",
  // Recovery and signing.
  "KEBAB_RECOVERY_",
  "MYMCP_RECOVERY_",
  "KEBAB_SIGNING",
  "MYMCP_SIGNING",
  // Rate limits.
  "KEBAB_RATE_LIMIT",
  "MYMCP_RATE_LIMIT",
  // Where the KV lives (it cannot be configured from inside itself).
  "UPSTASH_REDIS_",
  "KV_",
  "REDIS_",
  "KEBAB_KV_",
  "MYMCP_KV_",
  "NEXT_",
];

/**
 * True for a name that must come from the host's environment only (see the
 * module comment).
 */
export function isProtectedConfigName(name: string): boolean {
  if (PROTECTED_NAMES.has(name)) return true;
  return PROTECTED_PREFIXES.some((p) => name.startsWith(p));
}
