/**
 * AGT-05 (personal brain spec §7.5 rule 5) — the instance's own origins.
 *
 * A tool that loads a URL chosen by the model must never load this Doggybrain
 * House itself: an agent could otherwise open its own approval link, or any
 * dashboard page, through the browser or an HTTP tool. Every fetch started
 * by a tool passes `toolUrlSafety()` to the SSRF guard, which then refuses
 * these origins on the first URL and on every redirect hop it re-validates:
 *
 *   - the origin of the current request;
 *   - the configured public origin (`KEBAB_PUBLIC_URL`);
 *   - the Vercel URLs of the deployment (`VERCEL_URL`,
 *     `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_BRANCH_URL`);
 *   - localhost on the port this server listens on.
 *
 * Known limit (spec §7.8): only the origins known at run time are refused;
 * an alias or a custom domain that is not configured cannot be enumerated.
 *
 * Scoped to tool-initiated fetches: the app's own server-side calls do not
 * go through this guard.
 */
import { getConfig } from "./config-facade";
import { getRequestOrigin } from "./request-context";
import { getPublicOrigin } from "./approvals";
import type { IsPublicUrlOptions } from "./url-safety";
import { noteEgressUrl } from "./egress";

const VERCEL_URL_KEYS = ["VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL", "VERCEL_BRANCH_URL"];

/** Lower-cased hostname without brackets or a trailing root dot. */
function canonicalHostname(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
}

function isLoopbackHostname(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "::" ||
    host === "0.0.0.0" ||
    /^127\.\d+\.\d+\.\d+$/.test(host)
  );
}

function effectivePort(url: URL): string {
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

function parse(origin: string | null | undefined): URL | null {
  if (!origin) return null;
  try {
    return new URL(origin.includes("://") ? origin : `https://${origin}`);
  } catch {
    return null;
  }
}

/**
 * What identifies this instance: its public hostnames (refused on any
 * port), and the ports it answers on at localhost.
 */
function instanceIdentity(): { hostnames: Set<string>; loopbackPorts: Set<string> } {
  const hostnames = new Set<string>();
  const loopbackPorts = new Set<string>([getConfig("PORT")?.trim() || "3000"]);
  const origins: (string | null | undefined)[] = [getRequestOrigin(), getPublicOrigin()];
  for (const key of VERCEL_URL_KEYS) origins.push(getConfig(key)?.trim());
  for (const origin of origins) {
    const url = parse(origin);
    if (!url) continue;
    const host = canonicalHostname(url.hostname);
    if (isLoopbackHostname(host)) loopbackPorts.add(effectivePort(url));
    else hostnames.add(host);
  }
  return { hostnames, loopbackPorts };
}

/** True when a URL points at this Doggybrain instance. */
export function isInstanceUrl(url: URL | string): boolean {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return false;
  }
  const host = canonicalHostname(parsed.hostname);
  const { hostnames, loopbackPorts } = instanceIdentity();
  if (hostnames.has(host)) return true;
  return isLoopbackHostname(host) && loopbackPorts.has(effectivePort(parsed));
}

/**
 * SSRF-guard options for a fetch started by a tool: the caller's options
 * plus the refusal of this instance's own origins. AGT-14: each URL the
 * guard validates (first URL, then every redirect hop) also has its
 * hostname recorded for an `assist` caller (src/core/egress.ts).
 */
export function toolUrlSafety(opts: IsPublicUrlOptions = {}): IsPublicUrlOptions {
  return {
    ...opts,
    isOwnOrigin: (url) => {
      noteEgressUrl(url);
      return isInstanceUrl(url);
    },
  };
}
