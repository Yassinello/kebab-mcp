/**
 * Memory spec v2, lot 2 (MST-03): copy the notes from one storage to
 * another (any of KV ↔ GitHub ↔ Drive), then switch.
 *
 * 1. **Report first** (`planStorageMove`): both storages are listed; each
 *    note of the source is classified — new (to copy), identical, or
 *    different in both (a conflict). When the two storages name versions
 *    differently (Drive's MD5 vs the git blob SHA of KV and GitHub), the
 *    notes present in both are compared by reading the source
 *    (`compare` phase, budgeted). Nothing is written yet.
 * 2. **Copy** (`startStorageMove`, then `stepStorageMove` until done):
 *    never deletes nor changes anything at the source. A conflict keeps
 *    both versions: the newer one (last change date of each storage) ends
 *    up at the note's path, the other one under `Conflicts/<date>/<path>`
 *    in the destination. When a date is unknown, the destination's note is
 *    kept in place and the source's copy goes to `Conflicts/`.
 * 3. **Switch** (optional, default on): the Memory → Storage setting now
 *    names the destination; then the search index is rebuilt against it
 *    (the resumable reindex of MSR-01/02).
 *
 * Resumable across serverless invocations: the job and its list of notes
 * live in the tenant KV (`vstore:*`, agent state: never exported nor
 * restored); each step works for a time budget and saves its cursor after
 * every few notes. A step interrupted half-way repeats at most those few
 * notes, and every action is idempotent (an identical note is left alone,
 * a conflict copy already kept is not written twice). A lock (SET NX) keeps
 * two steps from running at once.
 */
import { randomBytes } from "node:crypto";
import type { KVStore } from "@/core/kv-store";
import { VaultNotFoundError } from "@/core/connector-errors";
import { toMsg } from "@/core/error-utils";
import {
  sameVersionScheme,
  versionOf,
  type DatedVaultBackend,
  type TreeFile,
  type VaultBackend,
  type VaultBackendKind,
  type VaultFile,
} from "./backend";
import { KV_VAULT_LIMITS } from "./kv-backend";
import { isNotePath, validateVaultWritePath } from "./paths";

export const MOVE_JOB_KEY = "vstore:job";
const ITEMS_PREFIX = "vstore:items:";
const LOCK_KEY = "vstore:lock";
const CHUNK = 500;
const CONCURRENCY = 4;
const SAMPLE_CAP = 20;
const FAILURE_CAP = 50;

export type MovePhase = "compare" | "ready" | "copy" | "switch" | "index" | "done";

interface PlanItem {
  /** Path. */
  p: string;
  /** copy = absent from the destination; conflict = different; compare = to compare. */
  a: "copy" | "conflict" | "compare";
  /** Size at the source (bytes). */
  s: number;
  /** Destination version (compare). */
  t?: string;
}

export interface MoveReport {
  sourceNotes: number;
  targetNotes: number;
  /** New notes, and their total size. */
  toCopy: number;
  bytesToCopy: number;
  /** In both, with different content. */
  conflicts: number;
  /** In both, not compared yet (different version schemes). */
  toCompare: number;
  /** In both, identical. */
  unchanged: number;
  /** Not notes (images, other files) or reserved paths. */
  skipped: number;
  /** Larger than the destination accepts. */
  tooLarge: number;
  samples: {
    conflicts: string[];
    skipped: Array<{ path: string; reason: string }>;
    tooLarge: string[];
  };
}

export interface MoveProgress {
  done: number;
  total: number;
  copied: number;
  /** Conflicts where the source was newer: at the path, the destination's note kept under Conflicts/. */
  replaced: number;
  /** Conflicts where the destination was newer (or dates unknown): the source's note kept under Conflicts/. */
  keptAside: number;
  unchanged: number;
  failed: number;
}

export interface StorageMoveJob {
  id: string;
  from: VaultBackendKind;
  to: VaultBackendKind;
  switchAfter: boolean;
  phase: MovePhase;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** `Conflicts/<YYYY-MM-DD>` — where the other version of a conflict is kept. */
  conflictFolder: string;
  report: MoveReport;
  items: number;
  chunks: number;
  compareCursor: number;
  cursor: number;
  progress: MoveProgress;
  failures: Array<{ path: string; error: string }>;
  index: { started: boolean; finished: boolean; done: number; total: number } | null;
  error: string | null;
}

export interface StorageMoveDeps {
  kv: () => KVStore;
  /** The raw storage backend of a kind (no index maintenance). */
  backend: (kind: VaultBackendKind) => DatedVaultBackend;
  /** The storage in use now. */
  activeKind: () => VaultBackendKind;
  /** Make `kind` the storage in use (Memory → Storage setting). */
  switchTo: (kind: VaultBackendKind) => Promise<void>;
  /** One budgeted step of the search reindex of the storage in use. */
  reindex: (opts: {
    budgetMs: number;
    restart: boolean;
  }) => Promise<{ finished: boolean; done: number; total: number }>;
  now?: () => number;
}

export interface StepOptions {
  budgetMs?: number | undefined;
  /** Cap on the notes handled by this step (tests, and a guard). */
  maxItems?: number | undefined;
}

export class StorageMoveError extends Error {
  constructor(
    readonly code: "busy" | "invalid" | "not_ready" | "no_job",
    message: string
  ) {
    super(message);
  }
}

// ── KV helpers ───────────────────────────────────────────────────────

function parseJob(raw: string | null): StorageMoveJob | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StorageMoveJob;
  } catch {
    return null;
  }
}

export async function readStorageMoveJob(kv: KVStore): Promise<StorageMoveJob | null> {
  return parseJob(await kv.get(MOVE_JOB_KEY));
}

async function saveJob(deps: StorageMoveDeps, job: StorageMoveJob): Promise<void> {
  job.updatedAt = new Date((deps.now ?? Date.now)()).toISOString();
  await deps.kv().set(MOVE_JOB_KEY, JSON.stringify(job));
}

async function readItems(kv: KVStore, job: StorageMoveJob, from: number, n: number) {
  const out: PlanItem[] = [];
  const first = Math.floor(from / CHUNK);
  const last = Math.floor((Math.min(from + n, job.items) - 1) / CHUNK);
  for (let c = first; c <= last && c < job.chunks; c++) {
    const raw = await kv.get(`${ITEMS_PREFIX}${job.id}:${c}`);
    const chunk = raw ? (JSON.parse(raw) as PlanItem[]) : [];
    chunk.forEach((item, j) => {
      const idx = c * CHUNK + j;
      if (idx >= from && idx < from + n) out.push(item);
    });
  }
  return out;
}

async function dropItems(kv: KVStore, job: StorageMoveJob): Promise<void> {
  for (let c = 0; c < job.chunks; c++) await kv.delete(`${ITEMS_PREFIX}${job.id}:${c}`);
}

async function withLock<T>(kv: KVStore, budgetMs: number, fn: () => Promise<T>): Promise<T> {
  const token = randomBytes(8).toString("hex");
  if (typeof kv.setIfNotExists === "function") {
    const r = await kv.setIfNotExists(LOCK_KEY, token, {
      ttlSeconds: Math.ceil(budgetMs / 1000) + 30,
    });
    if (!r.ok) {
      throw new StorageMoveError("busy", "A copy step is already running. Try again in a minute.");
    }
  }
  try {
    return await fn();
  } finally {
    if (typeof kv.setIfNotExists === "function" && (await kv.get(LOCK_KEY)) === token) {
      await kv.delete(LOCK_KEY);
    }
  }
}

function emptyProgress(total: number): MoveProgress {
  return { done: 0, total, copied: 0, replaced: 0, keptAside: 0, unchanged: 0, failed: 0 };
}

function fail(job: StorageMoveJob, path: string, err: unknown): void {
  job.progress.failed++;
  if (job.failures.length < FAILURE_CAP)
    job.failures.push({ path, error: toMsg(err).slice(0, 300) });
}

async function readOrNull(b: VaultBackend, path: string): Promise<VaultFile | null> {
  try {
    return await b.read(path);
  } catch (err) {
    if (err instanceof VaultNotFoundError) return null;
    throw err;
  }
}

/** `Conflicts/2026-11-30/Notes/a.md`, then `… a (2).md` when taken by other content. */
async function keepAside(
  target: VaultBackend,
  kind: VaultBackendKind,
  folder: string,
  path: string,
  content: string
): Promise<void> {
  const version = versionOf(kind, content);
  const dot = path.toLowerCase().endsWith(".md") ? path.length - 3 : path.length;
  for (let n = 1; n <= 20; n++) {
    const p = `${folder}/${n === 1 ? path : `${path.slice(0, dot)} (${n})${path.slice(dot)}`}`;
    const existing = await readOrNull(target, p);
    if (existing && existing.sha === version) return;
    if (!existing) {
      await target.write(p, content, { message: "Kept by the storage copy (conflict)" });
      return;
    }
  }
  throw new Error("Too many conflict copies of this note.");
}

// ── Report ───────────────────────────────────────────────────────────

/** Is the destination able to hold this note? null when it can, else the reason. */
function refusal(to: VaultBackendKind, f: TreeFile): "not_note" | "reserved" | "too_large" | null {
  if (!isNotePath(f.path)) return "not_note";
  try {
    validateVaultWritePath(f.path);
  } catch {
    return "reserved";
  }
  if (to === "kv" && f.size > KV_VAULT_LIMITS.maxNoteBytes) return "too_large";
  return null;
}

/**
 * Start a new copy: list both storages and write the report. Replaces a
 * previous report or a finished copy; refuses while a copy is running.
 */
export async function planStorageMove(
  deps: StorageMoveDeps,
  input: { from: VaultBackendKind; to: VaultBackendKind; switchAfter: boolean },
  opts: StepOptions = {}
): Promise<StorageMoveJob> {
  if (input.from === input.to) {
    throw new StorageMoveError("invalid", "Choose two different storages.");
  }
  const kv = deps.kv();
  const budgetMs = opts.budgetMs ?? 40_000;
  return withLock(kv, budgetMs, async () => {
    const previous = await readStorageMoveJob(kv);
    if (previous && ["copy", "switch", "index"].includes(previous.phase)) {
      throw new StorageMoveError(
        "busy",
        "A copy is in progress. Let it finish, or cancel it, before starting another one."
      );
    }
    const source = deps.backend(input.from);
    const target = deps.backend(input.to);
    const [srcTree, dstTree] = await Promise.all([source.tree(), target.tree()]);
    const dst = new Map(dstTree.map((f) => [f.path, f]));
    const now = new Date((deps.now ?? Date.now)());
    const report: MoveReport = {
      sourceNotes: 0,
      targetNotes: dstTree.filter((f) => isNotePath(f.path)).length,
      toCopy: 0,
      bytesToCopy: 0,
      conflicts: 0,
      toCompare: 0,
      unchanged: 0,
      skipped: 0,
      tooLarge: 0,
      samples: { conflicts: [], skipped: [], tooLarge: [] },
    };
    const items: PlanItem[] = [];
    const same = sameVersionScheme(input.from, input.to);
    for (const f of srcTree) {
      const why = refusal(input.to, f);
      if (why === "not_note" || why === "reserved") {
        report.skipped++;
        if (report.samples.skipped.length < SAMPLE_CAP) {
          report.samples.skipped.push({ path: f.path, reason: why });
        }
        continue;
      }
      report.sourceNotes++;
      if (why === "too_large") {
        report.tooLarge++;
        if (report.samples.tooLarge.length < SAMPLE_CAP) report.samples.tooLarge.push(f.path);
        continue;
      }
      const there = dst.get(f.path);
      if (!there) {
        report.toCopy++;
        report.bytesToCopy += f.size;
        items.push({ p: f.path, a: "copy", s: f.size });
      } else if (same && f.sha && there.sha) {
        if (f.sha === there.sha) report.unchanged++;
        else {
          report.conflicts++;
          if (report.samples.conflicts.length < SAMPLE_CAP) report.samples.conflicts.push(f.path);
          items.push({ p: f.path, a: "conflict", s: f.size });
        }
      } else {
        report.toCompare++;
        items.push({ p: f.path, a: "compare", s: f.size, ...(there.sha ? { t: there.sha } : {}) });
      }
    }
    if (previous) await dropItems(kv, previous);
    await kv.delete(MOVE_JOB_KEY);
    const id = randomBytes(6).toString("hex");
    const chunks = Math.ceil(items.length / CHUNK);
    for (let c = 0; c < chunks; c++) {
      await kv.set(
        `${ITEMS_PREFIX}${id}:${c}`,
        JSON.stringify(items.slice(c * CHUNK, (c + 1) * CHUNK))
      );
    }
    const job: StorageMoveJob = {
      id,
      from: input.from,
      to: input.to,
      switchAfter: input.switchAfter,
      phase: report.toCompare > 0 ? "compare" : "ready",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      finishedAt: null,
      conflictFolder: `Conflicts/${now.toISOString().slice(0, 10)}`,
      report,
      items: items.length,
      chunks,
      compareCursor: 0,
      cursor: 0,
      progress: emptyProgress(items.length),
      failures: [],
      index: null,
      error: null,
    };
    await saveJob(deps, job);
    return job;
  });
}

// ── Steps ────────────────────────────────────────────────────────────

async function compareStep(
  deps: StorageMoveDeps,
  job: StorageMoveJob,
  deadline: number,
  maxItems: number
): Promise<void> {
  const kv = deps.kv();
  const source = deps.backend(job.from);
  const now = deps.now ?? Date.now;
  let handled = 0;
  while (job.compareCursor < job.items && now() < deadline && handled < maxItems) {
    const batch = await readItems(kv, job, job.compareCursor, CONCURRENCY);
    if (batch.length === 0) break;
    await Promise.all(
      batch.map(async (item) => {
        if (item.a !== "compare") return;
        try {
          const f = await source.read(item.p);
          if (item.t && versionOf(job.to, f.content) === item.t) {
            job.report.unchanged++;
          } else {
            job.report.conflicts++;
            if (job.report.samples.conflicts.length < SAMPLE_CAP) {
              job.report.samples.conflicts.push(item.p);
            }
          }
        } catch {
          // Compared again (and reported) during the copy.
          job.report.conflicts++;
        }
        job.report.toCompare--;
      })
    );
    job.compareCursor += batch.length;
    handled += batch.length;
    await saveJob(deps, job);
  }
  if (job.compareCursor >= job.items) {
    job.report.toCompare = 0;
    job.phase = "ready";
    await saveJob(deps, job);
  }
}

async function copyOne(
  deps: StorageMoveDeps,
  job: StorageMoveJob,
  item: PlanItem,
  source: DatedVaultBackend,
  target: DatedVaultBackend
): Promise<void> {
  const src = await readOrNull(source, item.p);
  if (!src) throw new Error("No longer in the source storage.");
  const dst = await readOrNull(target, item.p);
  const message = `Copied from ${STORAGE_LABEL[job.from]}`;
  if (!dst) {
    await target.write(item.p, src.content, { message });
    job.progress.copied++;
    return;
  }
  if (versionOf(job.to, src.content) === dst.sha || src.content === dst.content) {
    job.progress.unchanged++;
    return;
  }
  // Conflict: the newer one at the path, the other one under Conflicts/<date>/.
  const [srcTime, dstTime] = await Promise.all([
    source.modifiedAt ? source.modifiedAt(item.p).catch(() => null) : null,
    target.modifiedAt ? target.modifiedAt(item.p).catch(() => null) : null,
  ]);
  const sourceNewer =
    srcTime !== null && dstTime !== null && Date.parse(srcTime) > Date.parse(dstTime);
  if (sourceNewer) {
    await keepAside(target, job.to, job.conflictFolder, item.p, dst.content);
    await target.write(item.p, src.content, { message, expectedVersion: dst.sha });
    job.progress.replaced++;
  } else {
    await keepAside(target, job.to, job.conflictFolder, item.p, src.content);
    job.progress.keptAside++;
  }
}

async function copyStep(
  deps: StorageMoveDeps,
  job: StorageMoveJob,
  deadline: number,
  maxItems: number
): Promise<void> {
  const kv = deps.kv();
  const source = deps.backend(job.from);
  const target = deps.backend(job.to);
  const now = deps.now ?? Date.now;
  let handled = 0;
  while (job.cursor < job.items && now() < deadline && handled < maxItems) {
    const batch = await readItems(kv, job, job.cursor, Math.min(CONCURRENCY, maxItems - handled));
    if (batch.length === 0) break;
    await Promise.all(
      batch.map(async (item) => {
        try {
          await copyOne(deps, job, item, source, target);
        } catch (err) {
          fail(job, item.p, err);
        }
      })
    );
    job.cursor += batch.length;
    job.progress.done = job.cursor;
    handled += batch.length;
    await saveJob(deps, job);
  }
  if (job.cursor >= job.items) {
    // Copied into the storage in use without switching: its index catches up too.
    job.phase = job.switchAfter ? "switch" : job.to === deps.activeKind() ? "index" : "done";
    if (job.phase === "done") {
      job.finishedAt = new Date(now()).toISOString();
      await dropItems(kv, job);
    }
    await saveJob(deps, job);
  }
}

/**
 * Advance the job for at most a time budget: compare, copy, switch, then
 * the search reindex. Returns the job (null when there is none).
 */
export async function stepStorageMove(
  deps: StorageMoveDeps,
  opts: StepOptions = {}
): Promise<StorageMoveJob | null> {
  const kv = deps.kv();
  const budgetMs = opts.budgetMs ?? 40_000;
  const now = deps.now ?? Date.now;
  const deadline = now() + budgetMs;
  const maxItems = opts.maxItems ?? Number.POSITIVE_INFINITY;
  return withLock(kv, budgetMs, async () => {
    const job = await readStorageMoveJob(kv);
    if (!job) return null;
    try {
      if (job.phase === "compare") await compareStep(deps, job, deadline, maxItems);
      if (job.phase === "copy") await copyStep(deps, job, deadline, maxItems);
      if (job.phase === "switch") {
        await deps.switchTo(job.to);
        job.phase = "index";
        job.index = { started: false, finished: false, done: 0, total: 0 };
        await saveJob(deps, job);
      }
      if (job.phase === "index" && now() < deadline) {
        // Right after the switch the index is rebuilt from the new storage.
        const restart = job.switchAfter && !job.index?.started;
        job.index = { started: true, finished: false, done: 0, total: 0 };
        await saveJob(deps, job);
        const p = await deps.reindex({ budgetMs: Math.max(1_000, deadline - now()), restart });
        job.index = { started: true, finished: p.finished, done: p.done, total: p.total };
        if (p.finished) {
          job.phase = "done";
          job.finishedAt = new Date(now()).toISOString();
          await dropItems(kv, job);
        }
        await saveJob(deps, job);
      }
    } catch (err) {
      job.error = toMsg(err).slice(0, 300);
      await saveJob(deps, job);
      throw err;
    }
    if (job.error) {
      job.error = null;
      await saveJob(deps, job);
    }
    return job;
  });
}

/** After the report: start copying (then run a first step). */
export async function startStorageMove(
  deps: StorageMoveDeps,
  opts: StepOptions = {}
): Promise<StorageMoveJob> {
  const kv = deps.kv();
  const job = await readStorageMoveJob(kv);
  if (!job) throw new StorageMoveError("no_job", "Check what will be copied first.");
  if (job.phase !== "ready") {
    throw new StorageMoveError(
      "not_ready",
      job.phase === "compare" ? "The report is not finished yet." : "This copy has already started."
    );
  }
  job.phase = "copy";
  await saveJob(deps, job);
  return (await stepStorageMove(deps, opts)) ?? job;
}

/** Forget the job. Notes already copied stay where they are; nothing is deleted. */
export async function cancelStorageMove(deps: StorageMoveDeps): Promise<boolean> {
  const kv = deps.kv();
  const job = await readStorageMoveJob(kv);
  if (!job) return false;
  if (job.phase === "switch") {
    throw new StorageMoveError("busy", "The switch is happening now: wait a few seconds.");
  }
  await dropItems(kv, job);
  await kv.delete(MOVE_JOB_KEY);
  return true;
}

export const STORAGE_LABEL: Record<VaultBackendKind, string> = {
  kv: "the Doggybrain database",
  github: "GitHub",
  drive: "Google Drive",
};
