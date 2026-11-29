/**
 * AI clients page — how the clients detected on a key read to the owner
 * ("Used by Claude Desktop, ChatGPT · last call 2h ago"). Pure, client-safe.
 */

export interface DetectedClient {
  name: string;
  kind?: string | undefined;
  calls: number;
  firstSeen: string;
  lastSeen: string;
}

/** "just now", "5m ago", "2h ago", "3d ago"; "never" without a date. */
export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const d = now - t;
  if (d < 60_000) return "just now";
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  return `${Math.floor(d / 86_400_000)}d ago`;
}

/** "Claude Desktop", "Claude Desktop and ChatGPT", "A, B, C and 2 more". */
export function listNames(names: readonly string[], max = 3): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0]!;
  if (names.length <= max) {
    return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  }
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

/** The first-glance line of a key: which clients use it, and its last call. */
export function usedByLine(
  clients: readonly DetectedClient[] | undefined,
  lastCall: string | null | undefined,
  now = Date.now()
): string {
  const names = [...(clients ?? [])]
    .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen))
    .map((c) => c.name);
  if (names.length === 0) {
    return lastCall ? `Last call ${fmtAgo(lastCall, now)}` : "Not used yet";
  }
  return `Used by ${listNames(names)} · last call ${fmtAgo(lastCall, now)}`;
}
