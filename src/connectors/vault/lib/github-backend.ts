/**
 * VLT-02 (Kebab House phase 2): the GitHub backend — the original GitHub
 * Contents/Trees/Commits code (`./github.ts`, unchanged) behind the
 * `VaultBackend` interface. Every method delegates to the same function the
 * tools used to call, with the same arguments, so tool outputs and GitHub
 * API traffic are identical to the pre-interface code.
 *
 * MST-01 / MST-02: `createGithubVaultBackend(target)` builds the same
 * backend for the repository chosen in Memory → Storage (its token, branch
 * and root folder): every call runs inside `withGithubTarget`. Without a
 * target (`githubVaultBackend`) the functions read the environment.
 */
import { toMsg } from "@/core/error-utils";
import {
  checkVaultHealth,
  vaultDelete,
  vaultLastModified,
  vaultList,
  vaultRead,
  vaultRecentCommits,
  vaultSearch,
  vaultTree,
  vaultWrite,
} from "./github";
import { withGithubTarget, type GithubTarget } from "./github-target";
import { VaultNotFoundError } from "@/core/connector-errors";
import { computeStats, destinationExistsError, type DatedVaultBackend } from "./backend";

export interface GithubVaultBackend extends DatedVaultBackend {
  readonly kind: "github";
  /** Run `fn` against this backend's repository (the index reads blobs through it). */
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export function createGithubVaultBackend(target?: () => GithubTarget): GithubVaultBackend {
  const run = <T>(fn: () => Promise<T>): Promise<T> =>
    target ? withGithubTarget(target(), fn) : fn();

  return {
    kind: "github",
    run,

    read: (path) => run(() => vaultRead(path)),

    write: (path, content, opts) =>
      run(() => vaultWrite(path, content, opts?.message, opts?.expectedVersion)),

    delete: (path, opts) => run(() => vaultDelete(path, opts?.message, opts?.expectedVersion)),

    move: (from, to, opts) =>
      run(async () => {
        if (from === to) throw new Error("Source and destination are the same path");
        // Read (content + SHA), write the copy, delete the original with the
        // known SHA (saves one GET).
        const source = await vaultRead(from);
        // B2 (2026-11 audit): refuse to replace an existing destination unless
        // asked. The destination SHA found here is reused by the write.
        let destSha: string | undefined;
        try {
          destSha = (await vaultRead(to)).sha;
        } catch (error) {
          if (!(error instanceof VaultNotFoundError)) throw error;
        }
        if (destSha && !opts?.overwrite) throw destinationExistsError(to);
        await vaultWrite(to, source.content, opts?.message, destSha);
        try {
          await vaultDelete(from, opts?.message, source.sha);
        } catch (error) {
          return { from, to, deleteError: toMsg(error) };
        }
        return { from, to };
      }),

    list: (folder) => run(() => vaultList(folder)),

    tree: (folder) => run(() => vaultTree(folder)),

    search: (query, opts) => run(() => vaultSearch(query, opts.folder, opts.limit, opts.page)),

    recent: (limit, opts) => run(() => vaultRecentCommits(limit, opts?.folder, opts?.since)),

    async stats(folder) {
      return computeStats(await run(() => vaultTree(folder)));
    },

    modifiedAt: (path) => run(() => vaultLastModified(path)),

    async health() {
      let h: Awaited<ReturnType<typeof checkVaultHealth>>;
      try {
        h = await run(() => checkVaultHealth());
      } catch (error) {
        return { ok: false, backend: "github", message: toMsg(error) };
      }
      return {
        ok: h.ok,
        backend: "github",
        message: h.ok ? "GitHub repository reachable" : `GitHub API error ${h.error ?? ""}`.trim(),
        details: { patValid: h.patValid, repoAccessible: h.repoAccessible, rateLimit: h.rateLimit },
      };
    },
  };
}

/** The GitHub vault of the environment (`GITHUB_PAT`, `GITHUB_REPO`). */
export const githubVaultBackend: GithubVaultBackend = createGithubVaultBackend();
