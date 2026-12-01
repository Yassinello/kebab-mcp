/**
 * AGT-08 (personal brain spec §7.4, §7.5 rules 6-8) — the vault as one
 * caller may see it.
 *
 * `scopedVaultBackend(inner, scope)` wraps the storage backend handed to the
 * vault tools and to the `vault://` resources. Every method of
 * `VaultBackend` is defined here, the two optional ones included (a test
 * enumerates the interface's keys, so a method added to it without a rule
 * fails the suite):
 *
 *   - `write`, `delete`, `move` (both ends) need the path inside a write
 *     folder (`vaultWrite`) whenever the caller has one, and ALWAYS for an
 *     `assist` device (no folder = no write). An `assist` device can never
 *     write `Memory/` or the profile note (rule 7), whatever its folders;
 *     each of its writes counts against its `vaultWrites` budget and
 *     carries `agent: <device label>` in its frontmatter, with `provenance`
 *     forced to `assistant` — or kept `external` when the note or the new
 *     content says so (rule 6, never downgraded).
 *   - `read`, `list`, `tree`, `search`, `recent`, `stats`, `linkCandidates`,
 *     `dueCandidates` only see the read folders (`vaultRead`, plus the write
 *     folders) when the caller has read folders.
 *   - Rule 8: notes under `Agents/` are left out of `tree` (hence the
 *     `vault://` resource listing and the tree scans of `vault_due` and
 *     `vault_backlinks`), `search`, `recent`, `linkCandidates` and
 *     `dueCandidates` for every token whose own folders do not contain them.
 *     `read` by explicit path still works (the tools frame such notes as
 *     untrusted, see src/core/untrusted-content.ts), and so does `list`.
 *
 * Paths are normalised before any comparison (src/core/vault-zones.ts); for
 * a zoned caller the normalised path is the one handed to the storage.
 *
 * Unscoped (the backend is returned as is): server code, the dashboard and
 * `my_context` (no MCP caller, or no token — the owner on loopback). A
 * caller without folders that is not `assist` keeps exactly the legacy
 * behaviour, except that other agents' notes leave its listings.
 */
import { getInstanceConfigAsync } from "@/core/config";
import { VaultNotFoundError } from "@/core/connector-errors";
import { getCallerMeta, type CallerMeta } from "@/core/token-scope";
import type { AccessLevel } from "@/core/access-levels";
import {
  assistBudgetLimit,
  budgetRefusalText,
  consumeBudget,
  type BudgetOutcome,
} from "@/core/budgets";
import {
  DEFAULT_CONTEXT_PATH,
  isAgentsPath,
  isFolderAboveZone,
  isFolderInZone,
  isInZone,
  isMemoryPath,
  isProfileNotePath,
  isReservedForAssist,
  normalizeZoneFolder,
  normalizeZonePath,
  VaultZonePathError,
} from "@/core/vault-zones";
import { decideToolAccess, type AccessGatedTool } from "@/core/tool-access";
import { toolGateContext } from "@/core/tool-gate-context";
import { shouldPropose } from "@/core/tool-rules";
import { computeStats, type VaultBackend } from "./backend";
import { noteProvenance, parseNoteFrontmatter, setFrontmatterFields } from "./provenance";
import { getVaultBackend } from "./select";

/** A vault operation refused by the caller's zones. */
export class VaultZoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultZoneError";
  }
}

/** What the wrapper knows about the caller. */
export interface VaultCallerScope {
  access: AccessLevel;
  /** Normalised write folders. `null` = none set. */
  write: readonly string[] | null;
  /** Normalised read folders. `null` = none set (no read restriction). */
  read: readonly string[] | null;
  /** Written into `agent:` by an `assist` device (its label, else its id). */
  agentLabel: string;
  /** Budget key (stable device id). */
  deviceId: string;
  /** `assist` only: today's `vaultWrites` ceiling. */
  vaultWritesLimit: number | null;
  /**
   * B-01 (2026-11 audit): paths the generic write tools may not touch
   * because the brain tool that owns them is not "Always allow" for this
   * caller — `memory`: `Memory/` (memory_remember), `profile`: the profile
   * note (my_context_update). The value says why ("approval": the owner
   * approves each change, "blocked": the profile refuses it). Absent for
   * `assist`, which never writes either (rule 7).
   */
  reserved?: { memory?: ReservedReason; profile?: ReservedReason };
}

/** Why a brain path is reserved for a caller (B-01). */
export type ReservedReason = "approval" | "blocked";

/** The brain tools that own a vault path, as the gate sees them (B-01). */
const BRAIN_PATH_OWNERS: Record<
  "memory" | "profile",
  { tool: AccessGatedTool & { name: string }; connectorId: string }
> = {
  memory: {
    tool: { name: "memory_remember", destructive: true, memoryWrite: true, effect: "memory" },
    connectorId: "memory",
  },
  profile: {
    tool: { name: "my_context_update", destructive: true, memoryWrite: true, effect: "memory" },
    connectorId: "context",
  },
};

/**
 * B-01 — whether the caller may write what this brain tool owns directly
 * (null), or why not: the tool proposes or needs approval ("approval"), or
 * the gate refuses it ("blocked").
 */
function brainPathReason(meta: CallerMeta, owner: "memory" | "profile"): ReservedReason | null {
  const { tool, connectorId } = BRAIN_PATH_OWNERS[owner];
  if (shouldPropose(tool.name, meta)) return "approval";
  const decision = decideToolAccess(tool, toolGateContext(meta), connectorId);
  if (!decision.allowed) return "blocked";
  return decision.approval ? "approval" : null;
}

/** Hooks, for tests. */
export interface ScopedVaultDeps {
  /** The vault path of the profile note. Default: the instance setting. */
  contextPath?: () => Promise<string>;
  /** Count one vault write. Default: `consumeBudget` in the root namespace. */
  consumeVaultWrite?: (deviceId: string, limit: number) => Promise<BudgetOutcome>;
}

function normalizeFolders(list: readonly string[] | null | undefined): string[] | null {
  if (list === null || list === undefined) return null;
  const out: string[] = [];
  for (const f of list) {
    try {
      out.push(normalizeZoneFolder(f));
    } catch {
      // silent-swallow-ok: a folder that cannot be normalised grants nothing
      // (fail closed: dropping it narrows the zone).
    }
  }
  return out;
}

/**
 * The scope of an MCP caller, or `null` (unscoped) outside an MCP request
 * or for a request without a token.
 */
export function vaultScopeOf(meta: CallerMeta | null | undefined): VaultCallerScope | null {
  if (!meta || !meta.tokenId) return null;
  const deviceId = meta.deviceId ?? meta.tokenId;
  const scope: VaultCallerScope = {
    access: meta.access,
    write: normalizeFolders(meta.vaultWrite),
    read: normalizeFolders(meta.vaultRead),
    agentLabel: meta.label || deviceId,
    deviceId,
    vaultWritesLimit:
      meta.access === "assist" ? assistBudgetLimit(meta.budgets, "vaultWrites") : null,
  };
  // B-01: `assist` never writes Memory/ or the profile note (rule 7); every
  // other caller only when the brain tool that owns them is "Always allow".
  if (meta.access !== "assist") {
    const memory = brainPathReason(meta, "memory");
    const profile = brainPathReason(meta, "profile");
    if (memory || profile) {
      scope.reserved = { ...(memory ? { memory } : {}), ...(profile ? { profile } : {}) };
    }
  }
  return scope;
}

async function defaultContextPath(): Promise<string> {
  const cfg = await getInstanceConfigAsync();
  return cfg.contextPath || DEFAULT_CONTEXT_PATH;
}

/**
 * MSR-06: what one caller may see of the vault — the read rules of the
 * wrapper below, shared with the search index (`vault_search` applies them
 * to the index before ranking and counting).
 *
 *   - `visible(path)`: listed by tree/search/recent (readable, and not
 *     another agent's note under `Agents/`);
 *   - `canRead(path)`: a normalised path inside the read folders (or no
 *     read restriction);
 *   - `folder(f)`: the folder argument to use for a listing, and whether it
 *     is allowed at all (throws `VaultZonePathError` on a malformed folder).
 *
 * `scope === null` (server code, the owner on loopback) sees everything.
 */
export interface VaultReadFilter {
  visible(path: string): boolean;
  canRead(path: string): boolean;
  folder(folder: string | undefined): { arg: string | undefined; ok: boolean };
  /**
   * MSR-06: the folders the caller may read (with a trailing slash), or null
   * when no read zone applies. A pre-filter for stores that filter on
   * metadata (the vector index); `visible` stays the rule.
   */
  readPrefixes: string[] | null;
}

export function vaultReadFilter(scope: VaultCallerScope | null): VaultReadFilter {
  if (scope === null) {
    return {
      visible: () => true,
      canRead: () => true,
      folder: (f) => ({ arg: f, ok: true }),
      readPrefixes: null,
    };
  }
  const s = scope;
  const zonedWrites = s.access === "assist" || s.write !== null;
  const zonedReads = s.read !== null;
  const zoned = zonedWrites || zonedReads;

  /** In one of the caller's own folders (read or write). */
  function own(p: string): boolean {
    return (s.read !== null && isInZone(p, s.read)) || (s.write !== null && isInZone(p, s.write));
  }

  function canRead(p: string): boolean {
    return s.read === null || own(p);
  }

  return {
    canRead,
    readPrefixes: zonedReads ? [...new Set([...(s.read ?? []), ...(s.write ?? [])])] : null,
    visible(path: string): boolean {
      // Legacy caller (no folder, not assist): only other agents' notes leave
      // the listings; stored paths are compared as they are.
      if (!zoned) return !isAgentsPath(path);
      let p: string;
      try {
        p = normalizeZonePath(path);
      } catch {
        // silent-swallow-ok: a stored path that cannot be normalised is not
        // listed to a scoped caller.
        return false;
      }
      if (!canRead(p)) return false;
      return !isAgentsPath(p) || own(p);
    },
    folder(folder: string | undefined) {
      if (!zonedReads) return { arg: folder, ok: true };
      const f = normalizeZonePath(folder ?? "");
      const zone = [...(s.read ?? []), ...(s.write ?? [])];
      const ok = isFolderInZone(f, zone) || isFolderAboveZone(f, zone);
      return { arg: f === "" ? undefined : f, ok };
    },
  };
}

/** Wrap `inner` for one caller. `scope === null` returns `inner` itself. */
export function scopedVaultBackend(
  inner: VaultBackend,
  scope: VaultCallerScope | null,
  deps: ScopedVaultDeps = {}
): VaultBackend {
  if (scope === null) return inner;
  const s = scope;
  const isAssist = s.access === "assist";
  const zonedWrites = isAssist || s.write !== null;
  const zonedReads = s.read !== null;
  const zoned = zonedWrites || zonedReads;
  const contextPath = deps.contextPath ?? defaultContextPath;
  const consumeVaultWrite =
    deps.consumeVaultWrite ??
    ((deviceId: string, limit: number) => consumeBudget({ deviceId, kind: "vaultWrites", limit }));

  /** Normalise for comparison; the error is the caller's, not the storage's. */
  function norm(path: string): string {
    try {
      return normalizeZonePath(path);
    } catch (err) {
      if (err instanceof VaultZonePathError) throw new VaultZoneError(err.message);
      throw err;
    }
  }

  const filter = vaultReadFilter(s);
  const visible = filter.visible;
  const canRead = filter.canRead;

  /**
   * The folder a listing is asked for, or `null` when it lies outside the
   * read folders. `undefined` folder = the root.
   */
  function listedFolder(folder: string | undefined): { arg: string | undefined; ok: boolean } {
    try {
      return filter.folder(folder);
    } catch (err) {
      if (err instanceof VaultZonePathError) throw new VaultZoneError(err.message);
      throw err;
    }
  }

  const readable = (): string[] => [...(s.read ?? []), ...(s.write ?? [])];

  function outside(what: string): VaultZoneError {
    return new VaultZoneError(
      `${what} is outside this client's vault folders. The owner sets them in Doggybrain → Profiles (Accounts & data).`
    );
  }

  function readPath(path: string): string {
    if (!zonedReads) return zoned ? norm(path) : path;
    const p = norm(path);
    if (!canRead(p)) throw outside(`"${p}"`);
    return p;
  }

  /** B-01: a path whose brain tool is not "Always allow" for this caller. */
  async function refuseReserved(path: string): Promise<void> {
    const r = s.reserved;
    if (!r || (!r.memory && !r.profile)) return;
    let p: string;
    try {
      p = normalizeZonePath(path);
    } catch {
      // silent-swallow-ok: compared as given (the storage refuses a bad path).
      p = path.replace(/^(\.\/|\/)+/, "");
    }
    const why = (reason: ReservedReason, tool: string, what: string) =>
      reason === "approval"
        ? `"${p}" is ${what}: for this client, ${tool} needs the owner's approval, so this path is written only through ${tool} (the change becomes a proposal or an approval request), never with a generic vault write.`
        : `"${p}" is ${what}, and ${tool} is blocked by this client's profile: it cannot write there. The owner can change it in Doggybrain → Profiles.`;
    if (r.memory && isMemoryPath(p)) {
      throw new VaultZoneError(why(r.memory, "memory_remember", "in Memory/ (remembered facts)"));
    }
    if (r.profile && isProfileNotePath(p, await contextPath())) {
      throw new VaultZoneError(why(r.profile, "my_context_update", "the profile note (About you)"));
    }
  }

  async function writePath(path: string): Promise<string> {
    await refuseReserved(path);
    if (!zonedWrites) return path;
    const p = norm(path);
    if (!s.write || s.write.length === 0) {
      throw new VaultZoneError(
        "This client has no vault write folder: it cannot write, move or delete notes. The owner can give it one (for example Agents/<name>/) in Doggybrain → Profiles (Accounts & data)."
      );
    }
    if (!isInZone(p, s.write)) throw outside(`"${p}"`);
    if (isAssist && isReservedForAssist(p, await contextPath())) {
      throw new VaultZoneError(
        `"${p}" is reserved (Memory/ and the profile note): a client whose profile is Asks first can never write it.`
      );
    }
    return p;
  }

  async function chargeWrite(): Promise<void> {
    if (!isAssist) return;
    const limit = s.vaultWritesLimit ?? assistBudgetLimit(null, "vaultWrites");
    const outcome = await consumeVaultWrite(s.deviceId, limit);
    if (!outcome.ok) throw new VaultZoneError(budgetRefusalText("vaultWrites", outcome));
  }

  /** Rule 6: the frontmatter an `assist` write always carries. */
  async function markForAssist(p: string, content: string): Promise<string> {
    let existingExternal = false;
    try {
      existingExternal = noteProvenance((await inner.read(p)).content) === "external";
    } catch (err) {
      // A new note has no provenance to keep; any other error fails closed.
      if (!(err instanceof VaultNotFoundError)) throw err;
    }
    const declared = parseNoteFrontmatter(content)?.provenance;
    const declaredExternal =
      typeof declared === "string" && declared.trim().toLowerCase() === "external";
    const marked = setFrontmatterFields(content, {
      provenance: existingExternal || declaredExternal ? "external" : "assistant",
      agent: s.agentLabel,
    });
    // B-03: what is stored must read back with this client's label, or the
    // note would lose its untrusted framing.
    if (parseNoteFrontmatter(marked)?.agent !== s.agentLabel) {
      throw new VaultZoneError(
        "The note's frontmatter cannot carry this client's label (agent:). Write it without YAML anchors or aliases."
      );
    }
    return marked;
  }

  const wrapped: VaultBackend = {
    kind: inner.kind,

    async read(path) {
      return inner.read(readPath(path));
    },

    async write(path, content, opts) {
      const p = await writePath(path);
      const body = isAssist ? await markForAssist(p, content) : content;
      await chargeWrite();
      return inner.write(p, body, opts);
    },

    async delete(path, opts) {
      const p = await writePath(path);
      await chargeWrite();
      return inner.delete(p, opts);
    },

    async move(from, to, opts) {
      const f = await writePath(from);
      const t = await writePath(to);
      await chargeWrite();
      return inner.move(f, t, opts);
    },

    async list(folder) {
      if (!zonedReads) return inner.list(zoned && folder !== undefined ? norm(folder) : folder);
      const { arg, ok } = listedFolder(folder);
      if (!ok) throw outside(`Folder "${folder ?? "/"}"`);
      const zone = readable();
      const entries = await inner.list(arg);
      return entries.filter((e) => {
        // A file listed by its folder stays visible, under Agents/ too
        // (explicit browsing, like a read by path).
        if (e.type === "file") return canReadPathSafe(e.path);
        let d: string;
        try {
          d = normalizeZonePath(e.path);
        } catch {
          // silent-swallow-ok: an unreadable folder name is not listed.
          return false;
        }
        return isFolderInZone(d, zone) || isFolderAboveZone(d, zone);
      });
    },

    async tree(folder) {
      const { arg, ok } = listedFolder(folder);
      if (!ok) throw outside(`Folder "${folder ?? "/"}"`);
      const files = await inner.tree(zonedReads ? arg : folder);
      return files.filter((f) => visible(f.path));
    },

    async search(query, opts) {
      const { arg, ok } = listedFolder(opts.folder);
      if (!ok) {
        return {
          results: [],
          totalCount: 0,
          method: inner.kind === "kv" ? "kv_index" : "tree_grep",
        };
      }
      const out = await inner.search(query, zonedReads ? { ...opts, folder: arg } : opts);
      const results = out.results.filter((r) => visible(r.path));
      const removed = out.results.length - results.length;
      return { ...out, results, totalCount: Math.max(results.length, out.totalCount - removed) };
    },

    async recent(limit, opts) {
      const { arg, ok } = listedFolder(opts?.folder);
      if (!ok) return [];
      const notes = await inner.recent(limit, zonedReads && opts ? { ...opts, folder: arg } : opts);
      return notes.filter((n) => visible(n.path));
    },

    async stats(folder) {
      // Without read folders the aggregate is the legacy one.
      if (!zonedReads) return inner.stats(folder);
      return computeStats(await wrapped.tree(folder));
    },

    async health() {
      return inner.health();
    },

    // The two optional methods are ALWAYS defined: with the backend's index
    // when it has one, else as the same tree scan the tools fall back to.
    async linkCandidates(path) {
      if (inner.linkCandidates) {
        return (await inner.linkCandidates(path)).filter((p) => visible(p));
      }
      return (await wrapped.tree()).map((f) => f.path);
    },

    async dueCandidates(folder) {
      if (inner.dueCandidates) {
        const { arg, ok } = listedFolder(folder);
        if (!ok) return [];
        return (await inner.dueCandidates(zonedReads ? arg : folder)).filter((p) => visible(p));
      }
      return (await wrapped.tree(folder)).map((f) => f.path);
    },
  };

  /** A file entry of `list`: readable (other agents' notes stay listable by folder). */
  function canReadPathSafe(path: string): boolean {
    try {
      return canRead(normalizeZonePath(path));
    } catch {
      // silent-swallow-ok: not listed.
      return false;
    }
  }

  return wrapped;
}

/**
 * The vault backend for the current MCP caller: what the vault tools and
 * the `vault://` resources use. Server code that acts for the owner
 * (`my_context`, the dashboard, exports) keeps `getVaultBackend()`.
 */
export function getCallerVaultBackend(opts: { owner?: "memory" } = {}): VaultBackend {
  const scope = vaultScopeOf(getCallerMeta());
  // B-01: the memory tools write Memory/ themselves (their own gate and
  // proposals already applied): the reservation is for the other tools.
  if (opts.owner === "memory" && scope?.reserved?.memory) {
    const { memory: _m, ...rest } = scope.reserved;
    scope.reserved = rest;
  }
  return scopedVaultBackend(getVaultBackend(), scope);
}
