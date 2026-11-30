"use client";

/**
 * Memory spec v2, lot 2 (MST-01..MST-04): Memory → Storage.
 *
 * - Where the notes are stored now, and why: the choice made here, or an
 *   environment variable of the host, which wins (MST-01) — then the screen
 *   says which one and how to hand the choice back to this screen.
 * - Three storages (MST-02): the Doggybrain database (nothing to set up), a
 *   GitHub repository (fine-grained token, repository picked from the list
 *   GitHub returns, optional folder, "Test access") and Google Drive (the
 *   Google connector's account, with storage access; a folder picked or
 *   created here; "Test access"). Secrets are never shown again.
 * - Moving the notes (MST-03): a report first (new notes, notes that differ,
 *   identical ones), then the copy with its progress — it keeps going while
 *   this page is open and resumes when it is opened again — then the switch.
 * - Help for Obsidian (MST-04): GitHub (clone + Obsidian Git) and Drive
 *   (Google Drive for desktop), with the warning that both write the same
 *   files.
 *
 * API: /api/admin/vault/storage.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { formatRelativeTime } from "@/core/relative-time";
import { StatusBadge } from "../../components/list-rows";

type Kind = "kv" | "github" | "drive";

interface MoveJob {
  id: string;
  from: Kind;
  to: Kind;
  switchAfter: boolean;
  phase: "compare" | "ready" | "copy" | "switch" | "index" | "done";
  conflictFolder: string;
  finishedAt: string | null;
  report: {
    sourceNotes: number;
    targetNotes: number;
    toCopy: number;
    bytesToCopy: number;
    conflicts: number;
    toCompare: number;
    unchanged: number;
    skipped: number;
    tooLarge: number;
    samples: {
      conflicts: string[];
      skipped: Array<{ path: string; reason: string }>;
      tooLarge: string[];
    };
  };
  items: number;
  progress: {
    done: number;
    total: number;
    copied: number;
    replaced: number;
    keptAside: number;
    unchanged: number;
    failed: number;
  };
  failures: Array<{ path: string; error: string }>;
  index: { started: boolean; finished: boolean; done: number; total: number } | null;
  error: string | null;
}

interface StorageState {
  ok: boolean;
  active: {
    kind: Kind;
    reason: "forced" | "github-credentials" | "github-connectors" | "setting" | "default";
    /** Notes in the storage in use (null: it could not be listed just now). */
    notes?: number | null;
  };
  /** The repository the GitHub storage uses, wherever it was set (never the token). */
  github?: {
    repo: string;
    branch: string;
    root: string;
    url: string;
    source: "env" | "connectors" | "setting";
  } | null;
  envOverride: { variable: "KEBAB_VAULT_BACKEND" | "GITHUB_PAT"; kind: Kind } | null;
  setting: {
    kind: Kind;
    updatedAt: string | null;
    github: { repo: string | null; branch: string | null; root: string; tokenSaved: boolean };
    drive: { account: string; folderId: string; folderName: string } | null;
  };
  configured: Record<Kind, boolean>;
  kv: { notes: number; totalBytes: number };
  google: { accounts: Array<{ slug: string; name: string }> };
  job: MoveJob | null;
}

interface Check {
  ok: boolean;
  message: string;
}

interface Repo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  canWrite: boolean;
}

export const STORAGE_NAMES: Record<Kind, string> = {
  kv: "Doggybrain database",
  github: "GitHub repository",
  drive: "Google Drive",
};

const API = "/api/admin/vault/storage";

async function call<T>(body?: unknown): Promise<T> {
  const res = await fetch(API, {
    credentials: "include",
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (!res.ok) throw new Error(data.message || data.error || `Request failed (${res.status})`);
  return data;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

const BTN =
  "text-sm font-medium px-3 py-1.5 rounded-md border border-border hover:bg-bg-muted disabled:opacity-60";
const BTN_PRIMARY =
  "text-sm font-medium px-3 py-1.5 rounded-md bg-accent text-white hover:bg-accent/90 disabled:opacity-60";
const INPUT = "w-full min-w-0 rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-text";

function CheckResult({ check }: { check: Check | null }) {
  if (!check) return null;
  return (
    <p className={`text-xs break-words ${check.ok ? "text-green" : "text-red"}`} role="status">
      {check.message}
    </p>
  );
}

function ProgressBar({ done, total, label }: { done: number; total: number; label: string }) {
  const value = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
  return (
    <div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        className="h-2 w-full overflow-hidden rounded-full bg-bg-muted"
      >
        <div className="h-full bg-accent" style={{ width: `${value}%` }} />
      </div>
      <p className="mt-1 text-xs text-text-dim">
        {done} of {total} notes · {value} %
      </p>
    </div>
  );
}

/** Where the choice of storage comes from, in plain words, and how to change it. */
function whyText(s: StorageState): { text: string; locked: boolean } {
  const o = s.envOverride;
  if (o?.variable === "KEBAB_VAULT_BACKEND") {
    return {
      locked: true,
      text: `Set by your host settings: the environment variable KEBAB_VAULT_BACKEND=${o.kind} decides, so the choices below cannot be used. To choose here, remove that variable in your host's settings (on Vercel: Settings → Environment Variables) and redeploy.`,
    };
  }
  if (o?.variable === "GITHUB_PAT") {
    return {
      locked: true,
      text: "Set by your host settings: the environment variables GITHUB_PAT and GITHUB_REPO decide, so the choices below cannot be used. To choose here, remove them in your host's settings (on Vercel: Settings → Environment Variables) and redeploy.",
    };
  }
  if (s.active.reason === "github-connectors") {
    return {
      locked: false,
      text: "Set in Connectors → Memory Vault, where this GitHub token and repository were saved. You can pick another storage below at any time.",
    };
  }
  if (s.active.reason === "setting") {
    return {
      locked: false,
      text: s.setting.updatedAt
        ? `Chosen on this page, ${formatRelativeTime(s.setting.updatedAt)}.`
        : "Chosen on this page.",
    };
  }
  return { locked: false, text: "The default: no other storage is set up." };
}

const SOURCE_TEXT: Record<"env" | "connectors" | "setting", string> = {
  env: "set by your host settings",
  connectors: "saved in Connectors → Memory Vault",
  setting: "set up on this page",
};

/** "me/notes", branch "main", folder "vault": the repository the GitHub storage uses. */
function RepoLine({ g }: { g: NonNullable<StorageState["github"]> }) {
  return (
    <>
      <a
        href={g.url}
        target="_blank"
        rel="noreferrer"
        className="font-mono text-accent-ink underline break-all"
      >
        {g.repo}
      </a>{" "}
      <span className="text-text-muted">
        (branch {g.branch}
        {g.root ? `, folder ${g.root}` : ""})
      </span>
    </>
  );
}

// ── GitHub ───────────────────────────────────────────────────────────

function GithubSetup({
  state,
  onSaved,
  disabled,
  replacesConnectors = false,
}: {
  state: StorageState;
  onSaved: () => Promise<void>;
  disabled: boolean;
  /**
   * The repository in use was saved in Connectors → Memory Vault: saving
   * here also makes this repository the one in use (sent as `use: true`).
   */
  replacesConnectors?: boolean;
}) {
  const g = state.setting.github;
  const [token, setToken] = useState("");
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [repo, setRepo] = useState(g.repo ?? "");
  const [root, setRoot] = useState(g.root ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);

  const loadRepos = async () => {
    setBusy("repos");
    setError(null);
    try {
      const d = await call<{ repos: Repo[] }>({
        action: "github-repos",
        ...(token.trim() ? { token: token.trim() } : {}),
      });
      setRepos(d.repos);
      if (!repo && d.repos[0]) setRepo(d.repos[0].fullName);
      if (d.repos.length === 0) setError("This token gives access to no repository.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "GitHub could not be reached.");
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    setError(null);
    setCheck(null);
    try {
      await call({
        action: "github-save",
        repo,
        root,
        ...(token.trim() ? { token: token.trim() } : {}),
        ...(replacesConnectors ? { use: true } : {}),
      });
      setToken("");
      await onSaved();
      const t = await call<{ check: Check }>({ action: "github-test" });
      setCheck(t.check);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy("test");
    setError(null);
    try {
      setCheck((await call<{ check: Check }>({ action: "github-test" })).check);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The test failed.");
    } finally {
      setBusy(null);
    }
  };

  const off = disabled || busy !== null;
  const canList = Boolean(token.trim()) || g.tokenSaved;
  return (
    <div className="space-y-3">
      {replacesConnectors && (
        <p className="text-xs text-text-dim" role="note">
          Saving here replaces the repository of Connectors → Memory Vault for your notes:
          Doggybrain reads and writes in the repository you pick from then on. Your notes are not
          copied — they stay where they are.
        </p>
      )}
      <ol className="list-decimal pl-5 text-xs text-text-dim space-y-1">
        <li>
          On GitHub, create a{" "}
          <a
            className="text-accent-ink underline"
            href="https://github.com/settings/personal-access-tokens/new"
            target="_blank"
            rel="noreferrer"
          >
            fine-grained token
          </a>
          : give it access to <strong>one repository</strong> only, with the permission{" "}
          <strong>Contents: Read and write</strong>.
        </li>
        <li>Paste it below, then pick the repository.</li>
        <li>Optionally, name a folder of the repository that holds the notes.</li>
      </ol>
      <div className="space-y-1">
        <label htmlFor="storage-github-token" className="block text-xs font-medium">
          GitHub token
        </label>
        <input
          id="storage-github-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={
            g.tokenSaved ? "A token is saved. Paste a new one to replace it." : "github_pat_…"
          }
          className={INPUT}
        />
        {g.tokenSaved && (
          <p className="text-[11px] text-text-muted">A token is saved. It is never shown again.</p>
        )}
      </div>
      <button
        type="button"
        className={BTN}
        disabled={off || !canList}
        onClick={() => void loadRepos()}
      >
        {busy === "repos" ? "Asking GitHub…" : "Show my repositories"}
      </button>
      {(repos || g.repo) && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1 min-w-0">
            <label htmlFor="storage-github-repo" className="block text-xs font-medium">
              Repository
            </label>
            <select
              id="storage-github-repo"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              className={INPUT}
            >
              {!repos && g.repo && <option value={g.repo}>{g.repo}</option>}
              {(repos ?? []).map((r) => (
                <option key={r.fullName} value={r.fullName}>
                  {r.fullName}
                  {r.private ? " (private)" : ""}
                  {r.canWrite ? "" : " (read only)"}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1 min-w-0">
            <label htmlFor="storage-github-root" className="block text-xs font-medium">
              Folder in the repository (optional)
            </label>
            <input
              id="storage-github-root"
              value={root}
              onChange={(e) => setRoot(e.target.value)}
              placeholder="Leave empty to use the whole repository"
              className={INPUT}
            />
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={BTN_PRIMARY}
          disabled={off || !repo || (!token.trim() && !g.tokenSaved)}
          onClick={() => void save()}
        >
          {busy === "save" ? "Saving…" : "Save"}
        </button>
        {state.configured.github && (
          <button type="button" className={BTN} disabled={off} onClick={() => void test()}>
            {busy === "test" ? "Testing…" : "Test access"}
          </button>
        )}
      </div>
      {error && (
        <p className="text-xs text-red break-words" role="alert">
          {error}
        </p>
      )}
      <CheckResult check={check} />
    </div>
  );
}

// ── Google Drive ─────────────────────────────────────────────────────

function DriveSetup({
  state,
  onSaved,
  disabled,
}: {
  state: StorageState;
  onSaved: () => Promise<void>;
  disabled: boolean;
}) {
  const accounts = state.google.accounts;
  const [account, setAccount] = useState(state.setting.drive?.account ?? accounts[0]?.slug ?? "");
  const [path, setPath] = useState<Array<{ id: string; name: string }>>([]);
  const [folders, setFolders] = useState<Array<{ id: string; name: string }> | null>(null);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);

  const open = async (trail: Array<{ id: string; name: string }>) => {
    setBusy("browse");
    setError(null);
    try {
      const last = trail[trail.length - 1];
      const d = await call<{
        parent: { id: string; name: string };
        folders: Array<{ id: string; name: string }>;
      }>({ action: "drive-folders", account, ...(last ? { parent: last.id } : {}) });
      setPath(trail);
      setFolders(d.folders);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google Drive could not be reached.");
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!newName.trim()) return;
    setBusy("create");
    setError(null);
    try {
      const last = path[path.length - 1];
      const d = await call<{ folder: { id: string; name: string } }>({
        action: "drive-create",
        account,
        name: newName.trim(),
        ...(last ? { parent: last.id } : {}),
      });
      setNewName("");
      setBusy(null);
      await open([...path, d.folder]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The folder could not be created.");
      setBusy(null);
    }
  };

  const choose = async () => {
    const last = path[path.length - 1];
    if (!last) return;
    setBusy("save");
    setError(null);
    setCheck(null);
    try {
      await call({ action: "drive-save", account, folderId: last.id });
      await onSaved();
      setCheck((await call<{ check: Check }>({ action: "drive-test" })).check);
      setFolders(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy("test");
    setError(null);
    try {
      setCheck((await call<{ check: Check }>({ action: "drive-test" })).check);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The test failed.");
    } finally {
      setBusy(null);
    }
  };

  const off = disabled || busy !== null;
  const current = path[path.length - 1];
  return (
    <div className="space-y-3">
      <p className="text-xs text-text-dim">
        Doggybrain uses the Google account of the Google Workspace connector. It needs access to
        Google Drive files, which the connector does not ask for by default:{" "}
        <a className="text-accent-ink underline" href="/api/auth/google?storage=full">
          connect Google with storage access
        </a>
        , then paste the new refresh token in Connectors → Google Workspace (edit the account).
        Doggybrain only touches the folder you choose and what is inside it.
      </p>
      <p className="text-[11px] text-text-muted">
        Prefer narrower access?{" "}
        <a className="text-accent-ink underline" href="/api/auth/google?storage=file">
          Connect with access to Doggybrain&apos;s own files only
        </a>
        . Then create a new folder below: notes that Obsidian or another app adds to it stay
        read-only for Doggybrain.
      </p>
      {accounts.length === 0 ? (
        <p className="text-sm text-orange-dark" role="status">
          No Google account is connected yet. Add one in Connectors → Google Workspace first.
        </p>
      ) : (
        <>
          {accounts.length > 1 && (
            <div className="space-y-1">
              <label htmlFor="storage-drive-account" className="block text-xs font-medium">
                Google account
              </label>
              <select
                id="storage-drive-account"
                value={account}
                onChange={(e) => {
                  setAccount(e.target.value);
                  setFolders(null);
                  setPath([]);
                }}
                className={INPUT}
              >
                {accounts.map((a) => (
                  <option key={a.slug} value={a.slug}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {state.setting.drive && !folders && (
            <p className="text-sm break-words">
              Folder: <strong>{state.setting.drive.folderName || "(unnamed)"}</strong>
            </p>
          )}
          {!folders ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={BTN} disabled={off} onClick={() => void open([])}>
                {busy === "browse"
                  ? "Opening…"
                  : state.setting.drive
                    ? "Choose another folder"
                    : "Choose a folder"}
              </button>
              {state.configured.drive && (
                <button type="button" className={BTN} disabled={off} onClick={() => void test()}>
                  {busy === "test" ? "Testing…" : "Test access"}
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-md border border-border p-3 space-y-2 min-w-0">
              <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-xs">
                <button
                  type="button"
                  className="text-accent-ink underline"
                  disabled={off}
                  onClick={() => void open([])}
                >
                  My Drive
                </button>
                {path.map((p, i) => (
                  <span key={p.id} className="flex items-center gap-1 min-w-0">
                    <span aria-hidden="true">/</span>
                    <button
                      type="button"
                      className="text-accent-ink underline break-all text-left"
                      disabled={off}
                      onClick={() => void open(path.slice(0, i + 1))}
                    >
                      {p.name}
                    </button>
                  </span>
                ))}
              </nav>
              {folders.length === 0 ? (
                <p className="text-xs text-text-muted">No folders here.</p>
              ) : (
                <ul className="space-y-1">
                  {folders.map((f) => (
                    <li key={f.id}>
                      <button
                        type="button"
                        className="text-sm text-left break-all hover:underline"
                        disabled={off}
                        onClick={() => void open([...path, f])}
                      >
                        <span aria-hidden="true">📁 </span>
                        {f.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1 min-w-0 flex-1">
                  <label htmlFor="storage-drive-new" className="block text-xs font-medium">
                    New folder here
                  </label>
                  <input
                    id="storage-drive-new"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. Doggybrain notes"
                    className={INPUT}
                  />
                </div>
                <button
                  type="button"
                  className={BTN}
                  disabled={off || !newName.trim()}
                  onClick={() => void create()}
                >
                  {busy === "create" ? "Creating…" : "Create"}
                </button>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  className={BTN_PRIMARY}
                  disabled={off || !current}
                  onClick={() => void choose()}
                >
                  {busy === "save"
                    ? "Saving…"
                    : current
                      ? `Use “${current.name}”`
                      : "Open a folder to use it"}
                </button>
                <button
                  type="button"
                  className={BTN}
                  disabled={off}
                  onClick={() => setFolders(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="text-xs text-red break-words" role="alert">
          {error}
        </p>
      )}
      <CheckResult check={check} />
    </div>
  );
}

// ── Move ─────────────────────────────────────────────────────────────

function phaseText(job: MoveJob): string {
  switch (job.phase) {
    case "compare":
      return "Comparing the notes that exist in both…";
    case "ready":
      return "Report ready. Nothing has been copied yet.";
    case "copy":
      return "Copying…";
    case "switch":
      return "Switching…";
    case "index":
      return `Copy done. Rebuilding the search index from ${STORAGE_NAMES[job.to]}…`;
    case "done":
      return job.switchAfter
        ? `Done. Doggybrain now stores your notes in ${STORAGE_NAMES[job.to]}.`
        : `Done. Your notes were copied to ${STORAGE_NAMES[job.to]}.`;
  }
}

function MoveReport({ job }: { job: MoveJob }) {
  const r = job.report;
  return (
    <div className="space-y-1 text-sm">
      <ul className="list-disc pl-5 space-y-0.5">
        <li>
          {plural(r.toCopy, "new note")} to copy ({size(r.bytesToCopy)}).
        </li>
        <li>
          {plural(r.conflicts, "note")} in both with different content
          {r.conflicts > 0
            ? `: the newer version is kept at its place, the other one under ${job.conflictFolder}/.`
            : "."}
        </li>
        {r.toCompare > 0 && <li>{plural(r.toCompare, "note")} still to compare.</li>}
        <li>{plural(r.unchanged, "note")} already identical (left alone).</li>
        {r.tooLarge > 0 && (
          <li className="text-orange-dark">
            {plural(r.tooLarge, "note")} too large for the Doggybrain database (over 256 KB), not
            copied: {r.samples.tooLarge.join(", ")}.
          </li>
        )}
        {r.skipped > 0 && (
          <li>{plural(r.skipped, "file")} that are not notes (images, other files), not copied.</li>
        )}
      </ul>
      {r.samples.conflicts.length > 0 && (
        <p className="text-xs text-text-dim break-words">
          Different in both: {r.samples.conflicts.join(", ")}
          {r.conflicts > r.samples.conflicts.length ? "…" : ""}
        </p>
      )}
      <p className="text-xs text-text-muted">
        Nothing is ever deleted or changed in {STORAGE_NAMES[job.from]}.
      </p>
    </div>
  );
}

function MoveNotes({
  state,
  reload,
  disabled,
}: {
  state: StorageState;
  reload: () => Promise<StorageState | null>;
  disabled: boolean;
}) {
  const active = state.active.kind;
  const ready = (["kv", "github", "drive"] as Kind[]).filter((k) => state.configured[k]);
  const [from, setFrom] = useState<Kind>(active);
  const [to, setTo] = useState<Kind>(ready.find((k) => k !== active) ?? active);
  const [switchAfter, setSwitchAfter] = useState(state.envOverride === null);
  const [job, setJob] = useState<MoveJob | null>(state.job);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  const whyId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Keep the copy going while this page is open. */
  const keepGoing = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (let i = 0; i < 200 && mounted.current; i++) {
        const d = await call<{ job: MoveJob | null }>({ action: "move-step" });
        if (!mounted.current) break;
        setJob(d.job);
        if (!d.job || d.job.phase === "ready" || d.job.phase === "done") {
          await reload();
          break;
        }
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "The copy stopped.");
    } finally {
      running.current = false;
    }
  }, [reload]);

  // A copy left running resumes when the page opens (later phases are driven by the actions).
  const initialJob = useRef(state.job);
  useEffect(() => {
    const j = initialJob.current;
    initialJob.current = null;
    // fire-and-forget OK: progress and errors are shown in this section.
    if (j && ["compare", "copy", "switch", "index"].includes(j.phase)) void keepGoing();
  }, [keepGoing]);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action);
    setError(null);
    try {
      const d = await call<{ job: MoveJob | null; cancelled?: boolean }>({ action, ...extra });
      setJob(action === "move-cancel" ? null : d.job);
      if (d.job && ["compare", "copy", "switch", "index"].includes(d.job.phase)) {
        // fire-and-forget OK: progress and errors are shown in this section.
        void keepGoing();
      } else {
        await reload();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  };

  const off = disabled || busy !== null;
  if (ready.length < 2) {
    return (
      <div className="space-y-2" data-testid="move-unavailable">
        <p id={whyId} className="text-sm text-text-dim">
          Only one storage is set up ({STORAGE_NAMES[active]}), so there is nowhere to copy to yet.
          Set up GitHub or Google Drive above first; this section then shows what would be copied
          before anything happens.
        </p>
        <button type="button" className={BTN_PRIMARY} disabled aria-describedby={whyId}>
          Check what will be copied
        </button>
      </div>
    );
  }
  const inProgress = job !== null && ["compare", "copy", "switch", "index"].includes(job.phase);
  return (
    <div className="space-y-3">
      {!inProgress && job?.phase !== "ready" && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1 min-w-0">
              <label htmlFor="storage-move-from" className="block text-xs font-medium">
                Copy from
              </label>
              <select
                id="storage-move-from"
                value={from}
                onChange={(e) => setFrom(e.target.value as Kind)}
                className={INPUT}
              >
                {ready.map((k) => (
                  <option key={k} value={k}>
                    {STORAGE_NAMES[k]}
                    {k === active ? " (in use)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1 min-w-0">
              <label htmlFor="storage-move-to" className="block text-xs font-medium">
                Copy to
              </label>
              <select
                id="storage-move-to"
                value={to}
                onChange={(e) => setTo(e.target.value as Kind)}
                className={INPUT}
              >
                {ready.map((k) => (
                  <option key={k} value={k}>
                    {STORAGE_NAMES[k]}
                    {k === active ? " (in use)" : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={switchAfter}
              disabled={state.envOverride !== null}
              onChange={(e) => setSwitchAfter(e.target.checked)}
            />
            <span>Use it once copied (Doggybrain then reads and writes your notes there)</span>
          </label>
          <button
            type="button"
            className={BTN_PRIMARY}
            disabled={off || from === to}
            onClick={() => void act("move-report", { from, to, switchAfter })}
          >
            {busy === "move-report" ? "Checking…" : "Check what will be copied"}
          </button>
        </>
      )}
      {job && (
        <div className="rounded-md border border-border p-3 space-y-2 min-w-0" aria-live="polite">
          <p className="text-sm font-medium">
            {STORAGE_NAMES[job.from]} → {STORAGE_NAMES[job.to]}
          </p>
          <p className="text-sm">{phaseText(job)}</p>
          {(job.phase === "compare" || job.phase === "ready") && <MoveReport job={job} />}
          {(job.phase === "copy" || job.phase === "switch") && (
            <ProgressBar done={job.progress.done} total={job.progress.total} label="Copy" />
          )}
          {job.phase === "index" && job.index && (
            <ProgressBar done={job.index.done} total={job.index.total} label="Search index" />
          )}
          {(job.phase === "copy" || job.phase === "index" || job.phase === "done") && (
            <p className="text-xs text-text-dim">
              {plural(job.progress.copied, "note")} copied, {plural(job.progress.unchanged, "note")}{" "}
              already identical,{" "}
              {plural(job.progress.replaced + job.progress.keptAside, "conflict")} kept in both
              versions (see {job.conflictFolder}/)
              {job.progress.failed > 0 ? `, ${job.progress.failed} failed` : ""}.
            </p>
          )}
          {inProgress && (
            <p className="text-xs text-text-muted">
              You can leave this page: the copy continues when you come back.
            </p>
          )}
          {job.failures.length > 0 && (
            <p className="text-xs text-red break-words">
              Not copied: {job.failures.map((f) => `${f.path} (${f.error})`).join("; ")}
            </p>
          )}
          {job.error && (
            <p className="text-xs text-red break-words" role="alert">
              {job.error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {job.phase === "ready" && (
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={off}
                onClick={() => void act("move-start")}
              >
                {busy === "move-start" ? "Starting…" : "Copy my notes"}
              </button>
            )}
            {job.phase !== "switch" && job.phase !== "done" && (
              <button
                type="button"
                className={BTN}
                disabled={off}
                onClick={() => void act("move-cancel")}
              >
                {inProgress ? "Stop" : "Cancel"}
              </button>
            )}
            {job.phase === "done" && (
              <button
                type="button"
                className={BTN}
                disabled={off}
                onClick={() => void act("move-cancel")}
              >
                Close
              </button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p className="text-xs text-red break-words" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ── Help (MST-04) ────────────────────────────────────────────────────

function ObsidianHelp() {
  return (
    <section
      aria-labelledby="storage-obsidian"
      className="border border-border rounded-lg p-4 space-y-3"
    >
      <h2 id="storage-obsidian" className="text-base font-semibold">
        Open your notes in Obsidian
      </h2>
      <p className="text-sm text-text-dim">
        With GitHub or Google Drive, your notes are ordinary Markdown files that Obsidian can open.
      </p>
      <p className="text-sm text-orange-dark" role="note">
        Doggybrain and Obsidian then write the same files. Doggybrain never overwrites a note that
        changed since it read it (it checks the version first and asks your AI client to read it
        again), but two edits of the same note at the same minute can still conflict on
        Obsidian&apos;s side: let the sync finish before editing a note your assistant is working
        on.
      </p>
      <details className="rounded-md border border-border p-3">
        <summary className="cursor-pointer text-sm font-medium">With a GitHub repository</summary>
        <ol className="mt-2 list-decimal pl-5 text-sm text-text-dim space-y-1">
          <li>
            Install <strong>git</strong> (or GitHub Desktop), then clone the repository to your
            computer.
          </li>
          <li>
            In Obsidian, choose “Open folder as vault” and pick the cloned folder (or its notes
            folder).
          </li>
          <li>
            Install the community plugin <strong>Obsidian Git</strong> and turn on automatic pull
            and push (every few minutes), so Obsidian sees the notes Doggybrain wrote and Doggybrain
            sees yours.
          </li>
          <li>
            Doggybrain notices notes changed in Obsidian at the next search (at most once an hour),
            or right away with Memory → Search → Reindex.
          </li>
        </ol>
      </details>
      <details className="rounded-md border border-border p-3">
        <summary className="cursor-pointer text-sm font-medium">With Google Drive</summary>
        <ol className="mt-2 list-decimal pl-5 text-sm text-text-dim space-y-1">
          <li>
            Install <strong>Google Drive for desktop</strong> and sign in with the same Google
            account.
          </li>
          <li>
            Make the Doggybrain folder available offline (right-click → Offline access), so Obsidian
            reads real files.
          </li>
          <li>
            In Obsidian, choose “Open folder as vault” and pick that folder in your Google Drive.
          </li>
          <li>
            Use full Drive access (the first link in the Google Drive setup): with access to
            Doggybrain&apos;s own files only, notes created by Obsidian stay read-only for
            Doggybrain.
          </li>
        </ol>
      </details>
    </section>
  );
}

// ── Section ──────────────────────────────────────────────────────────

export function MemoryStorageSection() {
  const [state, setState] = useState<StorageState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await call<StorageState>();
      setState(d);
      setLoadError(null);
      return d;
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the storage settings.");
      return null;
    }
  }, []);

  useEffect(() => {
    // fire-and-forget OK: errors are shown in the section.
    void load();
  }, [load]);

  const use = async (kind: Kind) => {
    if (
      !window.confirm(
        `Use ${STORAGE_NAMES[kind]} without copying? Your notes stay where they are; ` +
          `Doggybrain will read and write in ${STORAGE_NAMES[kind]} from now on. ` +
          `To bring your notes along, use “Move your notes” below instead.`
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await call({ action: "use", kind });
      setInfo(
        `Doggybrain now stores your notes in ${STORAGE_NAMES[kind]}. The search index is being rebuilt.`
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not switch.");
    } finally {
      setBusy(false);
    }
  };

  if (loadError && !state) {
    return (
      <p className="text-sm text-text-dim" role="alert">
        {loadError}
      </p>
    );
  }
  if (!state) return <p className="text-sm text-text-muted">Loading…</p>;

  const active = state.active.kind;
  const why = whyText(state);
  const locked = why.locked;
  const g = state.github ?? null;
  const githubFromConnectors = g?.source === "connectors";
  const notes = state.active.notes ?? (active === "kv" ? state.kv.notes : null);
  const cards: Array<{
    kind: Kind;
    text: string;
    good: string[];
    mind: string[];
    status: React.ReactNode;
  }> = [
    {
      kind: "kv",
      text: "Your notes are kept in this instance's own database.",
      good: ["Nothing to set up", "The fastest to read and write"],
      mind: [
        "Obsidian cannot open these notes",
        "They live with this instance: a new instance starts empty",
      ],
      status: `${plural(state.kv.notes, "note")}, ${size(state.kv.totalBytes)}`,
    },
    {
      kind: "github",
      text: "Your notes are Markdown files in one of your GitHub repositories.",
      good: [
        "Plain Markdown files you own",
        "The full history of every change",
        "Opens in Obsidian (with the Obsidian Git plugin)",
      ],
      mind: ["Needs a GitHub token", "Saving a note takes a moment longer"],
      status: g ? (
        <>
          <RepoLine g={g} /> · {SOURCE_TEXT[g.source]}
        </>
      ) : (
        "Not set up yet."
      ),
    },
    {
      kind: "drive",
      text: "Your notes are Markdown files in a folder of your Google Drive.",
      good: [
        "Markdown files in your own Google Drive",
        "Opens in Obsidian through Google Drive for desktop",
      ],
      mind: [
        "Google must be connected again, this time with Drive access",
        "Saving a note takes a moment longer",
      ],
      status: state.setting.drive
        ? `Folder “${state.setting.drive.folderName}”`
        : "Not set up yet.",
    },
  ];

  return (
    <div className="space-y-6" data-testid="memory-storage">
      {error && (
        <p className="text-xs text-red" role="alert">
          {error}
        </p>
      )}
      {info && (
        <p className="text-xs text-green" role="status">
          {info}
        </p>
      )}

      <section
        aria-labelledby="storage-now"
        className="rounded-lg border border-border bg-bg p-4 space-y-2"
        data-testid="storage-summary"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="storage-now" className="text-base font-semibold">
            Where your notes live
          </h2>
          <StatusBadge tone="ok">In use</StatusBadge>
        </div>
        <p className="text-[15px] text-text break-words">
          <span className="font-semibold">{STORAGE_NAMES[active]}</span>
          {active === "github" && g && (
            <>
              {" "}
              <RepoLine g={g} />
            </>
          )}
          {active === "drive" && state.setting.drive && (
            <> — folder “{state.setting.drive.folderName}”</>
          )}
        </p>
        <p className="text-sm text-text-dim">
          {notes === null
            ? "The number of notes could not be read just now."
            : `${plural(notes, "note")} stored there.`}
        </p>
        <p className={`text-sm ${locked ? "text-orange-dark" : "text-text-dim"}`}>
          {why.text}
          {state.active.reason === "github-connectors" && (
            <>
              {" "}
              <a href="/config?tab=connectors" className="text-accent-ink underline">
                Open Connectors
              </a>
            </>
          )}
        </p>
      </section>

      <section aria-labelledby="storage-choices" className="space-y-3">
        <div>
          <h2 id="storage-choices" className="text-base font-semibold">
            Your options
          </h2>
          <p className="text-sm text-text-dim">
            Each one keeps the same notes; they differ in where the files sit and what else can open
            them.
          </p>
        </div>
        {cards.map(({ kind, text, good, mind, status }) => {
          const ready = state.configured[kind];
          const isActive = kind === active;
          const hostSet = kind === "github" && g?.source === "env";
          return (
            <div
              key={kind}
              className={`rounded-lg border p-4 space-y-3 min-w-0 ${isActive ? "border-green/50 bg-bg" : "border-border"}`}
              data-testid={`storage-card-${kind}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{STORAGE_NAMES[kind]}</h3>
                {isActive ? (
                  <StatusBadge tone="ok">In use</StatusBadge>
                ) : ready ? (
                  <StatusBadge tone="neutral">Ready</StatusBadge>
                ) : (
                  <StatusBadge tone="muted">Not set up</StatusBadge>
                )}
              </div>
              <p className="text-sm text-text-dim">{text}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-text">Good for</p>
                  <ul className="mt-1 list-disc pl-4 text-xs text-text-dim space-y-0.5">
                    {good.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-text">Keep in mind</p>
                  <ul className="mt-1 list-disc pl-4 text-xs text-text-dim space-y-0.5">
                    {mind.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                </div>
              </div>
              <p className="text-xs text-text-dim break-words">{status}</p>
              <div className="flex flex-wrap items-center gap-2">
                {kind !== "kv" && !hostSet && (
                  <button
                    type="button"
                    className={BTN}
                    aria-expanded={open === kind}
                    onClick={() => setOpen(open === kind ? null : kind)}
                  >
                    {open === kind
                      ? "Close"
                      : kind === "github" && githubFromConnectors
                        ? "Use another repository"
                        : ready
                          ? "Change"
                          : "Set up"}
                  </button>
                )}
                {!isActive && ready && !locked && (
                  <button
                    type="button"
                    className={BTN}
                    disabled={busy}
                    onClick={() => void use(kind)}
                  >
                    Use without copying
                  </button>
                )}
                {hostSet && (
                  <p className="text-xs text-text-muted">
                    Set by your host settings (GITHUB_PAT and GITHUB_REPO): change it there.
                  </p>
                )}
                {!isActive && ready && locked && !hostSet && (
                  <p className="text-xs text-text-muted">
                    Your host settings decide the storage for now (see above).
                  </p>
                )}
              </div>
              {open === "github" && kind === "github" && (
                <GithubSetup
                  state={state}
                  onSaved={async () => void (await load())}
                  disabled={busy}
                  replacesConnectors={githubFromConnectors && active === "github"}
                />
              )}
              {open === "drive" && kind === "drive" && (
                <DriveSetup
                  state={state}
                  onSaved={async () => void (await load())}
                  disabled={busy}
                />
              )}
            </div>
          );
        })}
      </section>

      <section
        aria-labelledby="storage-move"
        className="border border-border rounded-lg p-4 space-y-3"
      >
        <h2 id="storage-move" className="text-base font-semibold">
          Move your notes
        </h2>
        <p className="text-sm text-text-dim">
          Copy your notes from one storage to another, for example from the Doggybrain database to
          GitHub. First you see a report of what would be copied; nothing is ever deleted. When a
          note exists in both places with different content, both versions are kept: the newer one
          stays in place, the other goes to a Conflicts folder.
        </p>
        <MoveNotes state={state} reload={load} disabled={busy} />
      </section>

      <ObsidianHelp />
    </div>
  );
}
