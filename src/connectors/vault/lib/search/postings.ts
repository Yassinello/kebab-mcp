/**
 * MSR-01: compact posting lists for the KV.
 *
 * A posting list is the passages holding a term, as (passage id, term
 * frequency) pairs sorted by passage id. It is stored as a string:
 * gaps between ids in base 36, a `:tf` suffix only when tf > 1, entries
 * separated by commas — "0,3:2,1z" = passages 0 (tf 1), 3 (tf 2), 74 (tf 1).
 * About 3 bytes per posting, against ~12 for a JSON array of numbers.
 */

export function encodePostings(pairs: readonly number[]): string {
  // `pairs` = [pid, tf, pid, tf, ...] sorted by pid.
  const parts: string[] = [];
  let prev = 0;
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const pid = pairs[i]!;
    const tf = pairs[i + 1]!;
    const gap = pid - prev;
    prev = pid;
    parts.push(tf > 1 ? `${gap.toString(36)}:${tf.toString(36)}` : gap.toString(36));
  }
  return parts.join(",");
}

/** Decode into a flat [pid, tf, ...] array. */
export function decodePostings(encoded: string | undefined): number[] {
  if (!encoded) return [];
  const out: number[] = [];
  let pid = 0;
  for (const part of encoded.split(",")) {
    const colon = part.indexOf(":");
    if (colon === -1) {
      pid += parseInt(part, 36);
      out.push(pid, 1);
    } else {
      pid += parseInt(part.slice(0, colon), 36);
      out.push(pid, parseInt(part.slice(colon + 1), 36));
    }
  }
  return out;
}

/** FNV-1a 32-bit hash of a term → its shard. */
export function shardOf(term: string, shards: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < term.length; i++) {
    h ^= term.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % shards;
}
