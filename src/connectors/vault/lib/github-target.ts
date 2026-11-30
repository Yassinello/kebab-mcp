/**
 * MST-01 / MST-02: which GitHub repository the vault functions of
 * `./github.ts` talk to.
 *
 * Without a target they use the environment (`GITHUB_PAT`, `GITHUB_REPO`,
 * `GITHUB_BRANCH`), exactly as before lot 2. A backend built from the
 * Memory → Storage setting runs each call inside `withGithubTarget(...)`:
 * its token, repository, branch and root folder (the notes may live in a
 * sub-folder of the repository).
 *
 * Kept in its own module so the tests that mock `./github` keep working.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface GithubTarget {
  pat: string;
  /** `owner/name`. */
  repo: string;
  branch: string;
  /** Folder of the repository that holds the notes, without slashes around ("" = root). */
  root: string;
}

const store = new AsyncLocalStorage<GithubTarget>();

export function withGithubTarget<T>(target: GithubTarget, fn: () => Promise<T>): Promise<T> {
  return store.run(target, fn);
}

export function currentGithubTarget(): GithubTarget | undefined {
  return store.getStore();
}

/** `Notes/` → `Notes`; refuses `..`, a leading `/` and repository plumbing. */
export function normalizeRoot(root: string): string {
  const r = root.trim().replace(/^\/+|\/+$/g, "");
  if (!r) return "";
  if (r.includes("..") || /\0/.test(r)) throw new Error("Invalid folder");
  const first = (r.split("/")[0] ?? "").toLowerCase();
  if (first === ".github" || first.startsWith(".git")) {
    throw new Error("The notes cannot live in the repository configuration folder");
  }
  return r;
}

/** A vault path → the repository path. */
export function toRepoPath(t: { root: string }, path: string): string {
  if (!t.root) return path;
  return path ? `${t.root}/${path}` : t.root;
}

/** A repository path → the vault path, or null when it is outside the root folder. */
export function fromRepoPath(t: { root: string }, repoPath: string): string | null {
  if (!t.root) return repoPath;
  return repoPath.startsWith(`${t.root}/`) ? repoPath.slice(t.root.length + 1) : null;
}
