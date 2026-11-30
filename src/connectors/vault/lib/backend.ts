/**
 * VLT-01 (Kebab House phase 2): the storage interface behind the 13 vault
 * tools, the `vault://` resources and `my_context` in vault mode.
 *
 * Three implementations:
 *   - `github` (VLT-02) — the original GitHub Contents/Trees/Commits code
 *     (`./github.ts`) behind this interface. Tool outputs are unchanged.
 *   - `kv` (VLT-03) — notes in the tenant-scoped KV store (Upstash or the
 *     filesystem KV), one key per note plus an index (`./kv-backend.ts`).
 *   - `drive` (Memory spec v2, lot 2) — Markdown files in a Google Drive
 *     folder, sub-folders as paths (`./drive-backend.ts`).
 *
 * Selection (VLT-04) lives in `./select.ts`.
 *
 * The interface is shaped by what the tools need, not by either storage:
 *   - `read` / `write` / `delete` / `move` — one note at a time. `write` and
 *     `delete` take an optional `expectedVersion` (the `sha` returned by
 *     `read`): GitHub enforces it server-side (409 on mismatch), the KV
 *     backend compares it with the stored note's version.
 *   - `list` — direct children of a folder; `tree` — every file under it.
 *   - `search`, `recent`, `stats`, `health`.
 *   - `linkCandidates` / `dueCandidates` — optional narrowing hints. A
 *     backend that keeps an index (KV) answers them so `vault_backlinks` and
 *     `vault_due` read a handful of notes instead of the whole vault; when
 *     absent (GitHub) the tools scan the tree exactly as before.
 */
import { createHash } from "node:crypto";
import { VaultNotFoundError } from "@/core/connector-errors";
import type { Provenance } from "./provenance";

export type VaultBackendKind = "github" | "kv" | "drive";

export interface VaultFile {
  path: string;
  name: string;
  /**
   * Version of the note: the git blob SHA on GitHub and KV, the MD5 of the
   * content on Drive (`md5Checksum`) — see `versionOf`.
   */
  sha: string;
  content: string;
  size: number;
}

export interface VaultListEntry {
  name: string;
  path: string;
  type: "file" | "dir";
  size: number;
}

export interface TreeFile {
  path: string;
  size: number;
  /** Version (see `VaultFile.sha`) when the backend knows it (import, index sync, copy). */
  sha?: string;
  /** Last change (ISO) when the backend knows it without another request (Drive). */
  mtime?: string;
}

export interface SearchResult {
  name: string;
  path: string;
  textMatches: string[];
  /** TRU-03: set when the backend already knows the note's provenance. */
  provenance?: Provenance;
}

export interface SearchOptions {
  folder?: string | undefined;
  limit: number;
  page: number;
}

export interface SearchOutcome {
  results: SearchResult[];
  totalCount: number;
  method: "github_search" | "tree_grep" | "kv_index" | "drive_search";
  /** KV only: the content scan stopped at its cap; more matches may exist. */
  truncated?: boolean;
}

export interface RecentNote {
  path: string;
  message: string;
  date: string;
  author: string;
}

export interface RecentOptions {
  folder?: string | undefined;
  since?: string | undefined;
}

export interface WriteOptions {
  /** Commit message (GitHub) or change note (KV, shown by vault_recent). */
  message?: string | undefined;
  /** Optimistic concurrency: the version (`sha`) the caller last read. */
  expectedVersion?: string | undefined;
}

export interface WriteResult {
  path: string;
  sha: string;
  created: boolean;
  /** KV only: soft-limit warning (vault above the recommended total size). */
  warning?: string;
}

export interface MoveOptions {
  message?: string | undefined;
  /** Replace the destination when a note already exists there (default: refuse). */
  overwrite?: boolean | undefined;
}

/** B2 (2026-11 audit): vault_move never replaces an existing note silently. */
export function destinationExistsError(to: string): Error {
  return new Error(
    `A note already exists at ${to}. Choose another destination, or move again with ` +
      `overwrite: true to replace it.`
  );
}

export interface MoveResult {
  from: string;
  to: string;
  /** Set when the note was copied but the original could not be removed. */
  deleteError?: string;
}

export interface VaultStats {
  totalNotes: number;
  totalSize: number;
  folderCounts: Record<string, number>;
  /** KV only: soft-limit warning. */
  warning?: string;
}

export interface VaultHealth {
  ok: boolean;
  backend: VaultBackendKind;
  message: string;
  details?: Record<string, unknown>;
}

export interface VaultBackend {
  readonly kind: VaultBackendKind;
  read(path: string): Promise<VaultFile>;
  write(path: string, content: string, opts?: WriteOptions): Promise<WriteResult>;
  delete(path: string, opts?: WriteOptions): Promise<{ path: string }>;
  move(from: string, to: string, opts?: MoveOptions): Promise<MoveResult>;
  list(folder?: string): Promise<VaultListEntry[]>;
  tree(folder?: string): Promise<TreeFile[]>;
  search(query: string, opts: SearchOptions): Promise<SearchOutcome>;
  recent(limit: number, opts?: RecentOptions): Promise<RecentNote[]>;
  stats(folder?: string): Promise<VaultStats>;
  health(): Promise<VaultHealth>;
  /** Paths of notes that may link to `path` (superset). Absent → scan the tree. */
  linkCandidates?(path: string): Promise<string[]>;
  /** Paths of notes under `folder` that declare `resurface`. Absent → scan the tree. */
  dueCandidates?(folder?: string): Promise<string[]>;
}

/**
 * MST-03: a backend that knows when a note last changed (ISO, null when
 * unknown) — which copy of a conflict is newer. Kept out of `VaultBackend`:
 * only the copy between storages uses it, on the raw backends.
 */
export interface DatedVaultBackend extends VaultBackend {
  modifiedAt?(path: string): Promise<string | null>;
}

/**
 * The version a backend gives to `content`: the git blob SHA (`git
 * hash-object`) on GitHub and KV, the MD5 of the bytes on Drive. Lets two
 * storages be compared without reading both (MST-03).
 */
export function versionOf(kind: VaultBackendKind, content: string): string {
  const buf = Buffer.from(content, "utf8");
  if (kind === "drive") return createHash("md5").update(buf).digest("hex");
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

/** Two backends name versions the same way (same content → same `sha`). */
export function sameVersionScheme(a: VaultBackendKind, b: VaultBackendKind): boolean {
  return (a === "drive") === (b === "drive");
}

/**
 * Notes per folder, total size — the `vault_stats` computation, shared by
 * both backends so the numbers mean the same thing. Only `.md` files count.
 */
export function computeStats(tree: TreeFile[]): VaultStats {
  const folderCounts: Record<string, number> = {};
  let totalNotes = 0;
  let totalSize = 0;
  for (const file of tree) {
    if (!file.path.endsWith(".md")) continue;
    totalNotes++;
    totalSize += file.size || 0;
    const folder = file.path.includes("/") ? file.path.split("/").slice(0, -1).join("/") : "(root)";
    folderCounts[folder] = (folderCounts[folder] || 0) + 1;
  }
  return { totalNotes, totalSize, folderCounts };
}

/**
 * Read the first of `paths` that exists (B1: a path given without `.md` may
 * name a note stored with it, or a legacy note stored without it). Rethrows
 * the first "not found" when none exists, and any other error at once.
 */
export async function readFirstExisting(vault: VaultBackend, paths: string[]): Promise<VaultFile> {
  let firstMissing: unknown = null;
  for (const p of paths) {
    try {
      return await vault.read(p);
    } catch (err) {
      if (!(err instanceof VaultNotFoundError)) throw err;
      firstMissing ??= err;
    }
  }
  throw firstMissing ?? new VaultNotFoundError(paths[0] ?? "");
}
