/**
 * Memory spec v2, lot 2 (MST-02): the vault in a Google Drive folder.
 *
 * - Notes are plain Markdown files in the chosen folder; sub-folders are
 *   path segments (`Projects/acme.md` = folder `Projects`, file `acme.md`).
 *   Obsidian can open the same folder through Google Drive for desktop.
 * - Version (`sha`): Drive's `md5Checksum` of the file — computed by Drive
 *   for every uploaded file, and equal to the MD5 of the note's bytes, so
 *   the search index compares versions without reading the notes (MSR-02)
 *   and a copy between storages can compare contents (`versionOf`).
 * - Optimistic concurrency: a write or delete that carries
 *   `expectedVersion` first reads the file's current `md5Checksum` and
 *   refuses with `VaultConflictError` when it moved (Drive v3 has no
 *   conditional update; the window is the few milliseconds between the
 *   check and the upload).
 * - Delete moves the file to the Drive trash (restorable for 30 days).
 * - Move is a rename and/or a change of parent folder: the file keeps its
 *   id, history and version.
 * - Listing: one Drive query per folder; the whole tree is kept in memory
 *   for a few seconds per instance (writes update it), so a search sync, a
 *   reindex or a copy does not walk the folders twice.
 * - Search delegates to the vault index (`./search/`); `search()` itself is
 *   only the fallback while the index is built: Drive's full-text search
 *   restricted to the folder's files.
 * - Rate limits: retries with backoff in `./drive-api.ts`; reads run a few
 *   at a time.
 *
 * Doggybrain only touches the chosen folder and what is inside it: every
 * request names a file found under that folder (or the folder itself).
 */
import { VaultConflictError, VaultNotFoundError } from "@/core/connector-errors";
import { listAccounts } from "@/core/connector-accounts";
import { evictGoogleTokenCache, getGoogleAccessToken } from "@/connectors/google/lib/google-auth";
import { toMsg } from "@/core/error-utils";
import {
  computeStats,
  destinationExistsError,
  versionOf,
  type RecentNote,
  type SearchResult,
  type DatedVaultBackend,
  type TreeFile,
  type VaultFile,
  type VaultListEntry,
} from "./backend";
import {
  baseName,
  isUnderFolder,
  normalizeFolder,
  validateVaultPath,
  validateVaultWritePath,
} from "./paths";
import { queryTerms, scoreNote, searchable } from "./search-rank";
import {
  createDriveClient,
  DRIVE_API,
  DRIVE_UPLOAD,
  DriveApiError,
  driveQuoted,
  FILE_FIELDS,
  FOLDER_MIME,
  multipartBody,
  type DriveClient,
  type DriveFileMeta,
} from "./drive-api";

export interface DriveVaultConfig {
  /** Google connector account slug. */
  account: string;
  folderId: string;
  folderName?: string | undefined;
}

export interface DriveVaultDeps {
  config: () => DriveVaultConfig;
  /** Access token for the account (default: the Google connector account's refresh token). */
  token?: (force?: boolean) => Promise<string>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** How long the in-memory tree stays fresh (ms). */
  treeTtlMs?: number;
  now?: () => number;
}

export interface DriveVaultBackend extends DatedVaultBackend {
  readonly kind: "drive";
  /** Read several notes, by the ids of the cached tree (one request per note). */
  readMany(paths: readonly string[]): Promise<Array<VaultFile | Error>>;
  /** The folder's name and what the token may do there (Memory → Storage, "Test access"). */
  check(): Promise<DriveCheck>;
}

export interface DriveCheck {
  ok: boolean;
  folderName: string | null;
  canWrite: boolean;
  message: string;
}

interface CachedTree {
  at: number;
  files: Map<string, DriveFileMeta>;
  folders: Map<string, string>;
}

const READ_CONCURRENCY = 4;
const WALK_CONCURRENCY = 4;
const MAX_FILES = 20_000;

/** Access token for a Google connector account (refresh token → access token). */
export async function googleAccountToken(account: string, force = false): Promise<string> {
  const accounts = await listAccounts("google");
  const a = accounts.find((x) => x.slug === account) ?? (account ? undefined : accounts[0]);
  if (!a) {
    throw new DriveApiError(
      `The Google account "${account}" is not connected any more. Connect it again in Connectors → Google Workspace.`,
      401,
      "no_account"
    );
  }
  if (force) await evictGoogleTokenCache(a.slug);
  return getGoogleAccessToken({ tokens: a.tokens, slug: a.slug });
}

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    })
  );
  return out;
}

export function createDriveVaultBackend(deps: DriveVaultDeps): DriveVaultBackend {
  const now = deps.now ?? Date.now;
  const ttl = deps.treeTtlMs ?? 15_000;
  const client: DriveClient = createDriveClient({
    token: deps.token ?? ((force) => googleAccountToken(deps.config().account, force)),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  /** Folder path → id (stable; dropped when a lookup finds a folder gone). */
  const folderIds = new Map<string, string>();
  let tree: CachedTree | null = null;
  let treeFor = "";

  const rootId = () => deps.config().folderId;

  function freshTree(): CachedTree | null {
    if (treeFor !== rootId()) {
      tree = null;
      folderIds.clear();
      treeFor = rootId();
    }
    return tree && now() - tree.at < ttl ? tree : null;
  }

  async function listChildren(parentId: string, foldersOnly = false): Promise<DriveFileMeta[]> {
    const out: DriveFileMeta[] = [];
    let pageToken: string | undefined;
    const q =
      `${driveQuoted(parentId)} in parents and trashed = false` +
      (foldersOnly ? ` and mimeType = ${driveQuoted(FOLDER_MIME)}` : "");
    do {
      const url =
        `${DRIVE_API}/files?q=${encodeURIComponent(q)}&pageSize=1000` +
        `&fields=${encodeURIComponent(`nextPageToken,files(${FILE_FIELDS})`)}` +
        `&supportsAllDrives=true&includeItemsFromAllDrives=true` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
      const page = await client.json<{ nextPageToken?: string; files?: DriveFileMeta[] }>(url);
      out.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  /** Every file under the root folder (cached briefly). */
  async function walk(): Promise<CachedTree> {
    const cached = freshTree();
    if (cached) return cached;
    const files = new Map<string, DriveFileMeta>();
    const folders = new Map<string, string>([["", rootId()]]);
    let level: Array<[string, string]> = [["", rootId()]];
    while (level.length > 0) {
      const next: Array<[string, string]> = [];
      const listed = await mapLimit(level, WALK_CONCURRENCY, async ([path, id]) => ({
        path,
        children: await listChildren(id),
      }));
      for (const { path, children } of listed) {
        for (const c of children) {
          const childPath = path ? `${path}/${c.name}` : c.name;
          if (c.mimeType === FOLDER_MIME) {
            if (!folders.has(childPath)) {
              folders.set(childPath, c.id);
              next.push([childPath, c.id]);
            }
          } else if (c.mimeType.startsWith("application/vnd.google-apps.")) {
            // Google Docs, Sheets…: not notes (no file content to read).
            continue;
          } else {
            // Two files with the same name in one folder: the newest wins.
            const prev = files.get(childPath);
            if (!prev || (c.modifiedTime ?? "") > (prev.modifiedTime ?? "")) {
              files.set(childPath, c);
            }
          }
        }
      }
      if (files.size > MAX_FILES) {
        throw new Error(`The Google Drive folder holds more than ${MAX_FILES} files.`);
      }
      level = next;
    }
    for (const [p, id] of folders) folderIds.set(p, id);
    tree = { at: now(), files, folders };
    return tree;
  }

  /** Id of the folder at `path` ("" = root); null when missing and not created. */
  async function folderId(path: string, create: boolean): Promise<string | null> {
    freshTree();
    if (path === "") return rootId();
    const known = folderIds.get(path);
    if (known) return known;
    const parentPath = dirOf(path);
    const parent = await folderId(parentPath, create);
    if (!parent) return null;
    const name = baseName(path);
    const q =
      `${driveQuoted(parent)} in parents and trashed = false and ` +
      `mimeType = ${driveQuoted(FOLDER_MIME)} and name = ${driveQuoted(name)}`;
    const found = await client.json<{ files?: DriveFileMeta[] }>(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=10` +
        `&supportsAllDrives=true&includeItemsFromAllDrives=true`
    );
    let id = found.files?.[0]?.id ?? null;
    if (!id && create) {
      const made = await client.json<DriveFileMeta>(
        `${DRIVE_API}/files?fields=id,name&supportsAllDrives=true`,
        {
          method: "POST",
          contentType: "application/json",
          body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }),
        }
      );
      id = made.id;
      if (tree) tree.folders.set(path, id);
    }
    if (id) folderIds.set(path, id);
    return id;
  }

  /**
   * The file at `path`: from the cached tree, or (`fresh`, or no cached
   * tree) a name lookup in its folder — writes, deletes and moves always
   * look it up, so a version check never compares with a stale MD5.
   */
  async function findFile(path: string, fresh = false): Promise<DriveFileMeta | null> {
    const cached = freshTree();
    if (cached && !fresh) return cached.files.get(path) ?? null;
    const dir = await folderId(dirOf(path), false);
    if (!dir) return null;
    const q =
      `${driveQuoted(dir)} in parents and trashed = false and ` +
      `mimeType != ${driveQuoted(FOLDER_MIME)} and name = ${driveQuoted(baseName(path))}`;
    const found = await client.json<{ files?: DriveFileMeta[] }>(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime%20desc&pageSize=10` +
        `&fields=${encodeURIComponent(`files(${FILE_FIELDS})`)}` +
        `&supportsAllDrives=true&includeItemsFromAllDrives=true`
    );
    return found.files?.[0] ?? null;
  }

  async function download(
    meta: DriveFileMeta,
    path: string,
    fromCache: boolean
  ): Promise<VaultFile> {
    let content: string;
    try {
      content = await client.text(
        `${DRIVE_API}/files/${encodeURIComponent(meta.id)}?alt=media&supportsAllDrives=true`
      );
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 404) {
        tree = null;
        throw new VaultNotFoundError(path);
      }
      throw err;
    }
    let sha = meta.md5Checksum ?? versionOf("drive", content);
    if (fromCache && meta.md5Checksum && versionOf("drive", content) !== meta.md5Checksum) {
      // The cached metadata may be older than the content: ask Drive.
      const latest = await client.json<DriveFileMeta>(
        `${DRIVE_API}/files/${encodeURIComponent(meta.id)}?fields=id,md5Checksum&supportsAllDrives=true`
      );
      sha = latest.md5Checksum ?? versionOf("drive", content);
    }
    return {
      path,
      name: baseName(path),
      sha,
      content,
      size: Buffer.byteLength(content, "utf8"),
    };
  }

  function remember(path: string, meta: DriveFileMeta | null): void {
    if (!tree) return;
    if (meta) tree.files.set(path, meta);
    else tree.files.delete(path);
  }

  function checkExpected(path: string, meta: DriveFileMeta | null, expected?: string): void {
    if (!expected) return;
    if (!meta || meta.md5Checksum !== expected) throw new VaultConflictError(path);
  }

  async function trash(meta: DriveFileMeta): Promise<void> {
    await client.json(
      `${DRIVE_API}/files/${encodeURIComponent(meta.id)}?fields=id&supportsAllDrives=true`,
      { method: "PATCH", contentType: "application/json", body: JSON.stringify({ trashed: true }) }
    );
  }

  const fileFields = encodeURIComponent(FILE_FIELDS);

  const backend: DriveVaultBackend = {
    kind: "drive",

    async read(path) {
      validateVaultPath(path);
      const cached = freshTree() !== null;
      const meta = await findFile(path);
      if (!meta) throw new VaultNotFoundError(path);
      return download(meta, path, cached);
    },

    async readMany(paths) {
      const t = await walk();
      return mapLimit(paths, READ_CONCURRENCY, async (p): Promise<VaultFile | Error> => {
        try {
          const meta = t.files.get(p) ?? (await findFile(p, true));
          if (!meta) return new VaultNotFoundError(p);
          return await download(meta, p, true);
        } catch (err) {
          return err instanceof Error ? err : new Error(toMsg(err));
        }
      });
    },

    async write(path, content, opts) {
      validateVaultWritePath(path);
      const existing = await findFile(path, true);
      checkExpected(path, existing, opts?.expectedVersion);
      let meta: DriveFileMeta;
      if (existing) {
        meta = await client.json<DriveFileMeta>(
          `${DRIVE_UPLOAD}/files/${encodeURIComponent(existing.id)}?uploadType=media` +
            `&fields=${fileFields}&supportsAllDrives=true`,
          { method: "PATCH", contentType: "text/markdown; charset=UTF-8", body: content }
        );
      } else {
        const parent = await folderId(dirOf(path), true);
        const { body, contentType } = multipartBody(
          { name: baseName(path), parents: [parent], mimeType: "text/markdown" },
          content
        );
        meta = await client.json<DriveFileMeta>(
          `${DRIVE_UPLOAD}/files?uploadType=multipart&fields=${fileFields}&supportsAllDrives=true`,
          { method: "POST", contentType, body }
        );
      }
      remember(path, meta);
      return {
        path,
        sha: meta.md5Checksum ?? versionOf("drive", content),
        created: !existing,
      };
    },

    async delete(path, opts) {
      validateVaultWritePath(path);
      const meta = await findFile(path, true);
      if (!meta) throw new VaultNotFoundError(path);
      checkExpected(path, meta, opts?.expectedVersion);
      await trash(meta);
      remember(path, null);
      return { path };
    },

    async move(from, to, opts) {
      validateVaultWritePath(from);
      validateVaultWritePath(to);
      if (from === to) throw new Error("Source and destination are the same path");
      const source = await findFile(from, true);
      if (!source) throw new VaultNotFoundError(from);
      const dest = await findFile(to, true);
      if (dest && !opts?.overwrite) throw destinationExistsError(to);
      if (dest) {
        await trash(dest);
        remember(to, null);
      }
      const fromDir = await folderId(dirOf(from), false);
      const toDir = await folderId(dirOf(to), true);
      let url = `${DRIVE_API}/files/${encodeURIComponent(source.id)}?fields=${fileFields}&supportsAllDrives=true`;
      if (fromDir && toDir && fromDir !== toDir) {
        url += `&addParents=${encodeURIComponent(toDir)}&removeParents=${encodeURIComponent(fromDir)}`;
      }
      const meta = await client.json<DriveFileMeta>(url, {
        method: "PATCH",
        contentType: "application/json",
        body: JSON.stringify({ name: baseName(to) }),
      });
      remember(from, null);
      remember(to, meta);
      return { from, to };
    },

    async list(folder) {
      if (folder) validateVaultPath(folder);
      const f = normalizeFolder(folder);
      const id = await folderId(f, false);
      if (!id) {
        if (f && (await findFile(f))) throw new Error(`Path is a file, not a directory: ${folder}`);
        throw new VaultNotFoundError(f || "/");
      }
      const children = await listChildren(id);
      const out: VaultListEntry[] = [];
      const seen = new Set<string>();
      for (const c of children) {
        if (seen.has(c.name)) continue;
        const isDir = c.mimeType === FOLDER_MIME;
        if (!isDir && c.mimeType.startsWith("application/vnd.google-apps.")) continue;
        seen.add(c.name);
        out.push({
          name: c.name,
          path: f ? `${f}/${c.name}` : c.name,
          type: isDir ? "dir" : "file",
          size: isDir ? 0 : Number(c.size ?? 0) || 0,
        });
      }
      return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },

    async tree(folder) {
      if (folder) validateVaultPath(folder);
      const f = normalizeFolder(folder);
      const t = await walk();
      const out: TreeFile[] = [];
      for (const [path, m] of t.files) {
        if (!isUnderFolder(path, f)) continue;
        out.push({
          path,
          size: Number(m.size ?? 0) || 0,
          ...(m.md5Checksum ? { sha: m.md5Checksum } : {}),
          ...(m.modifiedTime ? { mtime: m.modifiedTime } : {}),
        });
      }
      return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    },

    async search(query, opts) {
      if (opts.folder) validateVaultPath(opts.folder);
      const terms = queryTerms(query);
      if (terms.length === 0) throw new Error("Search query is empty");
      const t = await walk();
      const byId = new Map<string, string>();
      for (const [p, m] of t.files) byId.set(m.id, p);
      const clause = terms
        .slice(0, 8)
        .map((q) => `fullText contains ${driveQuoted(q.term)}`)
        .join(" or ");
      const q = `(${clause}) and trashed = false and mimeType != ${driveQuoted(FOLDER_MIME)}`;
      const found = await client.json<{ files?: DriveFileMeta[] }>(
        `${DRIVE_API}/files?q=${encodeURIComponent(q)}&pageSize=200&fields=files(id,name)` +
          `&supportsAllDrives=true&includeItemsFromAllDrives=true`
      );
      const f = normalizeFolder(opts.folder);
      const hits: Array<{ r: SearchResult; score: number }> = [];
      const seen = new Set<string>();
      for (const file of found.files ?? []) {
        const path = byId.get(file.id);
        if (!path || seen.has(path) || !isUnderFolder(path, f)) continue;
        seen.add(path);
        const s = scoreNote(terms, searchable(path.replace(/\.md$/, "")), null);
        hits.push({
          score: s.score,
          r: { name: baseName(path), path, textMatches: ["Matched by Google Drive search"] },
        });
      }
      // Notes whose name matches, even when Drive's text search missed them.
      for (const path of t.files.keys()) {
        if (seen.has(path) || !isUnderFolder(path, f)) continue;
        const s = scoreNote(terms, searchable(path.replace(/\.md$/, "")), null);
        if (s.score > 0) {
          seen.add(path);
          hits.push({
            score: s.score,
            r: { name: baseName(path), path, textMatches: ["Filename match"] },
          });
        }
      }
      hits.sort((a, b) => b.score - a.score);
      const all = hits.map((h) => h.r);
      const offset = (opts.page - 1) * opts.limit;
      return {
        results: all.slice(offset, offset + opts.limit),
        totalCount: all.length,
        method: "drive_search",
      };
    },

    async recent(limit, opts) {
      if (opts?.folder) validateVaultPath(opts.folder);
      let since: string | undefined;
      if (opts?.since) {
        const raw = opts.since.includes("T") ? opts.since : `${opts.since}T00:00:00Z`;
        const ms = Date.parse(raw);
        if (Number.isNaN(ms)) throw new Error(`Invalid 'since' date: ${opts.since}`);
        since = new Date(ms).toISOString();
      }
      const f = normalizeFolder(opts?.folder);
      const t = await walk();
      const rows: RecentNote[] = [];
      for (const [path, m] of t.files) {
        if (!path.endsWith(".md")) continue;
        if (f && path !== f && !isUnderFolder(path, f)) continue;
        const date = m.modifiedTime ?? "";
        if (since && new Date(date).toISOString() < since) continue;
        rows.push({
          path,
          message: "Changed in Google Drive",
          date,
          author: m.lastModifyingUser?.displayName ?? "Google Drive",
        });
      }
      rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      return rows.slice(0, limit);
    },

    async stats(folder) {
      return computeStats(await backend.tree(folder));
    },

    async modifiedAt(path) {
      return (await findFile(path))?.modifiedTime ?? null;
    },

    async check() {
      try {
        const meta = await client.json<
          DriveFileMeta & { capabilities?: { canAddChildren?: boolean } }
        >(
          `${DRIVE_API}/files/${encodeURIComponent(rootId())}` +
            `?fields=id,name,mimeType,trashed,capabilities(canAddChildren)&supportsAllDrives=true`
        );
        if (meta.mimeType !== FOLDER_MIME || meta.trashed) {
          return {
            ok: false,
            folderName: meta.name ?? null,
            canWrite: false,
            message: meta.trashed
              ? `The folder "${meta.name}" is in the Google Drive trash.`
              : `"${meta.name}" is not a folder.`,
          };
        }
        const canWrite = meta.capabilities?.canAddChildren !== false;
        return {
          ok: canWrite,
          folderName: meta.name,
          canWrite,
          message: canWrite
            ? `Google Drive folder "${meta.name}" reachable.`
            : `Doggybrain can see the folder "${meta.name}" but may not add notes to it.`,
        };
      } catch (err) {
        if (err instanceof DriveApiError && err.status === 404) {
          return {
            ok: false,
            folderName: null,
            canWrite: false,
            message:
              "The Google Drive folder was not found (deleted, or not shared with this account).",
          };
        }
        return { ok: false, folderName: null, canWrite: false, message: toMsg(err) };
      }
    },

    async health() {
      const c = await backend.check();
      return {
        ok: c.ok,
        backend: "drive",
        message: c.message,
        details: { folderName: c.folderName, canWrite: c.canWrite },
      };
    },
  };
  return backend;
}
