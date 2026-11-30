/**
 * MSR-01 / MSR-02: the search engine of the current vault, and the backend
 * wrapper that keeps it in sync with every write made through Doggybrain.
 *
 * `withSearchIndex(backend)` is what `getVaultBackend()` returns: after a
 * successful `write`, `delete` or `move` (the tools, `vault_append`,
 * `save_article`, the memory connector, the dashboard all go through it)
 * the note is re-indexed, removed or renamed in the index. An index failure
 * never fails the write: it is logged and the next search syncs early.
 * Notes changed elsewhere (Obsidian → GitHub, a KV import or restore) are
 * caught by the SHA comparison of `LexicalEngine.sync` (at most hourly,
 * started by a search).
 */
import { getContextKVStore } from "@/core/request-context";
import type { MoveOptions, VaultBackend, WriteOptions } from "../backend";
import { createLexicalEngine, type LexicalEngine } from "./lexical";
import { backendNoteSource, githubNoteSource, type NoteSource } from "./sources";

function sourceFor(backend: VaultBackend): NoteSource {
  return backend.kind === "github" ? githubNoteSource() : backendNoteSource(backend);
}

/** The lexical engine over `backend`'s notes, stored in the request's tenant KV. */
export function searchEngineFor(backend: VaultBackend): LexicalEngine {
  return createLexicalEngine({ kv: getContextKVStore, source: () => sourceFor(backend) });
}

/** One wrapper per backend, so `getVaultBackend()` keeps returning the same object. */
const wrappers = new WeakMap<VaultBackend, VaultBackend>();

/**
 * `inner` with index maintenance on write, delete and move. Every other
 * property (reads, listings, and backend-specific extras such as the KV
 * backend's `verifyIndex`) is `inner`'s own.
 */
export function withSearchIndex<T extends VaultBackend>(inner: T): T {
  const cached = wrappers.get(inner);
  if (cached) return cached as T;
  const engine = () => searchEngineFor(inner);
  // Delegate every other member at call time (a test spying on the backend still sees the calls).
  const delegated: Record<string, unknown> = {};
  const source = inner as unknown as Record<string, unknown>;
  for (const key of Object.keys(inner)) {
    const v = source[key];
    delegated[key] =
      typeof v === "function"
        ? (...args: unknown[]) => (source[key] as (...a: unknown[]) => unknown)(...args)
        : v;
  }
  const wrapped: T = {
    ...(delegated as T),
    async write(path: string, content: string, opts?: WriteOptions) {
      const r = await inner.write(path, content, opts);
      await engine().index({ path: r.path, sha: r.sha, content });
      return r;
    },
    async delete(path: string, opts?: WriteOptions) {
      const r = await inner.delete(path, opts);
      await engine().remove(r.path);
      return r;
    },
    async move(from: string, to: string, opts?: MoveOptions) {
      const r = await inner.move(from, to, opts);
      const e = engine();
      // The original stays when its delete failed: keep it indexed too.
      const outcome = r.deleteError === undefined ? await e.move(from, to) : "absent";
      if (outcome === "absent") {
        if (r.deleteError === undefined) await e.remove(from);
        try {
          const f = await inner.read(to);
          await e.index({ path: to, sha: f.sha, content: f.content });
        } catch {
          await e.markStale().catch(() => undefined);
        }
      }
      return r;
    },
  };
  wrappers.set(inner, wrapped);
  return wrapped;
}
