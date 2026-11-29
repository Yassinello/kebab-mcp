/**
 * MEM-02..04 — the memory notes in the vault, through any `VaultBackend`.
 *
 * The tools hand in the CALLER's vault (src/connectors/vault/lib/scoped.ts),
 * so the device's read and write folders apply to `Memory/` like to any
 * other folder. The proposal handler (an accepted `fact` proposal) hands in
 * the owner's unscoped vault.
 *
 * Every write is a read-modify-write with the version just read
 * (`expectedVersion`): a note changed in between is never overwritten.
 */
import { VaultNotFoundError } from "@/core/connector-errors";
import { toMsg } from "@/core/error-utils";
import type { VaultBackend } from "@/connectors/vault/lib/backend";
import {
  MEMORY_FOLDER,
  parseMemoryNote,
  sameSubject,
  subjectPath,
  type MemoryFact,
} from "./format";
import type { MemorySource } from "./recall";

/** Notes read by one recall at most (a larger Memory/ is narrowed by the vault search first). */
export const MAX_NOTES_SCANNED = 400;
const READ_CONCURRENCY = 8;

export interface LoadedNote extends MemorySource {
  sha: string;
}

export function isNotFound(err: unknown): boolean {
  return err instanceof VaultNotFoundError || /not found|404/i.test(toMsg(err));
}

async function readAll(vault: VaultBackend, paths: readonly string[]): Promise<LoadedNote[]> {
  const out: LoadedNote[] = [];
  for (let i = 0; i < paths.length; i += READ_CONCURRENCY) {
    const batch = paths.slice(i, i + READ_CONCURRENCY);
    const files = await Promise.all(
      batch.map(async (p) => {
        try {
          const f = await vault.read(p);
          return { path: f.path || p, content: f.content, sha: f.sha };
        } catch (err) {
          if (isNotFound(err)) return null;
          throw err;
        }
      })
    );
    for (const f of files) if (f) out.push(f);
  }
  return out;
}

/** Markdown notes under Memory/, path order. */
export async function memoryNotePaths(vault: VaultBackend): Promise<string[]> {
  const tree = await vault.tree(MEMORY_FOLDER);
  return tree
    .map((t) => t.path)
    .filter((p) => p.startsWith(MEMORY_FOLDER) && p.toLowerCase().endsWith(".md"))
    .sort();
}

/**
 * The notes a recall looks at: all of Memory/ when it is small enough;
 * otherwise the notes the vault search finds for the query (or subject)
 * inside Memory/, up to the cap.
 */
export async function loadMemoryNotes(
  vault: VaultBackend,
  hint?: string
): Promise<{ notes: LoadedNote[]; truncated: boolean }> {
  const paths = await memoryNotePaths(vault);
  if (paths.length <= MAX_NOTES_SCANNED)
    return { notes: await readAll(vault, paths), truncated: false };
  if (hint && hint.trim()) {
    const found = await vault.search(hint, {
      folder: MEMORY_FOLDER,
      limit: MAX_NOTES_SCANNED,
      page: 1,
    });
    const hits = found.results.map((r) => r.path).filter((p) => p.startsWith(MEMORY_FOLDER));
    return { notes: await readAll(vault, hits.slice(0, MAX_NOTES_SCANNED)), truncated: true };
  }
  return { notes: await readAll(vault, paths.slice(-MAX_NOTES_SCANNED)), truncated: true };
}

/**
 * The note of a subject: `Memory/<slug>.md`, else a note of Memory/ whose
 * title is the same subject. `file: null` when the subject is new (the
 * path is then where its note will be created).
 */
export async function findSubjectNote(
  vault: VaultBackend,
  subject: string
): Promise<{ path: string; file: LoadedNote | null }> {
  const path = subjectPath(subject);
  if (!path) throw new Error("The subject needs at least one letter or digit.");
  try {
    const f = await vault.read(path);
    return { path, file: { path, content: f.content, sha: f.sha } };
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  // A note named otherwise (hand-made) whose title is this subject.
  const paths = await memoryNotePaths(vault);
  if (paths.length <= MAX_NOTES_SCANNED) {
    for (const n of await readAll(vault, paths)) {
      const title = parseMemoryNote(n.content).title;
      if (title && sameSubject(title, subject)) return { path: n.path, file: n };
    }
  }
  return { path, file: null };
}

/** Where a fact id lives: the first note of Memory/ that has it. */
export async function findFact(
  vault: VaultBackend,
  id: string
): Promise<{ note: LoadedNote; fact: MemoryFact } | null> {
  const paths = await memoryNotePaths(vault);
  for (let i = 0; i < paths.length; i += READ_CONCURRENCY * 4) {
    const notes = await readAll(vault, paths.slice(i, i + READ_CONCURRENCY * 4));
    for (const note of notes) {
      const fact = parseMemoryNote(note.content).facts.find((f) => f.id === id);
      if (fact) return { note, fact };
    }
  }
  return null;
}

/** Today, UTC, as YYYY-MM-DD. */
export function today(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}
