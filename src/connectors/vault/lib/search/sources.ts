/**
 * MSR-01 / MSR-02: where the index reads the notes from.
 *
 *   - `list()` — every note of the vault with its version (git blob SHA):
 *     one KV read on the KV backend (its own note index), one Git Trees call
 *     on GitHub. Comparing these SHAs with the indexed ones is how the index
 *     notices notes changed outside Doggybrain (MSR-02).
 *   - `read()` — the content of a batch of notes. On GitHub, by blob SHA
 *     (`/git/blobs`), a few requests at a time; the batch stops early when
 *     the token's rate limit runs low, and says until when to pause.
 *
 * Every folder is indexed (Raw/ included, owner decision 30/11/2026): only
 * the file type is filtered (Markdown notes).
 */
import { isNotePath } from "../paths";
import { vaultReadBlob, vaultTree } from "../github";
import type { VaultBackend, VaultBackendKind, VaultFile } from "../backend";
import type { IndexDoc } from "./types";

export interface SourceEntry {
  path: string;
  sha: string;
}

export interface SourceReadResult {
  docs: IndexDoc[];
  /** Entries that could not be read (deleted meanwhile, too large, errors). */
  failed: string[];
  /** Entries not attempted because of the rate limit. */
  skipped: SourceEntry[];
  /** Rate limit reached: do not read again before this time (ms). */
  pausedUntil?: number | undefined;
}

export interface NoteSource {
  readonly kind: VaultBackendKind;
  list(): Promise<SourceEntry[]>;
  read(entries: readonly SourceEntry[]): Promise<SourceReadResult>;
  /** Notes read per batch by the reindex. */
  readonly batchSize: number;
}

/** Keep this many requests of the hourly GitHub quota for everything else. */
export const GITHUB_RATE_RESERVE = 200;
const GITHUB_CONCURRENCY = 6;
const KV_CONCURRENCY = 16;

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, i: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * `run` runs a GitHub call against the vault's repository (MST-01: the
 * Memory → Storage setting, or the environment).
 */
export function githubNoteSource(
  run: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn()
): NoteSource {
  return {
    kind: "github",
    batchSize: 60,
    async list() {
      const tree = await run(() => vaultTree());
      return tree
        .filter((f) => f.path.toLowerCase().endsWith(".md") && typeof f.sha === "string")
        .map((f) => ({ path: f.path, sha: f.sha! }));
    },
    async read(entries) {
      const docs: IndexDoc[] = [];
      const failed: string[] = [];
      const skipped: SourceEntry[] = [];
      let pausedUntil: number | undefined;
      let stop = false;
      await mapLimit(entries, GITHUB_CONCURRENCY, async (e) => {
        if (stop) {
          skipped.push(e);
          return;
        }
        try {
          const r = await run(() => vaultReadBlob(e.sha));
          docs.push({ path: e.path, sha: e.sha, content: r.content });
          if (r.rateRemaining !== null && r.rateRemaining < GITHUB_RATE_RESERVE) {
            stop = true;
            pausedUntil = r.rateReset ?? Date.now() + 60 * 60_000;
          }
        } catch {
          failed.push(e.path);
        }
      });
      return { docs, failed, skipped, ...(pausedUntil ? { pausedUntil } : {}) };
    },
  };
}

/**
 * Any backend through its own interface (the KV backend: one KV read per
 * note; Drive: `readMany`, one download per note by the ids of its tree).
 */
export function backendNoteSource(
  backend: VaultBackend & {
    readMany?: (paths: readonly string[]) => Promise<Array<VaultFile | Error>>;
  }
): NoteSource {
  return {
    kind: backend.kind,
    batchSize: backend.kind === "drive" ? 100 : 200,
    async list() {
      const tree = await backend.tree();
      return tree
        .filter((f) => isNotePath(f.path) && typeof f.sha === "string")
        .map((f) => ({ path: f.path, sha: f.sha! }));
    },
    async read(entries) {
      const docs: IndexDoc[] = [];
      const failed: string[] = [];
      if (backend.readMany) {
        const files = await backend.readMany(entries.map((e) => e.path));
        files.forEach((f, i) => {
          const e = entries[i]!;
          if (f instanceof Error) failed.push(e.path);
          else docs.push({ path: e.path, sha: f.sha, content: f.content });
        });
        return { docs, failed, skipped: [] };
      }
      await mapLimit(entries, KV_CONCURRENCY, async (e) => {
        try {
          const f = await backend.read(e.path);
          docs.push({ path: e.path, sha: f.sha, content: f.content });
        } catch {
          failed.push(e.path);
        }
      });
      return { docs, failed, skipped: [] };
    },
  };
}
