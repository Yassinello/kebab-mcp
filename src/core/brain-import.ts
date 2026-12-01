/**
 * "Bring your brain" — import a `.dbrain` file (src/core/brain-file.ts)
 * into this instance, in resumable steps.
 *
 * The browser reads the file (it can be larger than a serverless request
 * accepts) and sends it one data file at a time:
 *
 *   1. inspect  — the manifest is checked (format, version), then each data
 *                 file against its SHA-256; the report says what would be
 *                 added, what is already here (identical) and what differs
 *                 (a conflict), category by category. Nothing is written.
 *   2. start    — the owner chose the strategy: `keep` (default: what is
 *                 here stays, what is missing is added) or `replace` (the
 *                 file wins on conflicts). Nothing is ever deleted. The job
 *                 (manifest, strategy, progress) is kept in the tenant KV
 *                 (`brainmove:*`, agent state: never exported nor restored).
 *   3. apply    — the files in a fixed order (APPLY_ORDER), each checked
 *                 against the manifest the job holds. A part of notes is
 *                 applied within a time budget and continued from its cursor.
 *                 Each step is idempotent: an interrupted import continues
 *                 where it stopped (choose the same file again).
 *   4. step     — the search index is rebuilt from the notes (resumable).
 *
 * Authorization keys (docs/SECURITY.md): the main key and every client token
 * stay as they are; AI clients come back as a list of entries to reconnect
 * (no token, no `devices:*` key); profiles keep their rules and go through
 * `importBrainProfile` (no client is bound to them by an import). Every KV
 * key in a data file must belong to that file's category, so a crafted file
 * cannot slip in a `devices:`, `brainprofile:` or `cred:` key.
 */
import { randomBytes } from "node:crypto";
import type { KVStore } from "./kv-store";
import { getContextKVStore } from "./request-context";
import { getConfig } from "./config-facade";
import { bumpConfigRevision } from "./config-revision";
import { emit } from "./events";
import { toMsg } from "./error-utils";
import { openStoredValue, resetCredentialHydration, sealStoredValue } from "./credential-store";
import { importBrainProfile, type BrainProfile } from "./brain-profiles";
import { profileWidening, type ProfileRights } from "./brain-profile-diff";
import { listDevices } from "./devices";
import { openSecrets, SecretsError } from "./brain-crypto";
import {
  parseVaultStorageSettings,
  readVaultStorageSettings,
  writeVaultStorageSettings,
} from "./vault-storage";
import {
  BRAIN_FORMAT,
  BRAIN_FORMAT_VERSION,
  CATEGORY_LABELS,
  DATA_FILES,
  RECONNECT_KEY,
  isImportableConnectorSetting,
  isImportableSecretName,
  isImportableSettingKey,
  isInstanceKeyName,
  isKnownDataFile,
  isNotesPart,
  isStorageRetargetName,
  kvCategory,
  notesPartPath,
  parseReconnectList,
  sha256Hex,
  type BrainCategory,
  type BrainItem,
  type BrainManifest,
  type ItemCategory,
  type NotesIndexEntry,
  type ReconnectClient,
  type SecretsPayload,
} from "./brain-file";
import { VaultNotFoundError } from "./connector-errors";
import {
  versionOf,
  type VaultBackend,
  type VaultBackendKind,
} from "@/connectors/vault/lib/backend";
import { KV_VAULT_LIMITS } from "@/connectors/vault/lib/kv-backend";
import { validateVaultWritePath } from "@/connectors/vault/lib/paths";
import {
  getVaultSearchEngine,
  resolveVaultBackendKind,
  storageBackend,
} from "@/connectors/vault/lib/select";
import { saveDashboardCredentials } from "@/connectors/vault/lib/search/credentials";

export const IMPORT_JOB_KEY = "brainmove:job";
const LOCK_KEY = "brainmove:lock";
const SAMPLE_CAP = 20;
const WARNING_CAP = 50;
/** Largest data file accepted in one request (notes parts are ≤ 1 MB of content). */
export const MAX_DATA_FILE_BYTES = 3 * 1024 * 1024;

export type Strategy = "keep" | "replace";

export class BrainImportError extends Error {
  constructor(
    readonly code:
      | "not_brain"
      | "version"
      | "invalid"
      | "checksum"
      | "busy"
      | "no_job"
      | "out_of_order"
      | "wrong_passphrase"
      | "too_large",
    message: string,
    readonly status = 400
  ) {
    super(message);
    this.name = "BrainImportError";
  }
}

// ── Manifest and files ───────────────────────────────────────────────

const ID_RE = /^[0-9a-f]{16,64}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Check a manifest read from a `.dbrain` file. Throws `BrainImportError`. */
export function validateManifest(raw: unknown): BrainManifest {
  if (!isRecord(raw) || raw.format !== BRAIN_FORMAT) {
    throw new BrainImportError(
      "not_brain",
      "This is not a Doggybrain brain file (.dbrain). Export one with “Take your brain to go”."
    );
  }
  const version = raw.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new BrainImportError("invalid", "This brain file has no readable version.");
  }
  if (version > BRAIN_FORMAT_VERSION) {
    throw new BrainImportError(
      "version",
      `This file was made by a newer Doggybrain (file format ${version}; this instance reads format ${BRAIN_FORMAT_VERSION}). Update this instance, then import again.`
    );
  }
  const bad = (what: string) =>
    new BrainImportError("invalid", `This brain file is damaged (${what}). Export it again.`);
  if (typeof raw.id !== "string" || !ID_RE.test(raw.id)) throw bad("id");
  if (typeof raw.createdAt !== "string") throw bad("date");
  if (!isRecord(raw.files)) throw bad("file list");
  const files: BrainManifest["files"] = {};
  for (const [path, f] of Object.entries(raw.files)) {
    if (!isKnownDataFile(path)) throw bad(`unknown file ${path.slice(0, 80)}`);
    if (!isRecord(f) || typeof f.sha256 !== "string" || !SHA_RE.test(f.sha256)) {
      throw bad(`checksum of ${path}`);
    }
    files[path] = { sha256: f.sha256, bytes: typeof f.bytes === "number" ? f.bytes : 0 };
  }
  const notes = isRecord(raw.notes) ? raw.notes : null;
  const mode = notes?.mode === "referenced" ? "referenced" : "included";
  const storage: VaultBackendKind =
    notes?.storage === "github" || notes?.storage === "drive" ? notes.storage : "kv";
  const parts = typeof notes?.parts === "number" && notes.parts >= 0 ? Math.floor(notes.parts) : 0;
  for (let n = 1; n <= parts; n++) {
    if (!files[notesPartPath(n)]) throw bad(`missing ${notesPartPath(n)}`);
  }
  const secrets = isRecord(raw.secrets) ? raw.secrets : null;
  const included = secrets?.included === true;
  if (included && !files[DATA_FILES.secrets]) throw bad("missing secrets.json");
  const github = isRecord(notes?.github)
    ? {
        repo: String(notes.github.repo ?? ""),
        branch: String(notes.github.branch ?? "main"),
        root: String(notes.github.root ?? ""),
      }
    : null;
  const drive = isRecord(notes?.drive)
    ? {
        account: String(notes.drive.account ?? ""),
        folderId: String(notes.drive.folderId ?? ""),
        folderName: String(notes.drive.folderName ?? ""),
      }
    : null;
  const counts: BrainManifest["counts"] = {};
  if (isRecord(raw.counts)) {
    for (const [k, v] of Object.entries(raw.counts)) {
      if (k in CATEGORY_LABELS && typeof v === "number") counts[k as BrainCategory] = v;
    }
  }
  const app = isRecord(raw.app) ? raw.app : {};
  return {
    format: BRAIN_FORMAT,
    version,
    id: raw.id,
    createdAt: raw.createdAt,
    app: { name: String(app.name ?? "Doggybrain"), version: String(app.version ?? "?") },
    notes: {
      mode,
      storage,
      github,
      drive,
      count: typeof notes?.count === "number" ? notes.count : 0,
      parts,
    },
    secrets: { included, count: typeof secrets?.count === "number" ? secrets.count : 0 },
    counts,
    files,
  };
}

/** Check a data file against the manifest. Throws on a changed or unknown file. */
export function verifyFile(manifest: BrainManifest, path: string, content: string): void {
  const expected = manifest.files[path];
  if (!expected) {
    throw new BrainImportError("invalid", `${path.slice(0, 80)} is not part of this brain file.`);
  }
  if (Buffer.byteLength(content, "utf8") > MAX_DATA_FILE_BYTES) {
    throw new BrainImportError("too_large", `${path} is too large to import.`, 413);
  }
  if (sha256Hex(content) !== expected.sha256) {
    throw new BrainImportError(
      "checksum",
      `${path} was changed or damaged after the file was made (its checksum does not match). Import refused: export your brain again.`
    );
  }
}

function parseJson(path: string, content: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(content);
    if (isRecord(v)) return v;
  } catch {
    // fall through
  }
  throw new BrainImportError("invalid", `${path} is unreadable.`);
}

const ITEM_FILES: Record<string, ItemCategory> = {
  [DATA_FILES.about]: "about",
  [DATA_FILES.skills]: "skills",
  [DATA_FILES.customTools]: "customTools",
  [DATA_FILES.api]: "api",
  [DATA_FILES.settings]: "settings",
};

/** The list key each category may write. */
const LIST_KEYS: Record<ItemCategory, readonly string[]> = {
  about: [],
  skills: ["skills:all"],
  customTools: ["custom-tools:all"],
  api: ["api:connections", "api:tools"],
  settings: [],
};

/**
 * Items of a data file, keeping only what the category may write. A key of
 * another category (a `devices:` key in about.json…) is dropped and counted.
 */
function readItems(
  category: ItemCategory,
  data: Record<string, unknown>
): { items: BrainItem[]; refused: number } {
  const raw = Array.isArray(data.items) ? data.items : [];
  const items: BrainItem[] = [];
  let refused = 0;
  for (const r of raw) {
    if (!isRecord(r) || typeof r.id !== "string" || !r.id) {
      refused++;
      continue;
    }
    const keys: Record<string, string> = {};
    let ok = true;
    if (isRecord(r.keys)) {
      for (const [k, v] of Object.entries(r.keys)) {
        // B-04: settings come from a closed list of keys.
        if (
          typeof v !== "string" ||
          kvCategory(k) !== category ||
          (category === "settings" && !isImportableSettingKey(k))
        ) {
          ok = false;
          break;
        }
        keys[k] = v;
      }
    }
    let list: BrainItem["list"];
    if (r.list !== undefined) {
      const l = r.list;
      if (!isRecord(l) || typeof l.key !== "string" || !LIST_KEYS[category].includes(l.key)) {
        ok = false;
      } else if (!isRecord(l.value) || typeof l.value.id !== "string") {
        ok = false;
      } else {
        list = { key: l.key, value: l.value };
      }
    }
    const primary = typeof r.primary === "string" ? r.primary : undefined;
    if (primary !== undefined && kvCategory(primary) !== category) ok = false;
    if (primary !== undefined && category === "settings" && !isImportableSettingKey(primary)) {
      ok = false;
    }
    if (!list && primary === undefined) ok = false;
    if (!ok) {
      refused++;
      continue;
    }
    items.push({
      id: r.id.slice(0, 200),
      label: typeof r.label === "string" ? r.label.slice(0, 200) : r.id.slice(0, 200),
      keys,
      ...(list ? { list } : {}),
      ...(primary !== undefined ? { primary } : {}),
    });
  }
  return { items, refused };
}

// ── Comparing with this instance ─────────────────────────────────────

/** JSON with sorted keys: two instances may store the same object in another key order. */
export function stableJson(v: unknown): string {
  const norm = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(norm)
      : isRecord(x)
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, norm(x[k])])
          )
        : x;
  return JSON.stringify(norm(v));
}

function parseList(raw: string | null): Record<string, unknown>[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(isRecord) : [];
  } catch {
    return [];
  }
}

type Status = "new" | "same" | "conflict";

class TargetView {
  private lists = new Map<string, Record<string, unknown>[]>();
  constructor(private kv: KVStore) {}

  async list(key: string): Promise<Record<string, unknown>[]> {
    let l = this.lists.get(key);
    if (!l) {
      l = parseList(await this.kv.get(key));
      this.lists.set(key, l);
    }
    return l;
  }

  async status(item: BrainItem): Promise<Status> {
    const keys = Object.entries(item.keys);
    const values = await Promise.all(keys.map(([k]) => this.kv.get(k)));
    const sameKeys = keys.every(([, v], i) => values[i] === v);
    if (item.list) {
      const id = (item.list.value as { id: string }).id;
      const current = (await this.list(item.list.key)).find((e) => e.id === id);
      if (!current) return "new";
      return stableJson(current) === stableJson(item.list.value) && sameKeys ? "same" : "conflict";
    }
    const primary = item.primary!;
    const current = await this.kv.get(primary);
    if (current === null || current.trim() === "") return "new";
    return sameKeys ? "same" : "conflict";
  }
}

export interface CategoryReport {
  category: BrainCategory;
  label: string;
  total: number;
  /** Not here yet: will be added. */
  added: number;
  /** Already here, identical. */
  unchanged: number;
  /** Already here, different: kept (keep) or replaced (replace). */
  conflicts: number;
  /** Will not be imported (and why, in `notes`). */
  skipped: number;
  samples: { added: string[]; conflicts: string[] };
  notes: string[];
  /**
   * B-04 (profiles): existing profiles the file would give MORE rights,
   * with the changes. `when: "always"` — written whatever the strategy
   * (the untouched default profile); `"replace"` — only with "replace".
   * The import writes them only once the owner confirmed (`start`).
   */
  rights?: RightsChange[];
  /**
   * 2026-12 review: settings of the file that would change WHERE the notes
   * are stored or sent here (the vault's repository and token, the storage
   * choice, the search account). Written only once the owner confirmed
   * (`start` with `confirmStorage`); by default they are left out.
   */
  storage?: StorageChange[];
}

/** 2026-12 review — a storage setting of the file that differs from this instance. */
export interface StorageChange {
  /** Setting name (never its value: it may be a secret). */
  name: string;
  /** `always`: not set here, written whatever the strategy; `replace`: only with "replace". */
  when: "always" | "replace";
}

function storageChangeOf(name: string, status: Status): StorageChange | null {
  if (!isStorageRetargetName(name) || status === "same") return null;
  return { name, when: status === "new" ? "always" : "replace" };
}

/** True when the job may write this storage setting (confirmed by the owner). */
function storageAllowed(job: BrainImportJob, name: string): boolean {
  return !isStorageRetargetName(name) || job.storageConfirmed === true;
}

function storageWarning(names: string[]): string {
  return `Storage settings not imported (${names.join(", ")}): they decide where your notes are stored or sent. Import the file again and confirm the storage change to bring them.`;
}

/** B-04 — the rights a profile of the file would add here. */
export interface RightsChange {
  profile: string;
  when: "always" | "replace";
  changes: string[];
}

/**
 * B-04 — the rights the file's version of a profile adds to the one here,
 * when the import would write it (`when`), else null.
 */
async function rightsChangeOf(raw: unknown): Promise<RightsChange | null> {
  if (!isRecord(raw) || typeof raw.id !== "string") return null;
  const { getBrainProfile } = await import("./brain-profiles");
  const here = await getBrainProfile(raw.id).catch(() => null);
  // A new profile: no client is bound to it by an import.
  if (!here) return null;
  const changes = profileWidening(here as ProfileRights, raw as ProfileRights);
  if (changes.length === 0) return null;
  const untouchedDefault = raw.id === "default" && here.origin === "builtin";
  const name = typeof raw.name === "string" ? raw.name.slice(0, 60) : raw.id;
  return { profile: name, when: untouchedDefault ? "always" : "replace", changes };
}

function emptyReport(category: BrainCategory): CategoryReport {
  return {
    category,
    label: CATEGORY_LABELS[category],
    total: 0,
    added: 0,
    unchanged: 0,
    conflicts: 0,
    skipped: 0,
    samples: { added: [], conflicts: [] },
    notes: [],
  };
}

function count(r: CategoryReport, s: Status, label: string): void {
  r.total++;
  if (s === "new") {
    r.added++;
    if (r.samples.added.length < SAMPLE_CAP) r.samples.added.push(label);
  } else if (s === "same") r.unchanged++;
  else {
    r.conflicts++;
    if (r.samples.conflicts.length < SAMPLE_CAP) r.samples.conflicts.push(label);
  }
}

/** The value a setting takes here (the storage choice follows the notes mode). */
async function adaptSetting(
  item: BrainItem,
  manifest: BrainManifest,
  kv: KVStore
): Promise<BrainItem | null> {
  if (item.id !== "settings:vaultStorage") return item;
  const parsed = parseVaultStorageSettings(item.keys["settings:vaultStorage"]);
  if (!parsed) return null;
  if (manifest.notes.mode === "included") {
    // The notes come with the file and land in the storage in use here:
    // keep the storage here, bring the other storages' details along.
    const here = await readVaultStorageSettings(kv).catch(() => null);
    parsed.kind = here?.kind ?? "kv";
  }
  return { ...item, keys: { "settings:vaultStorage": JSON.stringify(parsed) } };
}

function currentValue(name: string): string | undefined {
  const v = getConfig(name);
  return v === undefined || v === "" ? undefined : v;
}

function valueStatus(name: string, value: string): Status {
  const current = currentValue(name);
  if (current === undefined) return "new";
  return current === value ? "same" : "conflict";
}

/** Active vault storage of this instance (raw: no index maintenance; reindexed at the end). */
function targetVault(): { kind: VaultBackendKind; vault: VaultBackend } {
  const kind = resolveVaultBackendKind().kind;
  return { kind, vault: storageBackend(kind) };
}

/**
 * Preview one data file: what it would add, change or leave alone here.
 * `passphrase` is needed for secrets.json (checked, never stored).
 */
export async function inspectFile(
  manifest: BrainManifest,
  path: string,
  content: string,
  opts: { passphrase?: string | null | undefined } = {}
): Promise<CategoryReport> {
  verifyFile(manifest, path, content);
  const data = parseJson(path, content);
  const kv = getContextKVStore();

  const itemCategory = ITEM_FILES[path];
  if (itemCategory) {
    const r = emptyReport(itemCategory);
    const { items, refused } = readItems(itemCategory, data);
    if (refused) {
      r.skipped += refused;
      r.notes.push(
        `${refused} entries are not allowed in this part of the file and will be skipped.`
      );
    }
    const view = new TargetView(kv);
    const storage: StorageChange[] = [];
    for (const raw of items) {
      const item = itemCategory === "settings" ? await adaptSetting(raw, manifest, kv) : raw;
      if (!item) {
        r.skipped++;
        continue;
      }
      const status = await view.status(item);
      count(r, status, item.label);
      const change = storageChangeOf(item.id, status);
      if (change) storage.push(change);
    }
    if (storage.length) r.storage = storage;
    return r;
  }

  if (path === DATA_FILES.connectors) {
    const r = emptyReport("connectors");
    const values = isRecord(data.values) ? data.values : {};
    const refused: string[] = [];
    const storage: StorageChange[] = [];
    for (const [name, value] of Object.entries(values)) {
      // B-04: a closed list of settings (no endpoint, DSN or URL).
      if (typeof value !== "string" || !isImportableConnectorSetting(name)) {
        r.skipped++;
        if (refused.length < SAMPLE_CAP) refused.push(name.slice(0, 80));
        continue;
      }
      const status = valueStatus(name, value);
      count(r, status, name);
      const change = storageChangeOf(name, status);
      if (change) storage.push(change);
    }
    if (storage.length) r.storage = storage;
    if (refused.length) {
      r.notes.push(
        `Not imported (enter them again in Connectors if you need them): ${refused.join(", ")}.`
      );
    }
    return r;
  }

  if (path === DATA_FILES.secrets) {
    const r = emptyReport("secrets");
    const payload = await openPayload(manifest, content, opts.passphrase);
    const view = new TargetView(kv);
    const storage: StorageChange[] = [];
    for (const [name, value] of Object.entries(payload.values)) {
      const status = valueStatus(name, value);
      count(r, status, name);
      const change = storageChangeOf(name, status);
      if (change) storage.push(change);
    }
    if (storage.length) r.storage = storage;
    for (const [key, value] of Object.entries(payload.kv)) {
      const current = await kv.get(key);
      count(r, current === null ? "new" : current === value ? "same" : "conflict", key.slice(5));
    }
    const conns = await view.list("api:connections");
    for (const c of payload.apiConnections) {
      const here = conns.find((e) => e.id === c.id);
      const label = `API connection "${String(c.name ?? c.id)}"`;
      count(r, !here ? "new" : stableJson(here) === stableJson(c) ? "same" : "conflict", label);
    }
    return r;
  }

  if (path === DATA_FILES.profiles) {
    const r = emptyReport("profiles");
    const profiles = Array.isArray(data.profiles) ? data.profiles : [];
    const { getBrainProfile } = await import("./brain-profiles");
    for (const p of profiles) {
      if (!isRecord(p) || typeof p.id !== "string") {
        r.skipped++;
        continue;
      }
      const label = typeof p.name === "string" ? p.name : p.id;
      const here = await getBrainProfile(p.id).catch(() => null);
      const same =
        here &&
        stableJson({ ...here, createdAt: 0, updatedAt: 0, origin: 0 }) ===
          stableJson({ ...p, createdAt: 0, updatedAt: 0, origin: 0 });
      const untouchedDefault = p.id === "default" && here?.origin === "builtin";
      count(r, !here || (untouchedDefault && !same) ? "new" : same ? "same" : "conflict", label);
    }
    r.notes.push("Profiles keep their rules. No AI client is connected to them by the import.");
    const rights: RightsChange[] = [];
    for (const p of profiles) {
      const change = await rightsChangeOf(p);
      if (change) rights.push(change);
    }
    if (rights.length) r.rights = rights;
    return r;
  }

  if (path === DATA_FILES.clients) {
    const r = emptyReport("clients");
    const clients = parseReconnectList(JSON.stringify(data.clients ?? []));
    const here = await clientLabelsHere(kv);
    for (const c of clients) count(r, here.has(clientKey(c)) ? "same" : "new", c.label);
    r.notes.push(
      "AI clients come back without their keys: connect each one again from AI clients → Connect."
    );
    return r;
  }

  if (path === DATA_FILES.notesIndex) {
    const r = emptyReport("notes");
    const entries = readIndex(data);
    if (manifest.notes.mode === "referenced") {
      r.notes.push(
        manifest.notes.storage === "github"
          ? `Your notes stay in GitHub (${manifest.notes.github?.repo ?? "?"}): this instance will read them there.`
          : `Your notes stay in Google Drive (${manifest.notes.drive?.folderName ?? "?"}): this instance will read them there.`
      );
      return r;
    }
    const { kind, vault } = targetVault();
    let tree: Map<string, string | undefined>;
    try {
      tree = new Map((await vault.tree()).map((f) => [f.path, f.sha]));
    } catch (err) {
      throw new BrainImportError("invalid", `Could not list the notes here: ${toMsg(err)}`, 502);
    }
    for (const e of entries) {
      const there = tree.get(e.p);
      const version = kind === "drive" ? e.m : e.g;
      if (kind === "kv" && e.s > KV_VAULT_LIMITS.maxNoteBytes) {
        r.skipped++;
        r.notes.push(`${e.p} is larger than this storage accepts.`);
        continue;
      }
      count(r, !tree.has(e.p) ? "new" : there === version ? "same" : "conflict", e.p);
    }
    return r;
  }

  if (isNotesPart(path)) return emptyReport("notes");
  throw new BrainImportError("invalid", `${path} is not part of a brain file.`);
}

function readIndex(data: Record<string, unknown>): NotesIndexEntry[] {
  const raw = Array.isArray(data.notes) ? data.notes : [];
  return raw.filter(
    (e): e is NotesIndexEntry =>
      isRecord(e) &&
      typeof e.p === "string" &&
      typeof e.s === "number" &&
      typeof e.g === "string" &&
      typeof e.m === "string"
  );
}

function clientKey(c: Pick<ReconnectClient, "kind" | "label">): string {
  return `${c.kind}|${c.label.toLowerCase()}`;
}

async function clientLabelsHere(kv: KVStore): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    for (const d of await listDevices()) {
      out.add(clientKey({ kind: d.kind === "oauth" ? "oauth" : "token", label: d.label }));
    }
  } catch {
    // silent-swallow-ok: without the devices list every client is "to reconnect"
  }
  for (const c of parseReconnectList(await kv.get(RECONNECT_KEY))) out.add(clientKey(c));
  return out;
}

async function openPayload(
  manifest: BrainManifest,
  content: string,
  passphrase: string | null | undefined
): Promise<SecretsPayload & { apiConnections: Record<string, unknown>[] }> {
  let opened: unknown;
  try {
    opened = await openSecrets(JSON.parse(content) as unknown, passphrase, manifest.id);
  } catch (err) {
    if (err instanceof SecretsError) {
      throw new BrainImportError("wrong_passphrase", err.message);
    }
    throw new BrainImportError("invalid", "The secrets of this file are unreadable.");
  }
  const p = isRecord(opened) ? opened : {};
  const values: Record<string, string> = {};
  if (isRecord(p.values)) {
    for (const [k, v] of Object.entries(p.values)) {
      // B-04: connector keys and plain connector settings only — never the
      // instance's keys nor an infrastructure endpoint.
      if (
        typeof v === "string" &&
        !isInstanceKeyName(k) &&
        (isImportableSecretName(k) || isImportableConnectorSetting(k))
      ) {
        values[k] = v;
      }
    }
  }
  const kvs: Record<string, string> = {};
  if (isRecord(p.kv)) {
    for (const [k, v] of Object.entries(p.kv)) {
      if (typeof v === "string" && k.startsWith("cred:acct:")) kvs[k] = v;
    }
  }
  const apiConnections = (Array.isArray(p.apiConnections) ? p.apiConnections : []).filter(
    (c): c is Record<string, unknown> => isRecord(c) && typeof c.id === "string"
  );
  return { values, kv: kvs, apiConnections };
}

// ── The job ──────────────────────────────────────────────────────────

export interface ApplyCounters {
  added: number;
  replaced: number;
  kept: number;
  unchanged: number;
  failed: number;
}

export interface BrainImportJob {
  id: string;
  manifest: BrainManifest;
  strategy: Strategy;
  phase: "importing" | "index" | "done";
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** Files applied (or skipped), in order. */
  done: string[];
  /** Inside a notes part: the next note to apply. */
  cursor: { file: string; index: number } | null;
  results: Partial<Record<BrainCategory, ApplyCounters>>;
  /** Secrets the owner chose not to import. */
  secretsSkipped: boolean;
  /** API connections written by this import (their keys may follow from secrets.json). */
  apiWritten: string[];
  /** AI clients to reconnect (labels), as imported. */
  reconnect: ReconnectClient[];
  /**
   * B-04: the owner confirmed the rights the file's profiles add to
   * existing ones (shown by `inspect`). Without it, such a profile is not
   * written.
   */
  rightsConfirmed?: boolean;
  /**
   * 2026-12 review: the owner confirmed the storage changes of the file
   * (shown by `inspect`). Without it, storage settings are not written.
   */
  storageConfirmed?: boolean;
  warnings: string[];
  index: { done: number; total: number; finished: boolean } | null;
  error: string | null;
}

/** The order files are applied in: instructions before the profiles that name them, keys before the settings that use them. */
export function applyOrder(manifest: BrainManifest): string[] {
  const order: string[] = [
    DATA_FILES.about,
    DATA_FILES.skills,
    DATA_FILES.customTools,
    DATA_FILES.api,
    DATA_FILES.connectors,
    DATA_FILES.secrets,
    DATA_FILES.settings,
  ];
  for (let n = 1; n <= manifest.notes.parts; n++) order.push(notesPartPath(n));
  order.push(DATA_FILES.profiles, DATA_FILES.clients);
  return order.filter((p) => manifest.files[p] !== undefined);
}

export function nextFile(job: BrainImportJob): string | null {
  if (job.phase !== "importing") return null;
  return applyOrder(job.manifest).find((p) => !job.done.includes(p)) ?? null;
}

function parseJob(raw: string | null): BrainImportJob | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as BrainImportJob;
    return j && typeof j.id === "string" && j.manifest ? j : null;
  } catch {
    return null;
  }
}

export async function readImportJob(
  kv: KVStore = getContextKVStore()
): Promise<BrainImportJob | null> {
  return parseJob(await kv.get(IMPORT_JOB_KEY));
}

async function saveJob(kv: KVStore, job: BrainImportJob): Promise<void> {
  job.updatedAt = new Date().toISOString();
  await kv.set(IMPORT_JOB_KEY, JSON.stringify(job));
}

async function withLock<T>(kv: KVStore, budgetMs: number, fn: () => Promise<T>): Promise<T> {
  const token = randomBytes(8).toString("hex");
  if (typeof kv.setIfNotExists === "function") {
    const r = await kv.setIfNotExists(LOCK_KEY, token, {
      ttlSeconds: Math.ceil(budgetMs / 1000) + 30,
    });
    if (!r.ok) {
      throw new BrainImportError(
        "busy",
        "An import step is already running. Try again in a minute.",
        409
      );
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

/**
 * Start (or resume) an import. The same file (same id) resumes the job in
 * progress; another file is refused while a job is unfinished (cancel it
 * first). A finished job is replaced.
 */
export async function startImport(
  manifestRaw: unknown,
  strategy: Strategy,
  opts: { confirmRights?: boolean; confirmStorage?: boolean } = {}
): Promise<BrainImportJob> {
  const manifest = validateManifest(manifestRaw);
  const kv = getContextKVStore();
  const current = await readImportJob(kv);
  if (current && current.phase !== "done") {
    if (current.id === manifest.id) {
      // Resuming: a confirmation given now counts for what is left.
      let changed = false;
      if (opts.confirmRights === true && current.rightsConfirmed !== true) {
        current.rightsConfirmed = true;
        changed = true;
      }
      if (opts.confirmStorage === true && current.storageConfirmed !== true) {
        current.storageConfirmed = true;
        changed = true;
      }
      if (changed) await saveJob(kv, current);
      return current;
    }
    throw new BrainImportError(
      "busy",
      "Another import is not finished. Continue it with its file, or cancel it first.",
      409
    );
  }
  const now = new Date().toISOString();
  const job: BrainImportJob = {
    id: manifest.id,
    manifest,
    strategy: strategy === "replace" ? "replace" : "keep",
    phase: "importing",
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    done: [],
    cursor: null,
    results: {},
    secretsSkipped: false,
    apiWritten: [],
    reconnect: [],
    warnings: [],
    index: null,
    error: null,
    rightsConfirmed: opts.confirmRights === true,
    storageConfirmed: opts.confirmStorage === true,
  };
  await saveJob(kv, job);
  return job;
}

export async function cancelImport(): Promise<boolean> {
  const kv = getContextKVStore();
  const job = await readImportJob(kv);
  if (!job) return false;
  await kv.delete(IMPORT_JOB_KEY);
  return true;
}

function counters(job: BrainImportJob, c: BrainCategory): ApplyCounters {
  let r = job.results[c];
  if (!r) {
    r = { added: 0, replaced: 0, kept: 0, unchanged: 0, failed: 0 };
    job.results[c] = r;
  }
  return r;
}

function warn(job: BrainImportJob, text: string): void {
  if (job.warnings.length < WARNING_CAP) job.warnings.push(text.slice(0, 300));
}

export interface ApplyOptions {
  passphrase?: string | null | undefined;
  /** Skip this file (only secrets.json may be skipped). */
  skip?: boolean | undefined;
  budgetMs?: number | undefined;
  now?: () => number;
}

/**
 * Apply the next file of the job. Returns the job; `job.cursor` is set when
 * a notes part stopped at the time budget (send the same part again).
 */
export async function applyImportFile(
  path: string,
  content: string | null,
  opts: ApplyOptions = {}
): Promise<BrainImportJob> {
  const kv = getContextKVStore();
  const budgetMs = opts.budgetMs ?? 40_000;
  return withLock(kv, budgetMs, async () => {
    const job = await readImportJob(kv);
    if (!job || job.phase === "done") {
      throw new BrainImportError("no_job", "No import in progress: start again from the file.");
    }
    const expected = nextFile(job);
    if (expected !== path) {
      throw new BrainImportError(
        "out_of_order",
        expected ? `Expected ${expected} next.` : "Every file is already imported.",
        409
      );
    }
    if (opts.skip) {
      if (path !== DATA_FILES.secrets) {
        throw new BrainImportError("invalid", "Only the secrets can be left out.");
      }
      job.secretsSkipped = true;
      job.done.push(path);
      finishFiles(job);
      await saveJob(kv, job);
      return job;
    }
    if (content === null) throw new BrainImportError("invalid", "The file content is missing.");
    verifyFile(job.manifest, path, content);
    const data = parseJson(path, content);
    const deadline = (opts.now ?? Date.now)() + budgetMs;
    try {
      const complete = await applyData(kv, job, path, data, content, {
        passphrase: opts.passphrase,
        deadline,
        now: opts.now ?? Date.now,
      });
      if (complete) {
        job.done.push(path);
        job.cursor = null;
        finishFiles(job);
      }
      job.error = null;
    } catch (err) {
      if (err instanceof BrainImportError) throw err;
      job.error = toMsg(err).slice(0, 300);
      await saveJob(kv, job);
      throw err;
    }
    await saveJob(kv, job);
    return job;
  });
}

function finishFiles(job: BrainImportJob): void {
  if (nextFile(job) === null) {
    job.phase = "index";
    job.index = { done: 0, total: 0, finished: false };
  }
}

/** Rebuild the search index after the import (one budgeted step). */
export async function stepImport(opts: { budgetMs?: number } = {}): Promise<BrainImportJob | null> {
  const kv = getContextKVStore();
  const budgetMs = opts.budgetMs ?? 40_000;
  return withLock(kv, budgetMs, async () => {
    const job = await readImportJob(kv);
    if (!job || job.phase !== "index") return job;
    const restart = !job.index || (job.index.done === 0 && job.index.total === 0);
    try {
      const p = await getVaultSearchEngine().reindex(undefined, { budgetMs, restart });
      job.index = { done: p.done, total: p.total, finished: p.finished };
      if (p.finished) {
        job.phase = "done";
        job.finishedAt = new Date().toISOString();
      }
    } catch (err) {
      // The index catches up on its own at the next search: never block the import on it.
      warn(job, `Search index: ${toMsg(err)} (it will be rebuilt at the next search).`);
      job.phase = "done";
      job.finishedAt = new Date().toISOString();
    }
    await saveJob(kv, job);
    return job;
  });
}

// ── Applying each file ───────────────────────────────────────────────

interface ApplyContext {
  passphrase: string | null | undefined;
  deadline: number;
  now: () => number;
}

async function applyData(
  kv: KVStore,
  job: BrainImportJob,
  path: string,
  data: Record<string, unknown>,
  content: string,
  ctx: ApplyContext
): Promise<boolean> {
  const itemCategory = ITEM_FILES[path];
  if (itemCategory) {
    await applyItems(kv, job, itemCategory, data);
    return true;
  }
  if (path === DATA_FILES.connectors) {
    const values: Record<string, string> = {};
    const r = counters(job, "connectors");
    for (const [name, value] of Object.entries(isRecord(data.values) ? data.values : {})) {
      if (typeof value !== "string" || !isImportableConnectorSetting(name)) {
        r.failed++;
        continue;
      }
      values[name] = value;
    }
    await applyValues(job, "connectors", values);
    return true;
  }
  if (path === DATA_FILES.secrets) {
    await applySecrets(kv, job, await openPayload(job.manifest, content, ctx.passphrase));
    return true;
  }
  if (path === DATA_FILES.profiles) {
    const r = counters(job, "profiles");
    for (const p of Array.isArray(data.profiles) ? data.profiles : []) {
      // B-04: a profile that gives its clients more rights is written only
      // once the owner confirmed it (checked again here, against now).
      if (job.rightsConfirmed !== true) {
        const change = await rightsChangeOf(p);
        if (change && (change.when === "always" || job.strategy === "replace")) {
          r.failed++;
          warn(
            job,
            `Profile "${change.profile}" not imported: it would give its AI clients more rights (${change.changes.slice(0, 3).join("; ")}${change.changes.length > 3 ? "…" : ""}). Import the file again and confirm the rights change to bring it.`
          );
          continue;
        }
      }
      const out = await importBrainProfile(p as BrainProfile, {
        overwrite: job.strategy === "replace",
      });
      if (out.kind === "skipped") {
        r.failed++;
        const name = isRecord(p) && typeof p.name === "string" ? p.name : "?";
        warn(job, `Profile "${name}" not imported: ${out.reason}.`);
      } else r[out.kind]++;
    }
    return true;
  }
  if (path === DATA_FILES.clients) {
    await applyClients(kv, job, parseReconnectList(JSON.stringify(data.clients ?? [])));
    return true;
  }
  if (isNotesPart(path)) return applyNotes(job, path, data, ctx);
  throw new BrainImportError("invalid", `${path} cannot be imported.`);
}

async function applyItems(
  kv: KVStore,
  job: BrainImportJob,
  category: ItemCategory,
  data: Record<string, unknown>
): Promise<void> {
  const r = counters(job, category);
  const { items, refused } = readItems(category, data);
  if (refused) {
    r.failed += refused;
    warn(
      job,
      `${refused} entries of ${CATEGORY_LABELS[category]} were not allowed and were skipped.`
    );
  }
  const view = new TargetView(kv);
  /** List key → elements to upsert. */
  const upserts = new Map<string, Record<string, unknown>[]>();
  let storageSetting: string | null = null;
  const storageSkipped: string[] = [];
  for (const raw of items) {
    const item = category === "settings" ? await adaptSetting(raw, job.manifest, kv) : raw;
    if (!item) {
      r.failed++;
      continue;
    }
    const s = await view.status(item);
    if (s === "same") {
      r.unchanged++;
      continue;
    }
    if (s === "conflict" && job.strategy !== "replace") {
      r.kept++;
      continue;
    }
    // 2026-12 review: where the notes go changes only once the owner confirmed it.
    if (category === "settings" && !storageAllowed(job, item.id)) {
      r.failed++;
      storageSkipped.push(item.id);
      continue;
    }
    for (const [k, v] of Object.entries(item.keys)) {
      if (k === "settings:vaultStorage") storageSetting = v;
      else await kv.set(k, v);
    }
    if (item.list) {
      const l = upserts.get(item.list.key) ?? [];
      l.push(item.list.value as Record<string, unknown>);
      upserts.set(item.list.key, l);
      if (item.list.key === "api:connections")
        job.apiWritten.push(String((item.list.value as { id: unknown }).id));
    }
    if (s === "new") r.added++;
    else r.replaced++;
  }
  for (const [key, elements] of upserts) {
    const list = await view.list(key);
    for (const el of elements) {
      const i = list.findIndex((e) => e.id === el.id);
      if (i === -1) list.push(el);
      else list[i] = el;
    }
    await kv.set(key, JSON.stringify(list));
  }
  if (storageSkipped.length) warn(job, storageWarning(storageSkipped));
  if (storageSetting !== null) {
    const parsed = parseVaultStorageSettings(storageSetting);
    if (parsed) {
      await writeVaultStorageSettings({
        kind: parsed.kind,
        github: parsed.github,
        drive: parsed.drive,
      });
    }
  }
  await refreshCaches(category);
  const noKeys = !job.manifest.secrets.included || job.secretsSkipped;
  if (job.manifest.notes.mode === "referenced" && category === "settings" && noKeys) {
    warn(
      job,
      job.manifest.notes.storage === "github"
        ? "Your notes stay in GitHub: add the GitHub token in Memory → Storage so this instance can read them."
        : "Your notes stay in Google Drive: connect Google again (Connectors) so this instance can read them."
    );
  }
}

async function refreshCaches(category: ItemCategory): Promise<void> {
  try {
    if (category === "skills") {
      const { primeSkillsCache } = await import("@/connectors/skills/store");
      await primeSkillsCache();
    } else if (category === "customTools") {
      const { primeCustomToolsCache } = await import("@/connectors/custom-tools/store");
      await primeCustomToolsCache();
    } else if (category === "api") {
      const { primeApiToolsCache } = await import("@/connectors/api/store");
      await primeApiToolsCache();
    }
  } catch {
    // silent-swallow-ok: the caches re-prime on the next request (config revision below)
  }
  await bumpConfigRevision();
  if (category === "settings") emit("env.changed");
}

/** Write settings / keys by name through the credential store (KV, .env or the host's API). */
async function applyValues(
  job: BrainImportJob,
  category: "connectors" | "secrets",
  values: Record<string, string>
): Promise<void> {
  const r = counters(job, category);
  const toWrite: Record<string, string> = {};
  let added = 0;
  let replaced = 0;
  const storageSkipped: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    const s = valueStatus(name, value);
    if (s === "same") r.unchanged++;
    else if (s === "conflict" && job.strategy !== "replace") r.kept++;
    else if (!storageAllowed(job, name)) {
      // 2026-12 review: where the notes go changes only once the owner confirmed it.
      r.failed++;
      storageSkipped.push(name);
    } else {
      toWrite[name] = value;
      if (s === "new") added++;
      else replaced++;
    }
  }
  if (storageSkipped.length) warn(job, storageWarning(storageSkipped));
  if (Object.keys(toWrite).length === 0) return;
  const saved = await saveDashboardCredentials(toWrite);
  if (saved.ok) {
    r.added += added;
    r.replaced += replaced;
  } else {
    r.failed += added + replaced;
    warn(job, `${CATEGORY_LABELS[category]}: ${saved.message}`);
  }
}

async function applySecrets(
  kv: KVStore,
  job: BrainImportJob,
  payload: SecretsPayload & { apiConnections: Record<string, unknown>[] }
): Promise<void> {
  await applyValues(job, "secrets", payload.values);
  const r = counters(job, "secrets");
  for (const [key, value] of Object.entries(payload.kv)) {
    const stored = await kv.get(key);
    // S1: compared decrypted, written sealed with this instance's data key.
    const current = stored === null ? null : ((await openStoredValue(key, stored, kv)) ?? stored);
    if (current === value) r.unchanged++;
    else if (current !== null && job.strategy !== "replace") r.kept++;
    else {
      const isIndex = /^cred:acct:[^:]+:__index__$/.test(key);
      await kv.set(key, isIndex ? value : await sealStoredValue(key, value, kv));
      if (current === null) r.added++;
      else r.replaced++;
    }
  }
  if (payload.apiConnections.length) {
    const { apiConnectionSchema } = await import("@/connectors/api/store");
    const list = parseList(await kv.get("api:connections"));
    let changed = false;
    for (const raw of payload.apiConnections) {
      const parsed = apiConnectionSchema.safeParse(raw);
      if (!parsed.success) {
        r.failed++;
        continue;
      }
      const c = parsed.data as unknown as Record<string, unknown>;
      const i = list.findIndex((e) => e.id === c.id);
      const here = i === -1 ? null : list[i]!;
      if (here && stableJson(here) === stableJson(c)) {
        r.unchanged++;
        continue;
      }
      // The connection was written (without its key) by this import, or the file wins.
      const mine = job.apiWritten.includes(String(c.id));
      if (here && !mine && job.strategy !== "replace") {
        r.kept++;
        continue;
      }
      if (i === -1) list.push(c);
      else list[i] = c;
      changed = true;
      if (here) r.replaced++;
      else r.added++;
    }
    if (changed) {
      await kv.set("api:connections", JSON.stringify(list));
      await refreshCaches("api");
    }
  }
  resetCredentialHydration();
}

async function applyClients(
  kv: KVStore,
  job: BrainImportJob,
  clients: ReconnectClient[]
): Promise<void> {
  const r = counters(job, "clients");
  const here = await clientLabelsHere(kv);
  const list = parseReconnectList(await kv.get(RECONNECT_KEY));
  for (const c of clients) {
    if (here.has(clientKey(c))) {
      r.unchanged++;
      continue;
    }
    here.add(clientKey(c));
    list.push(c);
    job.reconnect.push(c);
    r.added++;
  }
  await kv.set(RECONNECT_KEY, JSON.stringify(list.slice(-200)));
}

async function readOrNull(vault: VaultBackend, path: string) {
  try {
    return await vault.read(path);
  } catch (err) {
    if (err instanceof VaultNotFoundError) return null;
    throw err;
  }
}

const NOTES_SAVE_EVERY = 10;

async function applyNotes(
  job: BrainImportJob,
  path: string,
  data: Record<string, unknown>,
  ctx: ApplyContext
): Promise<boolean> {
  const r = counters(job, "notes");
  const notes = (Array.isArray(data.notes) ? data.notes : []).filter(
    (n): n is { p: string; c: string } =>
      isRecord(n) && typeof n.p === "string" && typeof n.c === "string"
  );
  const { kind, vault } = targetVault();
  let i = job.cursor?.file === path ? job.cursor.index : 0;
  let sinceSave = 0;
  for (; i < notes.length; i++) {
    if (ctx.now() >= ctx.deadline) {
      job.cursor = { file: path, index: i };
      return false;
    }
    const note = notes[i]!;
    try {
      validateVaultWritePath(note.p);
      if (kind === "kv" && Buffer.byteLength(note.c, "utf8") > KV_VAULT_LIMITS.maxNoteBytes) {
        throw new Error("larger than this storage accepts");
      }
      const here = await readOrNull(vault, note.p);
      if (here && (here.content === note.c || here.sha === versionOf(kind, note.c))) {
        r.unchanged++;
      } else if (here && job.strategy !== "replace") {
        r.kept++;
      } else {
        await vault.write(note.p, note.c, {
          message: "Brought over with Bring your brain",
          ...(here ? { expectedVersion: here.sha } : {}),
        });
        if (here) r.replaced++;
        else r.added++;
      }
    } catch (err) {
      r.failed++;
      warn(job, `${note.p}: ${toMsg(err)}`);
    }
    if (++sinceSave >= NOTES_SAVE_EVERY) {
      // Progress survives an interruption: at most these notes are looked at again.
      job.cursor = { file: path, index: i + 1 };
      sinceSave = 0;
      await getContextKVStore().set(IMPORT_JOB_KEY, JSON.stringify(job));
    }
  }
  return true;
}
