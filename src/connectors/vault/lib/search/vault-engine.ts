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
 *
 * MSR-03: when search by meaning is on, the same changes reach the vector
 * index after the response (`afterWrite`), and its progressive indexing
 * (`VectorEngine.reindex`) catches up on anything missed.
 */
import { AsyncResource } from "node:async_hooks";
import { getContextKVStore } from "@/core/request-context";
import { runAfterResponse } from "@/core/after-response";
import { toMsg } from "@/core/error-utils";
import type { MoveOptions, VaultBackend, WriteOptions } from "../backend";
import { createLexicalEngine, type LexicalEngine } from "./lexical";
import {
  buildVectorIndex,
  readSemanticSettings,
  SemanticConfigError,
  vectorDailyBudget,
  vectorNamespace,
  type SemanticSettings,
} from "./semantic";
import { backendNoteSource, githubNoteSource, type NoteSource } from "./sources";
import { createVectorEngine, type VectorEngine } from "./vector";
import type { GithubVaultBackend } from "../github-backend";

function sourceFor(backend: VaultBackend): NoteSource {
  if (backend.kind !== "github") return backendNoteSource(backend);
  // MST-01: a GitHub backend built from the Memory → Storage setting runs its calls in its repository.
  const run = (backend as Partial<GithubVaultBackend>).run;
  return githubNoteSource(run ? (fn) => run(fn) : undefined);
}

/** The lexical engine over `backend`'s notes, stored in the request's tenant KV. */
export function searchEngineFor(backend: VaultBackend): LexicalEngine {
  return createLexicalEngine({ kv: getContextKVStore, source: () => sourceFor(backend) });
}

export type SemanticState =
  | { state: "off"; settings: SemanticSettings }
  | { state: "not-configured"; settings: SemanticSettings; problem: string }
  | { state: "on"; settings: SemanticSettings; engine: VectorEngine };

/**
 * MSR-03: the vector engine of `backend`'s notes when search by meaning is
 * on and its credentials are set. Never throws (a KV failure reads as off).
 */
export async function semanticFor(backend: VaultBackend): Promise<SemanticState> {
  let settings: SemanticSettings;
  try {
    settings = await readSemanticSettings(getContextKVStore());
  } catch {
    return { state: "off", settings: { enabled: false, provider: "upstash", acceptedAt: null } };
  }
  if (!settings.enabled) return { state: "off", settings };
  try {
    const index = buildVectorIndex(settings.provider);
    const engine = createVectorEngine({
      kv: getContextKVStore,
      index,
      namespace: vectorNamespace(),
      source: () => sourceFor(backend),
      dailyBudget: vectorDailyBudget(),
    });
    return { state: "on", settings, engine };
  } catch (err) {
    const problem = err instanceof SemanticConfigError ? err.message : toMsg(err);
    return { state: "not-configured", settings, problem };
  }
}

/**
 * After the response (never delays nor fails a write): apply a note change
 * to the vector index, when search by meaning is on.
 */
function afterWrite(
  backend: VaultBackend,
  fn: (e: VectorEngine) => Promise<void>,
  label: string
): void {
  // fire-and-forget OK: the vector index catches up on its own (progressive indexing) if this fails
  // Bound to the request's context: the tenant KV and the hydrated credentials.
  runAfterResponse(
    AsyncResource.bind(async () => {
      const s = await semanticFor(backend);
      if (s.state === "on") await fn(s.engine);
    }),
    label
  );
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
      afterWrite(
        inner,
        (v) => v.index({ path: r.path, sha: r.sha, content }),
        "vault.vector.write"
      );
      return r;
    },
    async delete(path: string, opts?: WriteOptions) {
      const r = await inner.delete(path, opts);
      await engine().remove(r.path);
      afterWrite(inner, (v) => v.remove(r.path), "vault.vector.delete");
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
      afterWrite(
        inner,
        async (v) => {
          // The lexical index stored the passages of `to` (same version): move reuses them.
          if (r.deleteError === undefined) await v.move(from, to);
          else {
            const f = await inner.read(to);
            await v.index({ path: to, sha: f.sha, content: f.content });
          }
        },
        "vault.vector.move"
      );
      return r;
    },
  };
  wrappers.set(inner, wrapped);
  return wrapped;
}
