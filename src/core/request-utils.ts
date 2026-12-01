/**
 * Shared HTTP request helpers.
 *
 * Currently used by first-run / setup paths to determine whether a request
 * originates from a loopback address — first-run flows trust loopback as a
 * substitute for a real auth token.
 */

import type { NextRequest } from "next/server";
import { getConfig } from "./config-facade";

function isLoopbackCandidate(ip: string): boolean {
  const n = ip
    .replace(/^::ffff:/, "")
    .trim()
    .toLowerCase();
  return n === "127.0.0.1" || n === "::1" || n === "localhost" || n.startsWith("127.");
}

/**
 * Returns true if the request safely originates from loopback.
 *
 * Priority:
 * 1. On Vercel, never — hard guard against any misconfiguration granting
 *    first-run admin access in production.
 * 2. `x-forwarded-for` / `x-real-ip` are ONLY consulted when
 *    MYMCP_TRUST_URL_HOST=1. These headers are client-supplied on any
 *    self-hosted deploy that doesn't put a header-stripping proxy in
 *    front, so trusting them unconditionally would let a remote caller
 *    claim loopback by sending `x-forwarded-for: 127.0.0.1`.
 * 3. If `NextRequest.ip` is available (older Next versions), check it.
 * 4. URL-host fallback (also gated on MYMCP_TRUST_URL_HOST=1).
 *
 * Previous behavior (v0.5 phase 13) trusted the URL host unconditionally.
 * v0.6 NIT-05 gated the URL host behind MYMCP_TRUST_URL_HOST. v0.6
 * HIGH-1 extended the gate to cover x-forwarded-for / x-real-ip for the
 * same reason — a spoofable trust input must be explicitly enabled.
 */
export function isLoopbackRequest(request: Request): boolean {
  if (getConfig("VERCEL") === "1") return false;

  // Forwarded headers (x-forwarded-for / x-real-ip) are spoofable on any
  // deploy that isn't behind a proxy that strips client-supplied copies.
  // Only trust them when the operator has explicitly opted in via
  // MYMCP_TRUST_URL_HOST=1 (reuses the v0.5 NIT-05 env var — when you
  // trust the URL host, you also trust your forwarding layer's headers).
  // Vercel already short-circuited above.
  const trustForwarded = getConfig("KEBAB_TRUST_URL_HOST") === "1";
  const xff = request.headers.get("x-forwarded-for");
  const xri = request.headers.get("x-real-ip");
  if (trustForwarded) {
    if (xff) {
      const leftmost = xff.split(",")[0]?.trim() || "";
      return isLoopbackCandidate(leftmost);
    }
    if (xri) {
      return isLoopbackCandidate(xri);
    }
  }
  const ip = (request as unknown as NextRequest & { ip?: string }).ip;
  if (ip) return isLoopbackCandidate(ip);

  // Last resort, opt-in only: check the URL hostname. Off by default
  // because a misconfigured reverse proxy can forward Host: localhost
  // from the public internet. Set MYMCP_TRUST_URL_HOST=1 only when you
  // know nothing in front of this server can spoof Host.
  if (getConfig("KEBAB_TRUST_URL_HOST") === "1") {
    try {
      const urlHost = new URL(request.url).hostname.toLowerCase();
      return isLoopbackCandidate(urlHost);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Shared rate-limit key for callers whose address cannot be trusted (see
 * getClientIP): every such caller shares one bucket.
 */
export const UNATTRIBUTED_CLIENT = "unknown";

/**
 * Best-effort client IP extraction for per-IP rate limiting.
 *
 * - On Vercel: the platform sets `x-forwarded-for` (leftmost = client),
 *   then `x-real-ip`.
 * - Elsewhere, only when the operator sets `KEBAB_TRUSTED_PROXY_HOPS`
 *   (the number of reverse proxies in front of the server that append to
 *   `x-forwarded-for`): the client is the entry that many positions from
 *   the right. Entries further left are written by the client and never
 *   trusted.
 * - Elsewhere without it: `x-forwarded-for` is NOT trusted. Next fills it
 *   from the socket only when the request has none (`??=`), so on a server
 *   reached directly the header is whatever the client sent. Next 16 does
 *   not expose the socket address to route handlers (`NextRequest.ip` is
 *   gone), so every anonymous caller shares one bucket
 *   (UNATTRIBUTED_CLIENT): the limits still hold, globally.
 */
export function getClientIP(request: Request): string {
  const isVercel = getConfig("VERCEL") === "1";
  const xff = request.headers.get("x-forwarded-for");
  if (isVercel) {
    if (xff) {
      const leftmost = xff.split(",")[0]?.trim();
      if (leftmost) return leftmost;
    }
    const xri = request.headers.get("x-real-ip");
    if (xri) return xri.trim();
    return UNATTRIBUTED_CLIENT;
  }
  const hops = trustedProxyHops();
  if (hops === null) return UNATTRIBUTED_CLIENT;
  if (xff) {
    const entries = xff
      .split(",")
      .map((e) => e.trim())
      .filter((e) => e.length > 0);
    if (entries.length > 0) return entries[Math.max(0, entries.length - hops)]!;
  }
  return UNATTRIBUTED_CLIENT;
}

/** `KEBAB_TRUSTED_PROXY_HOPS` as a positive integer, or null when unset/invalid. */
function trustedProxyHops(): number | null {
  const raw = getConfig("KEBAB_TRUSTED_PROXY_HOPS");
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}
