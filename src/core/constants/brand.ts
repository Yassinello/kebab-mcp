/**
 * Phase 50 / BRAND-01..04 — Centralized brand strings.
 *
 * Single source of truth for brand strings. History: MyMCP → Kebab MCP
 * (T25, v1.0 blocker), then Kebab House, then Doggybrain (2026-11).
 * All new code references `BRAND.envPrefix` / `BRAND.cookieName` /
 * `BRAND.otelAttrPrefix` and `PRODUCT.*` — NEVER hardcode.
 *
 * The `LEGACY_BRAND` object is retained for the 2-release transition
 * (v0.12 → v0.13 warning, v0.14 removal). Its sole consumers are:
 *   - src/core/config-facade.ts      — MYMCP_* env-var fallback
 *   - src/core/auth.ts               — mymcp_admin_token cookie read
 *   - src/core/tracing.ts            — mymcp.* OTel attr legacy emission
 *   - src/core/migrations/*.ts       — prior-version migration shims
 *
 * The `tests/contract/no-stray-mymcp.test.ts` contract test prevents
 * new "mymcp" literals from appearing in src/ + app/ outside these
 * allowlisted paths, and `tests/contract/no-stray-kebab-name.test.ts`
 * does the same for the "Kebab House" / "Kebab MCP" product names.
 *
 * Legacy "kebab" identifiers — deliberately NOT renamed to Doggybrain,
 * because they are stored or matched outside this codebase and a rename
 * would break existing deployments, clients or user data:
 *   - env vars `KEBAB_*` (operators' Vercel/Docker settings);
 *   - the admin cookie `kebab_admin_token` (live dashboard sessions);
 *   - KV key prefixes (`kebab:*`, tenant data) and localStorage keys
 *     (`kebab.*`);
 *   - the OTel attribute prefix `kebab.*` (dashboards and alerts);
 *   - MCP tool ids `kebab_config`, `kebab_status`, `kebab_setup`,
 *     `kebab_weekly_recap` and every other `kebab_*` id (clients' saved
 *     permissions and the profile tool rules reference them by id);
 *   - the MCP Apps URIs `ui://kebab-house/*`, the native skill name
 *     `kebab-house` (installed in users' clients), `kebab-house.json`
 *     inside export zips, the `Kebab-Upstream-Commit` trailer and the
 *     `X-Kebab-*` response headers;
 *   - the Docker image / Vercel project names and the
 *     `create-kebab-mcp` npm installer package.
 */

/**
 * Current brand identifiers. Use throughout new code.
 */
export const BRAND = {
  /** Env-var prefix (legacy name, kept — see above), e.g. KEBAB_TIMEZONE. */
  envPrefix: "KEBAB_",
  /** Admin dashboard cookie name (legacy name, kept — see above). */
  cookieName: "kebab_admin_token",
  /** OpenTelemetry span attribute namespace prefix (e.g. kebab.tool.name; legacy, kept). */
  otelAttrPrefix: "kebab",
  /**
   * Technical product name, used in `[Doggybrain]` log prefixes and
   * default commit messages. User-facing UI uses `PRODUCT.name`.
   */
  displayName: "Doggybrain",
} as const;

const REPO_URL = "https://github.com/Yassinello/doggybrain";

/**
 * Doggybrain — user-facing product identity (formerly Kebab House,
 * ADR 0004). Use for anything a person or a model reads: dashboard and
 * welcome chrome, landing copy, page metadata, MCP `serverInfo.name`.
 *
 * NOT for technical identifiers: env vars, KV keys, cookie and header
 * names and MCP tool ids keep their legacy names — see the list above.
 */
export const PRODUCT = {
  /** Display name shown in the UI and announced to MCP clients. */
  name: "Doggybrain",
  /** Lowercase name: the server key suggested in MCP client configs. */
  slug: "doggybrain",
  /** One-line promise, used in the README, landing and metadata. */
  tagline: "Take your brain to go",
  /** Short description (metadata, package.json, OG image). */
  description:
    "Your personal AI cockpit: one profile, one memory, one skills library and one set of connectors, plugged into every AI client.",
  /** Public source repository. */
  repoUrl: REPO_URL,
  /** Public site (marketing landing). */
  siteUrl: "https://doggybrain.vercel.app",
} as const;

/** Upstream repository (`owner/slug`), derived from `PRODUCT.repoUrl`. */
export const UPSTREAM_OWNER = REPO_URL.split("/").at(-2)!; // "Yassinello"
export const UPSTREAM_REPO_SLUG = REPO_URL.split("/").at(-1)!; // "doggybrain"
export const UPSTREAM_FULL_NAME = `${UPSTREAM_OWNER}/${UPSTREAM_REPO_SLUG}`;

/**
 * Former product names. Still matched when reading data written by older
 * releases (e.g. "chore: sync Kebab House vX.Y.Z" release-sync commits),
 * never shown to new users.
 */
export const LEGACY_PRODUCT_NAMES = ["Kebab House", "Kebab MCP"] as const;

/**
 * Former upstream repository full names. A fork created before the repo
 * rename can still report its parent under the old name.
 */
export const LEGACY_UPSTREAM_FULL_NAMES = ["Yassinello/kebab-mcp"] as const;

/**
 * Legacy (MyMCP) brand identifiers. Retained for the 2-release transition:
 *  - v0.12: current release — MYMCP_* accepted, one boot warning per var
 *  - v0.13: MYMCP_* still accepted, warnings upgraded to error-severity
 *  - v0.14: support removed; MYMCP_* reads fall through to undefined
 *
 * Contract test `no-stray-mymcp` prevents re-introduction of the prefix
 * in new code outside the allowlisted migration paths.
 */
export const LEGACY_BRAND = {
  envPrefix: "MYMCP_",
  cookieName: "mymcp_admin_token",
  otelAttrPrefix: "mymcp",
} as const;

/**
 * Build the single-line deprecation message logged at most once per
 * variable per process. The format is grep-friendly:
 *
 *   [deprecated] MYMCP_TIMEZONE is deprecated; use KEBAB_TIMEZONE. Support removed in 2 releases.
 */
export function deprecationMsg(legacyKey: string, modernKey: string): string {
  return `[deprecated] ${legacyKey} is deprecated; use ${modernKey}. Support removed in 2 releases.`;
}
