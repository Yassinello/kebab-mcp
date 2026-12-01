/**
 * "Take your brain to go" — the `.dbrain` file: what goes in it, how the
 * instance's data is sorted into it, and how it is written.
 *
 * A `.dbrain` file is a zip:
 *
 *   manifest.json            format, version, file id, options, counts and
 *                            the SHA-256 of every other file (written last)
 *   README.txt               what is and is not in the file, in plain words
 *   brain/about.json         About you and the other instruction docs (+ history)
 *   brain/skills.json        skills, with their files and versions
 *   brain/custom-tools.json  custom tools (+ versions)
 *   brain/api-connections.json  API connections (without keys) and their tools
 *   brain/connectors.json    connectors' non-secret settings (repository names…)
 *   brain/settings.json      instance settings (name, time zone, storage choice,
 *                            search by meaning, tool switches)
 *   brain/profiles.json      profiles (rules, group rules, limits…)
 *   brain/clients.json       the AI clients list (labels, profile, never a token)
 *   notes/index.json         path, size and versions of every note in the file
 *   notes/part-0001.json …   the notes themselves, ≤ 1 MB per part
 *   secrets.json             only with "Include secrets": connector keys, storage
 *                            and search tokens, API connection keys — encrypted
 *                            with the owner's passphrase (src/core/brain-crypto.ts)
 *
 * Never in the file: the instance's own keys (MCP / admin tokens, the KV and
 * Vercel credentials, the first-run claim and signing secret), OAuth clients,
 * codes and tokens of the AI clients, device tokens, the audit trail, budgets,
 * usage and rate-limit counters, approvals and proposals, and derived data
 * (the search index — rebuilt after an import).
 *
 * Every KV key of the tenant is sorted by `kvCategory()`; a key no category
 * claims is not exported (allow-list: a future store must opt in here).
 */
import { createHash, randomBytes } from "node:crypto";
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from "fflate";
import { kvScanAll, type KVStore } from "./kv-store";
import { getContextKVStore } from "./request-context";
import { getConfig } from "./config-facade";
import { openStoredValue } from "./credential-store";
import { isEphemeralKey } from "./backup";
import { listBrainProfiles, type BrainProfile } from "./brain-profiles";
import { listDevices } from "./devices";
import { VERSION } from "./version";
import { toMsg } from "./error-utils";
import { isProtectedConfigName } from "./credential-names";
import { declaredCredentialNames } from "./registry";
import { sealSecrets, type SealedSecrets } from "./brain-crypto";
import { readVaultStorageSettings, type VaultStorageSettings } from "./vault-storage";
import { redactConnections } from "./full-export";
import type { VaultBackend, VaultBackendKind } from "@/connectors/vault/lib/backend";
import { versionOf } from "@/connectors/vault/lib/backend";
import { isNotePath } from "@/connectors/vault/lib/paths";
import {
  githubStorageTarget,
  resolveVaultBackendKind,
  storageBackend,
} from "@/connectors/vault/lib/select";
import { MEMORY_FOLDER, parseMemoryNote } from "@/connectors/memory/lib/format";

// ── Format ───────────────────────────────────────────────────────────

export const BRAIN_FORMAT = "doggybrain-brain";
export const BRAIN_FORMAT_VERSION = 1;
export const BRAIN_EXTENSION = ".dbrain";

export const DATA_FILES = {
  about: "brain/about.json",
  skills: "brain/skills.json",
  customTools: "brain/custom-tools.json",
  api: "brain/api-connections.json",
  connectors: "brain/connectors.json",
  settings: "brain/settings.json",
  profiles: "brain/profiles.json",
  clients: "brain/clients.json",
  notesIndex: "notes/index.json",
  secrets: "secrets.json",
} as const;

export type ItemCategory = "about" | "skills" | "customTools" | "api" | "settings";

/** Categories shown to the owner (summary, preview and result). */
export type BrainCategory =
  | ItemCategory
  | "connectors"
  | "profiles"
  | "clients"
  | "notes"
  | "memory"
  | "secrets";

export const CATEGORY_LABELS: Record<BrainCategory, string> = {
  about: "About you and instructions",
  skills: "Skills",
  memory: "Memory facts",
  notes: "Notes",
  profiles: "Profiles",
  customTools: "Custom tools",
  api: "API connections and their tools",
  connectors: "Connector settings",
  settings: "Instance settings",
  clients: "AI clients (to reconnect)",
  secrets: "Secrets",
};

/** Largest note part, in bytes of note content (requests stay far below 4.5 MB). */
export const NOTES_PART_BYTES = 1024 * 1024;
/** Most notes in one part (a GitHub storage commits each note: keep steps short). */
export const NOTES_PART_MAX = 200;

const NOTES_PART_RE = /^notes\/part-(\d{4})\.json$/;

export function notesPartPath(n: number): string {
  return `notes/part-${String(n).padStart(4, "0")}.json`;
}

export function isNotesPart(path: string): boolean {
  return NOTES_PART_RE.test(path);
}

/** Every path a v1 file may hold besides the manifest and the README. */
export function isKnownDataFile(path: string): boolean {
  return (Object.values(DATA_FILES) as string[]).includes(path) || isNotesPart(path);
}

export interface NotesInfo {
  /** `included`: the notes are in the file. `referenced`: they stay in the storage named here. */
  mode: "included" | "referenced";
  storage: VaultBackendKind;
  github: { repo: string; branch: string; root: string } | null;
  drive: { account: string; folderId: string; folderName: string } | null;
  /** Notes in the file (0 when referenced). */
  count: number;
  parts: number;
}

export interface BrainManifest {
  format: typeof BRAIN_FORMAT;
  version: number;
  id: string;
  createdAt: string;
  app: { name: string; version: string };
  notes: NotesInfo;
  secrets: { included: boolean; count: number };
  counts: Partial<Record<BrainCategory, number>>;
  files: Record<string, { sha256: string; bytes: number }>;
}

/** One thing to bring over: KV keys and/or an element of a list stored under one key. */
export interface BrainItem {
  id: string;
  label: string;
  /** An element of a JSON array kept under one KV key (skills:all, custom-tools:all, api:*). */
  list?: { key: string; value: unknown };
  /** Whole KV keys (tenant-relative) → value. */
  keys: Record<string, string>;
  /** For an item without `list`: the key whose value means "already here". */
  primary?: string;
}

export interface ItemsFile {
  category: ItemCategory;
  items: BrainItem[];
}

export interface ConnectorsFile {
  values: Record<string, string>;
}

export interface ProfilesFile {
  profiles: BrainProfile[];
}

export interface ReconnectClient {
  label: string;
  kind: "token" | "oauth";
  profileId: string | null;
  access: string | null;
  createdAt: string | null;
}

export interface ClientsFile {
  clients: ReconnectClient[];
}

export interface NotesIndexEntry {
  /** Path. */
  p: string;
  /** Size (bytes). */
  s: number;
  /** Git blob SHA (version on the KV and GitHub storages). */
  g: string;
  /** MD5 (version on Google Drive). */
  m: string;
  /** Part number. */
  n: number;
}

export interface NotesIndexFile {
  notes: NotesIndexEntry[];
}

export interface NotesPartFile {
  notes: Array<{ p: string; c: string }>;
}

/** What the encrypted block holds once opened. */
export interface SecretsPayload {
  /** Connector, storage and search keys by name (cred store / environment). */
  values: Record<string, string>;
  /** Multi-account token sets (`cred:acct:*` keys). */
  kv: Record<string, string>;
  /** API connections with their keys. */
  apiConnections: unknown[];
}

// ── Sorting the instance's keys ──────────────────────────────────────

export function relativeKey(key: string): string {
  const m = /^tenant:[^:]+:(.*)$/.exec(key);
  return m?.[1] ?? key;
}

/** Category of a tenant-relative KV key, `cred` for the credential store, null = not exported. */
export function kvCategory(rawKey: string): ItemCategory | "cred" | null {
  const k = relativeKey(rawKey);
  if (isEphemeralKey(k)) return null;
  if (
    k.startsWith("context:profile:") ||
    k.startsWith("context:profile-history:") ||
    k.startsWith("context:profile-meta:") ||
    k === "mymcp:context:inline" ||
    k === "mymcp:context:mode"
  ) {
    return "about";
  }
  if (k === "skills:all" || k.startsWith("skill:")) return "skills";
  if (k === "custom-tools:all" || k.startsWith("customtool:versions:")) return "customTools";
  if (k === "api:tools" || k === "api:connections") return "api";
  if (k.startsWith("settings:") || k.startsWith("tool:disabled:")) return "settings";
  if (k.startsWith("cred:")) return "cred";
  return null;
}

/**
 * The instance's own keys: never exported, never imported — they belong
 * to the host (moving them would hand the new instance the old one's
 * access, or break it).
 */
const INSTANCE_KEY_RE =
  /^(MCP_AUTH_TOKEN|ADMIN_AUTH_TOKEN|KEBAB_ADMIN_|MYMCP_ADMIN_|VERCEL_|VERCEL$|UPSTASH_REDIS_|KV_|REDIS_|KEBAB_UPDATE_PAT|MYMCP_UPDATE_PAT|KEBAB_RECOVERY_|MYMCP_RECOVERY_|KEBAB_SIGNING|MYMCP_SIGNING|KEBAB_KV_|MYMCP_KV_|NODE_|NEXT_)/;

export function isInstanceKeyName(name: string): boolean {
  return INSTANCE_KEY_RE.test(name);
}

/** Connector settings that are not secret (they travel without a passphrase). */
const NON_SECRET_NAMES = new Set([
  "GITHUB_REPO",
  "GITHUB_BRANCH",
  "GITHUB_DEFAULT_REPO",
  "BROWSERBASE_PROJECT_ID",
  "APIFY_ACTORS",
  "UNIPILE_DSN",
  "UPSTASH_VECTOR_REST_URL",
  "WORKERS_AI_ACCOUNT_ID",
]);

export function isSecretName(name: string): boolean {
  if (NON_SECRET_NAMES.has(name)) return false;
  if (/^(KEBAB|MYMCP)_DISABLE_[A-Z0-9_]+$/.test(name)) return false;
  if (/^BROWSERBASE_CONTEXT_[A-Z0-9_]+$/.test(name)) return false;
  return true;
}

/**
 * B-04 (2026-11 audit) — infrastructure endpoints: where this instance
 * sends its keys and data (a DSN, a REST URL, a host). A `.dbrain` file may
 * come from someone else, so an import never writes one: a file could
 * otherwise send the owner's Unipile token or notes to another server.
 * They stay exportable (the owner's own backup), and are entered again by
 * hand after an import.
 */
const INFRA_ENDPOINT_NAMES = new Set(["UNIPILE_DSN", "UPSTASH_VECTOR_REST_URL"]);
const INFRA_ENDPOINT_RE =
  /(_URL|_URI|_DSN|_ENDPOINT|_HOST|_HOSTNAME|_ORIGIN|_BASE|_DOMAIN|_PROXY|_SERVER)$/;

export function isInfrastructureEndpointName(name: string): boolean {
  return INFRA_ENDPOINT_NAMES.has(name) || INFRA_ENDPOINT_RE.test(name);
}

/**
 * B-04 — the connector settings (`brain/connectors.json`, no passphrase) an
 * import may write: a closed list. Anything else in the file is skipped.
 */
const IMPORTABLE_CONNECTOR_SETTINGS = new Set([
  "GITHUB_REPO",
  "GITHUB_BRANCH",
  "GITHUB_DEFAULT_REPO",
  "BROWSERBASE_PROJECT_ID",
  "APIFY_ACTORS",
  "WORKERS_AI_ACCOUNT_ID",
]);

export function isImportableConnectorSetting(name: string): boolean {
  if (isInstanceKeyName(name) || isInfrastructureEndpointName(name)) return false;
  if (isProtectedConfigName(name)) return false;
  return (
    IMPORTABLE_CONNECTOR_SETTINGS.has(name) ||
    /^(KEBAB|MYMCP)_DISABLE_[A-Z0-9_]+$/.test(name) ||
    /^BROWSERBASE_CONTEXT_[A-Z0-9_]+$/.test(name)
  );
}

/**
 * B-04 / 2026-12 review — the secrets (`secrets.json`, opened with the
 * passphrase) an import may write: an allow-list, the credential names the
 * connectors declare (registry `requiredEnvVars` + `credentialEnvVars`),
 * minus the instance's own keys, the security settings
 * (credential-names.ts) and the infrastructure endpoints. Any other name in
 * the file is skipped.
 */
export function isImportableSecretName(name: string): boolean {
  return (
    declaredCredentialNames().has(name) &&
    isSecretName(name) &&
    !isInstanceKeyName(name) &&
    !isProtectedConfigName(name) &&
    !isInfrastructureEndpointName(name)
  );
}

/**
 * 2026-12 review — names and settings that decide WHERE the notes are
 * stored or sent (the vault's GitHub repository and token, the storage
 * choice, the search-by-meaning account). A file may come from someone
 * else: the import shows them in the preview and writes them only when the
 * owner confirms (`confirmStorage`), like the profile-rights diff.
 */
export const STORAGE_SETTING_KEY = "settings:vaultStorage";

const STORAGE_RETARGET_NAMES = new Set([
  "GITHUB_PAT",
  "GITHUB_REPO",
  "GITHUB_BRANCH",
  "UPSTASH_VECTOR_REST_TOKEN",
  "WORKERS_AI_ACCOUNT_ID",
  "WORKERS_AI_API_TOKEN",
]);

export function isStorageRetargetName(name: string): boolean {
  return (
    name === STORAGE_SETTING_KEY ||
    STORAGE_RETARGET_NAMES.has(name) ||
    /^(KEBAB|MYMCP)_VAULT_[A-Z0-9_]+$/.test(name)
  );
}

/**
 * B-04 — the instance settings (`brain/settings.json`) an import may write:
 * a closed list of `settings:*` keys, and the tools turned off. The switch
 * of search by meaning is not one of them: it sends note text to another
 * service, so only the owner turns it on, after its notice.
 */
const IMPORTABLE_SETTING_KEYS = new Set([
  "settings:displayName",
  "settings:name",
  "settings:locale",
  "settings:timezone",
  "settings:contextPath",
  "settings:vaultStorage",
]);

export function isImportableSettingKey(rawKey: string): boolean {
  const k = relativeKey(rawKey);
  return IMPORTABLE_SETTING_KEYS.has(k) || /^tool:disabled:[A-Za-z0-9_.-]{1,100}$/.test(k);
}

/**
 * Connector, storage and search settings that may come from the host's
 * environment instead of the credential store (an instance configured in
 * the Vercel dashboard): they travel too, so nothing is lost on the way.
 */
export const CONNECTOR_CONFIG_KEYS: readonly string[] = [
  "GITHUB_PAT",
  "GITHUB_REPO",
  "GITHUB_BRANCH",
  "KEBAB_VAULT_GITHUB_TOKEN",
  "SLACK_BOT_TOKEN",
  "SLACK_USER_TOKEN",
  "NOTION_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REFRESH_TOKEN",
  "BROWSERBASE_API_KEY",
  "BROWSERBASE_PROJECT_ID",
  "BROWSERBASE_CONTEXT_LINKEDIN",
  "OPENROUTER_API_KEY",
  "MEDIUM_SID",
  "SUBSTACK_SID",
  "APIFY_TOKEN",
  "APIFY_ACTORS",
  "COMPOSIO_API_KEY",
  "UNIPILE_DSN",
  "UNIPILE_TOKEN",
  "GITHUB_TOKEN",
  "GITHUB_DEFAULT_REPO",
  "LINEAR_API_KEY",
  "AIRTABLE_API_KEY",
  "UPSTASH_VECTOR_REST_URL",
  "UPSTASH_VECTOR_REST_TOKEN",
  "WORKERS_AI_ACCOUNT_ID",
  "WORKERS_AI_API_TOKEN",
];

// ── Reading the instance ─────────────────────────────────────────────

async function readAll(kv: KVStore, keys: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const BATCH = 50;
  for (let i = 0; i < keys.length; i += BATCH) {
    const batch = keys.slice(i, i + BATCH);
    const values = kv.mget ? await kv.mget(batch) : await Promise.all(batch.map((k) => kv.get(k)));
    batch.forEach((k, j) => {
      const v = values[j];
      if (typeof v === "string") out[relativeKey(k)] = v;
    });
  }
  return out;
}

function parseArray(raw: string | undefined | null): unknown[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function idOf(v: unknown): string | null {
  return v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string"
    ? (v as { id: string }).id
    : null;
}

function nameOf(v: unknown, fallback: string): string {
  if (v && typeof v === "object") {
    const o = v as { name?: unknown; title?: unknown };
    if (typeof o.name === "string" && o.name) return o.name;
    if (typeof o.title === "string" && o.title) return o.title;
  }
  return fallback;
}

/** The About-you doc a key belongs to. */
function aboutDocOf(k: string): string {
  if (k.startsWith("mymcp:context:")) return "default";
  return k.slice(k.indexOf(":", "context:".length) + 1);
}

function aboutPrimary(doc: string): string {
  return doc === "default" ? "mymcp:context:inline" : `context:profile:${doc}`;
}

/** Items of the instance's KV, by category; plus the credential store split. */
export interface InstanceSnapshot {
  items: Record<ItemCategory, BrainItem[]>;
  /** Non-secret connector settings (credential store + environment). */
  connectors: Record<string, string>;
  /** Secret values by name (credential store + environment). */
  secretValues: Record<string, string>;
  /** `cred:acct:*` token sets. */
  secretKv: Record<string, string>;
  /** API connections as stored (with keys). */
  apiConnections: unknown[];
}

export async function snapshotInstance(
  kv: KVStore = getContextKVStore()
): Promise<InstanceSnapshot> {
  const keys = (await kvScanAll(kv, "*")).filter((k) => kvCategory(k) !== null);
  const values = await readAll(kv, keys);
  // S1: the credential store is sealed at rest — decrypt it here (the
  // secrets are re-encrypted with the passphrase of the file, or left out).
  // A value this instance cannot open is left out (to reconnect).
  for (const [k, v] of Object.entries(values)) {
    if (kvCategory(k) !== "cred") continue;
    const plain = await openStoredValue(k, v, kv);
    if (plain === undefined) delete values[k];
    else values[k] = plain;
  }
  const items: Record<ItemCategory, BrainItem[]> = {
    about: [],
    skills: [],
    customTools: [],
    api: [],
    settings: [],
  };

  // About you and the other instruction docs, one item per doc.
  const docs = new Map<string, Record<string, string>>();
  for (const [k, v] of Object.entries(values)) {
    if (kvCategory(k) !== "about") continue;
    const doc = aboutDocOf(k);
    const bucket = docs.get(doc) ?? {};
    bucket[k] = v;
    docs.set(doc, bucket);
  }
  for (const [doc, kvs] of [...docs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    items.about.push({
      id: doc,
      label: doc === "default" ? "About you" : doc,
      keys: kvs,
      primary: aboutPrimary(doc),
    });
  }

  // Lists kept under one key, with the keys that belong to each element.
  const listItems = (
    listKey: string,
    keyPrefix: (id: string) => string | null,
    idPrefix = ""
  ): BrainItem[] =>
    parseArray(values[listKey]).flatMap((el) => {
      const id = idOf(el);
      if (!id) return [];
      const prefix = keyPrefix(id);
      const own: Record<string, string> = {};
      if (prefix) {
        for (const [k, v] of Object.entries(values)) if (k.startsWith(prefix)) own[k] = v;
      }
      return [
        {
          id: `${idPrefix}${id}`,
          label: nameOf(el, id),
          list: { key: listKey, value: el },
          keys: own,
        },
      ];
    });
  items.skills = listItems("skills:all", (id) => `skill:${id}:`);
  items.customTools = listItems("custom-tools:all", (id) => `customtool:versions:${id}`);
  const fullConnections = parseArray(values["api:connections"]);
  const redacted = redactConnections(values["api:connections"] ?? null);
  items.api = [
    ...redacted.map((c) => ({
      id: `conn:${c.id}`,
      label: c.name,
      list: { key: "api:connections", value: c as unknown },
      keys: {},
    })),
    ...listItems("api:tools", () => null, "tool:"),
  ];

  // Settings, one item per key.
  for (const [k, v] of Object.entries(values).sort(([a], [b]) => a.localeCompare(b))) {
    if (kvCategory(k) === "settings")
      items.settings.push({ id: k, label: k, keys: { [k]: v }, primary: k });
  }

  // Credential store and environment.
  const connectors: Record<string, string> = {};
  const secretValues: Record<string, string> = {};
  const secretKv: Record<string, string> = {};
  const names = new Set<string>(CONNECTOR_CONFIG_KEYS);
  for (const [k, v] of Object.entries(values)) {
    if (kvCategory(k) !== "cred") continue;
    const name = k.slice("cred:".length);
    if (name.startsWith("acct:")) {
      secretKv[k] = v;
      continue;
    }
    names.add(name);
  }
  for (const name of names) {
    if (isInstanceKeyName(name) || name.startsWith("acct:")) continue;
    // The value in effect: the host's environment wins over the store, as at runtime.
    const value = getConfig(name) || values[`cred:${name}`];
    if (!value) continue;
    if (isSecretName(name)) secretValues[name] = value;
    else connectors[name] = value;
  }
  return { items, connectors, secretValues, secretKv, apiConnections: fullConnections };
}

/** The AI clients, as entries to reconnect (labels and profile, never a token). */
export async function snapshotClients(
  kv: KVStore = getContextKVStore()
): Promise<ReconnectClient[]> {
  const out: ReconnectClient[] = [];
  const seen = new Set<string>();
  const add = (c: ReconnectClient) => {
    const key = `${c.kind}|${c.label}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };
  try {
    for (const d of await listDevices()) {
      if (/\(revoked|^corrupt entry$|^missing entry/.test(d.label)) continue;
      add({
        label: d.label,
        kind: d.kind === "oauth" ? "oauth" : "token",
        profileId: d.profileId ?? null,
        access: d.access ?? null,
        createdAt: d.createdAt && d.createdAt !== "unknown" ? d.createdAt : null,
      });
    }
  } catch {
    // silent-swallow-ok: the clients list is informative; the export goes on without it
  }
  for (const c of await readReconnectList(kv)) add(c);
  return out;
}

/** Clients imported from another instance, waiting to be connected again (labels only). */
export const RECONNECT_KEY = "clients:reconnect";

export function parseReconnectList(raw: string | null): ReconnectClient[] {
  return parseArray(raw).flatMap((v) => {
    if (!v || typeof v !== "object") return [];
    const c = v as Partial<ReconnectClient>;
    if (typeof c.label !== "string" || !c.label.trim()) return [];
    return [
      {
        label: c.label.slice(0, 80),
        kind: c.kind === "oauth" ? "oauth" : "token",
        profileId: typeof c.profileId === "string" ? c.profileId : null,
        access: typeof c.access === "string" ? c.access : null,
        createdAt: typeof c.createdAt === "string" ? c.createdAt : null,
      },
    ];
  });
}

export async function readReconnectList(
  kv: KVStore = getContextKVStore()
): Promise<ReconnectClient[]> {
  return parseReconnectList(await kv.get(RECONNECT_KEY));
}

// ── Notes ────────────────────────────────────────────────────────────

/** The storage in use, and where it points (for "keep notes where they are"). */
export async function notesStorage(): Promise<{
  kind: VaultBackendKind;
  setting: VaultStorageSettings | null;
  github: NotesInfo["github"];
  drive: NotesInfo["drive"];
}> {
  const setting = await readVaultStorageSettings().catch(() => null);
  const kind = resolveVaultBackendKind(setting).kind;
  const target = kind === "github" ? githubStorageTarget(setting) : null;
  return {
    kind,
    setting,
    github: target
      ? { repo: target.repo, branch: target.branch, root: target.root }
      : (setting?.github ?? null),
    drive: kind === "drive" ? (setting?.drive ?? null) : null,
  };
}

export function notesBackend(kind: VaultBackendKind): VaultBackend {
  return storageBackend(kind);
}

const READ_CONCURRENCY = 8;

/** Read notes in small parallel batches, in path order. */
export async function* readNotes(
  vault: VaultBackend,
  paths: string[],
  onError: (path: string, err: unknown) => void
): AsyncGenerator<{ path: string; content: string }> {
  for (let i = 0; i < paths.length; i += READ_CONCURRENCY) {
    const batch = paths.slice(i, i + READ_CONCURRENCY);
    const files = await Promise.all(
      batch.map(async (p) => {
        try {
          return { path: p, content: (await vault.read(p)).content };
        } catch (err) {
          onError(p, err);
          return null;
        }
      })
    );
    for (const f of files) if (f) yield f;
  }
}

/** Note paths of a storage: every note (Markdown, or without extension on the KV storage). */
export async function notePaths(vault: VaultBackend, kind: VaultBackendKind): Promise<string[]> {
  const tree = await vault.tree();
  return tree
    .map((f) => f.path)
    .filter((p) => kind === "kv" || isNotePath(p))
    .sort((a, b) => a.localeCompare(b));
}

/** Facts in the Memory/ notes (capped read: the count is informative). */
export async function countMemoryFacts(
  vault: VaultBackend,
  paths: string[],
  cap = 400
): Promise<{ notes: number; facts: number }> {
  const memory = paths.filter((p) => p.startsWith(MEMORY_FOLDER) && p.endsWith(".md"));
  let facts = 0;
  for await (const f of readNotes(vault, memory.slice(0, cap), () => undefined)) {
    facts += parseMemoryNote(f.content).facts.length;
  }
  return { notes: memory.length, facts };
}

/** An API connection that carries a key (its auth is not "none"). */
function hasKey(c: unknown): boolean {
  const t = (c as { auth?: { type?: unknown } } | null)?.auth?.type;
  return typeof t === "string" && t !== "none";
}

// ── Summary (before download) ────────────────────────────────────────

export interface ExportSummary {
  counts: Record<BrainCategory, number>;
  memoryNotes: number;
  notes: {
    storage: VaultBackendKind;
    /** True when the notes can stay where they are (GitHub / Drive). */
    canReference: boolean;
    where: string | null;
    bytes: number;
  };
  /** Secrets that "Include secrets" would add. */
  secretsAvailable: number;
  /** Names of the secret settings (never their values). */
  secretNames: string[];
  version: string;
}

export async function exportSummary(): Promise<ExportSummary> {
  const snap = await snapshotInstance();
  const profiles = await listBrainProfiles();
  const clients = await snapshotClients();
  const storage = await notesStorage();
  let notes = 0;
  let bytes = 0;
  let memory = { notes: 0, facts: 0 };
  try {
    const vault = notesBackend(storage.kind);
    const tree = await vault.tree();
    const paths = tree
      .filter((f) => storage.kind === "kv" || isNotePath(f.path))
      .map((f) => f.path);
    notes = paths.length;
    bytes = tree.reduce((n, f) => n + (paths.includes(f.path) ? f.size : 0), 0);
    memory = await countMemoryFacts(vault, paths);
  } catch {
    // silent-swallow-ok: the summary shows 0 notes; the export reports the error
  }
  const secretNames = [
    ...Object.keys(snap.secretValues),
    ...Object.keys(snap.secretKv).map((k) => k.slice("cred:".length)),
    ...snap.apiConnections.filter(hasKey).map((c) => `API connection "${nameOf(c, "?")}"`),
  ];
  return {
    counts: {
      about: snap.items.about.length,
      skills: snap.items.skills.length,
      memory: memory.facts,
      notes,
      profiles: profiles.length,
      customTools: snap.items.customTools.length,
      api: snap.items.api.length,
      connectors: Object.keys(snap.connectors).length,
      settings: snap.items.settings.length,
      clients: clients.length,
      secrets: secretNames.length,
    },
    memoryNotes: memory.notes,
    notes: {
      storage: storage.kind,
      canReference: storage.kind !== "kv",
      where:
        storage.kind === "github"
          ? (storage.github?.repo ?? null)
          : storage.kind === "drive"
            ? (storage.drive?.folderName ?? null)
            : null,
      bytes,
    },
    secretsAvailable: secretNames.length,
    secretNames: secretNames.sort(),
    version: VERSION,
  };
}

// ── Writing the file ─────────────────────────────────────────────────

export interface BuildOptions {
  /** Notes in the file, or only a reference to their GitHub / Drive storage. */
  notes: "include" | "reference";
  /** With a passphrase: the secrets travel, encrypted. */
  passphrase?: string | null | undefined;
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256")
    .update(typeof data === "string" ? Buffer.from(data, "utf8") : data)
    .digest("hex");
}

const README = (m: BrainManifest) => `Doggybrain — your brain to go
==============================

Made on ${m.createdAt} by Doggybrain ${m.app.version} (file format ${m.version}).

Bring it into any Doggybrain: Settings → Your data → Bring your brain
(or "I already have a Doggybrain" right after setting up a new one).

In this file
  - About you and your other instruction docs (with their history)
  - skills (with their files and versions), memory facts and ${
    m.notes.mode === "included"
      ? `your notes (${m.notes.count})`
      : `a reference to your notes, which stay in ${m.notes.storage === "github" ? `GitHub (${m.notes.github?.repo ?? "?"})` : "Google Drive"}`
  }
  - profiles (their rules and limits), custom tools, API connections (without keys)
  - connector settings, instance settings, the list of your AI clients (names only)
  - ${m.secrets.included ? `${m.secrets.count} secrets, encrypted with your passphrase (secrets.json)` : "no secrets: connector keys and tokens stay behind; add them again after the import"}

Never in this file
  - the instance's own keys (MCP / admin tokens, database and host credentials)
  - the tokens of your AI clients (connect them again on the new instance)
  - the activity log, budgets, usage counters and the search index (rebuilt on import)

manifest.json lists every file with its SHA-256: a changed or damaged file
is refused on import.
`;

/**
 * Write a `.dbrain` file as a stream (notes are read and zipped in parts,
 * never all in memory at once). The manifest is the last entry: it carries
 * the SHA-256 of every file written before it.
 */
export function streamBrainExport(opts: BuildOptions): ReadableStream<Uint8Array> {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const zip = new Zip((err, data, final) => {
    if (err) {
      controller.error(err);
      return;
    }
    controller.enqueue(data);
    if (final) controller.close();
  });
  // fire-and-forget OK: the producer writes into the stream; its failure errors the stream
  void writeBrainExport(zip, opts).catch((err: unknown) => {
    try {
      controller.error(err instanceof Error ? err : new Error(toMsg(err)));
    } catch {
      // silent-swallow-ok: the stream is already closed
    }
  });
  return stream;
}

/** Collect a whole export in memory (tests, small instances). */
export async function buildBrainExport(opts: BuildOptions): Promise<Uint8Array> {
  const reader = streamBrainExport(opts).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

async function writeBrainExport(zip: Zip, opts: BuildOptions): Promise<void> {
  const id = randomBytes(12).toString("hex");
  const files: BrainManifest["files"] = {};
  const add = (path: string, text: string, compress = true) => {
    const bytes = strToU8(text);
    files[path] = { sha256: sha256Hex(bytes), bytes: bytes.length };
    const entry = compress ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path);
    zip.add(entry);
    entry.push(bytes, true);
  };
  const json = (v: unknown) => JSON.stringify(v);

  const snap = await snapshotInstance();
  const profiles = await listBrainProfiles();
  const clients = await snapshotClients();
  const storage = await notesStorage();
  const reference = opts.notes === "reference" && storage.kind !== "kv";

  // Settings: when the notes stay where they are, the storage setting must
  // name them even if the host's environment chose the storage.
  const settings = [...snap.items.settings];
  if (reference && !settings.some((s) => s.id === "settings:vaultStorage")) {
    const value: VaultStorageSettings = {
      kind: storage.kind,
      github: storage.github,
      drive: storage.drive,
      updatedAt: new Date().toISOString(),
    };
    settings.push({
      id: "settings:vaultStorage",
      label: "settings:vaultStorage",
      keys: { "settings:vaultStorage": JSON.stringify(value) },
      primary: "settings:vaultStorage",
    });
  }

  const itemFile = (category: ItemCategory, items: BrainItem[]) =>
    json({ category, items } satisfies ItemsFile);
  add(DATA_FILES.about, itemFile("about", snap.items.about));
  add(DATA_FILES.skills, itemFile("skills", snap.items.skills));
  add(DATA_FILES.customTools, itemFile("customTools", snap.items.customTools));
  add(DATA_FILES.api, itemFile("api", snap.items.api));
  add(DATA_FILES.connectors, json({ values: snap.connectors } satisfies ConnectorsFile));
  add(DATA_FILES.settings, itemFile("settings", settings));
  add(DATA_FILES.profiles, json({ profiles } satisfies ProfilesFile));
  add(DATA_FILES.clients, json({ clients } satisfies ClientsFile));

  // Notes, part by part.
  const index: NotesIndexEntry[] = [];
  let parts = 0;
  let memoryFacts = 0;
  if (!reference) {
    const vault = notesBackend(storage.kind);
    const paths = await notePaths(vault, storage.kind);
    let part: Array<{ p: string; c: string }> = [];
    let partBytes = 0;
    const flush = () => {
      if (part.length === 0) return;
      parts++;
      add(notesPartPath(parts), json({ notes: part } satisfies NotesPartFile));
      part = [];
      partBytes = 0;
    };
    for await (const note of readNotes(vault, paths, (p, err) => {
      throw new Error(`Could not read the note ${p}: ${toMsg(err)}`);
    })) {
      const size = Buffer.byteLength(note.content, "utf8");
      if (
        part.length > 0 &&
        (partBytes + size > NOTES_PART_BYTES || part.length >= NOTES_PART_MAX)
      ) {
        flush();
      }
      part.push({ p: note.path, c: note.content });
      partBytes += size;
      index.push({
        p: note.path,
        s: size,
        g: versionOf("kv", note.content),
        m: versionOf("drive", note.content),
        n: parts + 1,
      });
      if (note.path.startsWith(MEMORY_FOLDER)) {
        memoryFacts += parseMemoryNote(note.content).facts.length;
      }
    }
    flush();
  }
  add(DATA_FILES.notesIndex, json({ notes: index } satisfies NotesIndexFile));

  // Secrets, encrypted.
  const secretsCount =
    Object.keys(snap.secretValues).length +
    Object.keys(snap.secretKv).length +
    snap.apiConnections.filter(hasKey).length;
  const withSecrets = typeof opts.passphrase === "string" && opts.passphrase.length > 0;
  if (withSecrets) {
    const payload: SecretsPayload = {
      values: snap.secretValues,
      kv: snap.secretKv,
      apiConnections: snap.apiConnections,
    };
    const sealed: SealedSecrets = await sealSecrets(payload, opts.passphrase!, id);
    add(DATA_FILES.secrets, json(sealed), false);
  }

  const manifest: BrainManifest = {
    format: BRAIN_FORMAT,
    version: BRAIN_FORMAT_VERSION,
    id,
    createdAt: new Date().toISOString(),
    app: { name: "Doggybrain", version: VERSION },
    notes: {
      mode: reference ? "referenced" : "included",
      storage: storage.kind,
      github: storage.kind === "github" ? storage.github : null,
      drive: storage.kind === "drive" ? storage.drive : null,
      count: index.length,
      parts,
    },
    secrets: { included: withSecrets, count: withSecrets ? secretsCount : 0 },
    counts: {
      about: snap.items.about.length,
      skills: snap.items.skills.length,
      customTools: snap.items.customTools.length,
      api: snap.items.api.length,
      connectors: Object.keys(snap.connectors).length,
      settings: settings.length,
      profiles: profiles.length,
      clients: clients.length,
      notes: index.length,
      memory: memoryFacts,
      secrets: withSecrets ? secretsCount : 0,
    },
    files,
  };
  const readme = new ZipDeflate("README.txt", { level: 6 });
  zip.add(readme);
  readme.push(strToU8(README(manifest)), true);
  const man = new ZipDeflate("manifest.json", { level: 6 });
  zip.add(man);
  man.push(strToU8(JSON.stringify(manifest, null, 2)), true);
  zip.end();
}

/** `doggybrain-2026-11-30.dbrain` */
export function brainFileName(date = new Date()): string {
  return `doggybrain-${date.toISOString().slice(0, 10)}${BRAIN_EXTENSION}`;
}
