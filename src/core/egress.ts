/**
 * AGT-14 (personal brain spec §7.2, §7.5 rule 4) — the hostnames an
 * `assist` device makes the instance reach.
 *
 * Every fetch a tool starts passes the SSRF guard with `toolUrlSafety()`
 * (src/core/instance-origins.ts), which calls `noteEgressUrl` on the first
 * URL and on each redirect hop it re-validates; `save_article` (whose reader
 * fetches on its side) calls it with the URL it hands over.
 *
 * Only the HOSTNAME is kept — never the path or the query, which may carry
 * the very data an injected page tries to exfiltrate.
 *
 * `recordEgress` is the single hook: an `egress` event of the device's audit
 * (AGT-07, src/core/audit.ts — best effort, awaited at the end of the tool
 * call) and a structured log line:
 *
 *   [Doggybrain] egress <deviceId> <hostname>
 */
import { recordAuditEvent } from "./audit";
import { getLogger } from "./logging";
import { getCallerMeta, type CallerMeta } from "./token-scope";

const log = getLogger("Doggybrain");

/** Hostnames already recorded for one request (one line per host and request). */
const seen = new WeakMap<CallerMeta, Set<string>>();

/** Lower-cased hostname of a URL, without brackets or trailing dot. `null` if unparsable. */
export function egressHostname(url: URL | string): string | null {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return null;
  }
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  return host || null;
}

/**
 * THE hook. Called once per hostname per request, for `assist` callers
 * only. Only the hostname is recorded.
 */
export function recordEgress(deviceId: string, hostname: string): void {
  log.info(`egress ${deviceId} ${hostname}`);
  recordAuditEvent({ deviceId, kind: "egress", outcome: "reached", target: hostname });
}

/** Note that the current caller's tool is about to reach `url`. */
export function noteEgressUrl(url: URL | string): void {
  const meta = getCallerMeta();
  if (!meta || meta.access !== "assist") return;
  const host = egressHostname(url);
  if (!host) return;
  let hosts = seen.get(meta);
  if (!hosts) {
    hosts = new Set();
    seen.set(meta, hosts);
  }
  if (hosts.has(host)) return;
  hosts.add(host);
  recordEgress(meta.deviceId ?? meta.tokenId ?? "unknown", host);
}
