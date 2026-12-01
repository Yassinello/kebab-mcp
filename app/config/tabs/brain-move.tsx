"use client";

import { useEffect, useRef, useState } from "react";
import { BUTTON } from "../../components/buttons";
import { Cesar } from "../../components/cesar";
import { CONNECT_CLIENT_HREF } from "../tab-aliases";
import { PRODUCT } from "@/core/constants/brand";
import {
  passphraseStrength,
  STRENGTH_TEXT,
  type PassphraseStrength,
} from "@/core/passphrase-strength";
import { readBrainFile, type BrainFileContents } from "./brain-file-reader";

/** D-08: the backup and restore procedure (docs/BACKUP.md). */
const BACKUP_GUIDE_HREF = `${PRODUCT.repoUrl}/blob/main/docs/BACKUP.md`;

/**
 * Settings → Your data: "Take your brain to go" (download one .dbrain file
 * with everything) and "Bring your brain" (import one, in resumable steps).
 * Server: /api/admin/brain/export and /api/admin/brain/import
 * (src/core/brain-file.ts, src/core/brain-import.ts).
 */

const MIN_PASSPHRASE = 10;
const FOCUS = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent";
const FIELD =
  "w-full bg-bg border border-control rounded-md px-3 py-2 text-sm text-text focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent";

type Category =
  | "about"
  | "skills"
  | "memory"
  | "notes"
  | "profiles"
  | "customTools"
  | "api"
  | "connectors"
  | "settings"
  | "clients"
  | "secrets";

const ORDER: Category[] = [
  "about",
  "skills",
  "memory",
  "notes",
  "profiles",
  "customTools",
  "api",
  "connectors",
  "settings",
  "clients",
  "secrets",
];

const LABEL: Record<Category, string> = {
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

const STORAGE_NAME: Record<string, string> = {
  kv: "this instance's database",
  github: "GitHub",
  drive: "Google Drive",
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

async function readJson<T>(
  res: Response
): Promise<T & { ok?: boolean; message?: string; error?: string }> {
  return (await res.json().catch(() => ({}))) as T & {
    ok?: boolean;
    message?: string;
    error?: string;
  };
}

class RequestError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined
  ) {
    super(message);
  }
}

async function postImport<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/admin/brain/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const data = await readJson<T>(res);
  if (!res.ok || data.ok === false) {
    throw new RequestError(data.message || `The instance answered ${res.status}.`, data.error);
  }
  return data;
}

// ── Take your brain to go ─────────────────────────────────────────────

interface ExportSummary {
  counts: Record<Category, number>;
  memoryNotes: number;
  notes: { storage: string; canReference: boolean; where: string | null; bytes: number };
  secretsAvailable: number;
  secretNames: string[];
}

function StrengthHint({ value }: { value: string }) {
  const s: PassphraseStrength = passphraseStrength(value, MIN_PASSPHRASE);
  const tone = s === "strong" ? "text-green" : s === "fair" ? "text-text-dim" : "text-orange";
  return (
    <p id="brain-pass-strength" className={`text-xs ${tone}`} aria-live="polite">
      Strength: {STRENGTH_TEXT[s]}
    </p>
  );
}

export function TakeYourBrain() {
  const [summary, setSummary] = useState<ExportSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notesMode, setNotesMode] = useState<"include" | "reference">("include");
  const [withSecrets, setWithSecrets] = useState(false);
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/brain/export", { credentials: "include" })
      .then(async (res) => {
        const data = await readJson<{ summary?: ExportSummary }>(res);
        if (cancelled) return;
        if (!res.ok || !data.summary) setLoadError(data.message || "Could not count your data.");
        else setSummary(data.summary);
      })
      .catch(() => {
        if (!cancelled) setLoadError("Could not reach this instance.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const passOk = !withSecrets || (pass.length >= MIN_PASSPHRASE && pass === pass2);

  const download = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await fetch("/api/admin/brain/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          notes: notesMode,
          includeSecrets: withSecrets,
          ...(withSecrets ? { passphrase: pass } : {}),
        }),
      });
      if (!res.ok) {
        const data = await readJson<object>(res);
        setError(data.message || `The download failed (${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const name =
        /filename="([^"]+)"/.exec(disposition)?.[1] ??
        `doggybrain-${new Date().toISOString().slice(0, 10)}.dbrain`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setDone(name);
      setPass("");
      setPass2("");
    } catch {
      setError("The download was interrupted. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="brain-export-title" className="space-y-4">
      <div>
        <h3 id="brain-export-title" className="text-base font-semibold text-text">
          Take your brain to go
        </h3>
        <p className="text-sm text-text-dim mt-1">
          One file with your whole Doggybrain. Bring it into another instance (a new host, a new
          account) with &ldquo;Bring your brain&rdquo;, and nothing is lost on the way.
        </p>
      </div>

      {loadError && (
        <p role="alert" className="text-xs text-red">
          {loadError}
        </p>
      )}
      {!summary && !loadError && <p className="text-sm text-text-muted">Counting your data…</p>}

      {summary && (
        <>
          <div className="border border-border rounded-lg p-4">
            <h4 className="text-sm font-medium text-text mb-2">In your file</h4>
            <dl
              className="grid grid-cols-[minmax(0,1fr)_max-content] gap-x-4 gap-y-1 text-sm"
              data-testid="brain-summary"
            >
              {ORDER.filter((c) => c !== "secrets").map((c) => {
                let value = String(summary.counts[c] ?? 0);
                if (c === "notes") {
                  value =
                    notesMode === "reference" && summary.notes.canReference
                      ? `stay in ${STORAGE_NAME[summary.notes.storage] ?? summary.notes.storage}`
                      : `${summary.counts.notes} (${formatBytes(summary.notes.bytes)})`;
                }
                return (
                  <div key={c} className="contents">
                    <dt className="text-text-dim">{LABEL[c]}</dt>
                    <dd className="text-text text-right tabular-nums">{value}</dd>
                  </div>
                );
              })}
              <div className="contents">
                <dt className="text-text-dim">{LABEL.secrets}</dt>
                <dd className="text-text text-right tabular-nums">
                  {withSecrets ? `${summary.secretsAvailable}, encrypted` : "not included"}
                </dd>
              </div>
            </dl>
          </div>

          {summary.notes.canReference && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-text">
                Your notes are in {STORAGE_NAME[summary.notes.storage]}
                {summary.notes.where ? ` (${summary.notes.where})` : ""}
              </legend>
              <label className="flex items-start gap-2 text-sm text-text-dim">
                <input
                  type="radio"
                  name="brain-notes"
                  className="mt-1"
                  checked={notesMode === "include"}
                  onChange={() => setNotesMode("include")}
                />
                <span>
                  Include my notes in the file (a full copy, the new instance keeps them itself)
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm text-text-dim">
                <input
                  type="radio"
                  name="brain-notes"
                  className="mt-1"
                  checked={notesMode === "reference"}
                  onChange={() => setNotesMode("reference")}
                />
                <span>
                  Keep my notes where they are: the new instance reads the same{" "}
                  {summary.notes.storage === "github" ? "repository" : "folder"}
                </span>
              </label>
            </fieldset>
          )}

          <div className="space-y-2">
            <label className="flex items-start gap-2 text-sm text-text">
              <input
                type="checkbox"
                className="mt-1"
                checked={withSecrets}
                disabled={summary.secretsAvailable === 0}
                onChange={(e) => setWithSecrets(e.target.checked)}
              />
              <span>
                Include secrets
                <span className="block text-xs text-text-muted">
                  {summary.secretsAvailable === 0
                    ? "No connector key or token is saved here."
                    : `${summary.secretsAvailable} connector keys and tokens, encrypted with a passphrase you choose. Without them, you add the keys again after the import.`}
                </span>
              </span>
            </label>
            {withSecrets && (
              <div className="border border-border rounded-lg p-4 space-y-3">
                <div>
                  <label htmlFor="brain-pass" className="text-sm font-medium block mb-1">
                    Passphrase
                  </label>
                  <input
                    id="brain-pass"
                    type="password"
                    autoComplete="new-password"
                    value={pass}
                    onChange={(e) => setPass(e.target.value)}
                    aria-describedby="brain-pass-strength brain-pass-help"
                    className={FIELD}
                  />
                  <StrengthHint value={pass} />
                </div>
                <div>
                  <label htmlFor="brain-pass2" className="text-sm font-medium block mb-1">
                    Type it again
                  </label>
                  <input
                    id="brain-pass2"
                    type="password"
                    autoComplete="new-password"
                    value={pass2}
                    onChange={(e) => setPass2(e.target.value)}
                    className={FIELD}
                  />
                  {pass2 && pass !== pass2 && (
                    <p className="text-xs text-orange mt-1">The two passphrases differ.</p>
                  )}
                </div>
                <p id="brain-pass-help" className="text-xs text-text-muted">
                  At least {MIN_PASSPHRASE} characters; a short sentence is best. Doggybrain never
                  keeps it: without it, the secrets in the file cannot be read, by anyone.
                </p>
                <details className="text-xs text-text-dim">
                  <summary className="cursor-pointer">Which secrets</summary>
                  <ul className="mt-1 list-disc pl-5 break-words">
                    {summary.secretNames.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </details>
              </div>
            )}
          </div>

          <details className="text-xs text-text-dim border-t border-border pt-3">
            <summary className="cursor-pointer text-sm text-text">
              What is and isn&apos;t in the file
            </summary>
            <div className="mt-2 space-y-2">
              <p>
                <strong className="text-text">In it:</strong> About you and your instructions (with
                their history), skills, memory facts, notes (or where they are), profiles and their
                rules, custom tools, API connections, connector and instance settings, and the names
                of your AI clients. Secrets only if you tick the box, encrypted.
              </p>
              <p>
                <strong className="text-text">Never in it:</strong> this instance&apos;s own keys
                (the main key, the admin key, the database and host credentials), the tokens of your
                AI clients (you connect them again), the activity log, budgets, usage counters and
                the search index (rebuilt after the import).
              </p>
              <p>
                <strong className="text-text">Backups:</strong> download a file before every update
                and keep it off this instance. How to restore it, and how to back up Upstash or the{" "}
                <code>data/</code> folder of a server:{" "}
                <a
                  href={BACKUP_GUIDE_HREF}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent-ink underline underline-offset-2 hover:no-underline"
                >
                  backup and restore guide
                </a>
                .
              </p>
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={BUTTON.primary}
              disabled={busy || !passOk}
              onClick={() => void download()}
            >
              {busy ? "Packing your brain…" : "Download my brain (.dbrain)"}
            </button>
            {done && (
              <span role="status" className="text-xs text-green">
                Saved as {done}. Keep it somewhere safe.
              </span>
            )}
            {error && (
              <span role="alert" className="text-xs text-red">
                {error}
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// ── Bring your brain ──────────────────────────────────────────────────

interface CategoryReport {
  category: Category;
  label: string;
  total: number;
  added: number;
  unchanged: number;
  conflicts: number;
  skipped: number;
  samples: { added: string[]; conflicts: string[] };
  notes: string[];
  /** B-04: existing profiles the file would give more rights. */
  rights?: RightsChange[];
  /** 2026-12 review: settings that would change where the notes are stored or sent. */
  storage?: StorageChange[];
}

interface StorageChange {
  name: string;
  when: "always" | "replace";
}

interface RightsChange {
  profile: string;
  when: "always" | "replace";
  changes: string[];
}

interface Counters {
  added: number;
  replaced: number;
  kept: number;
  unchanged: number;
  failed: number;
}

interface ReconnectClient {
  label: string;
  kind: "token" | "oauth";
  profileId: string | null;
}

interface PublicManifest {
  id: string;
  createdAt: string;
  app: { version: string };
  notes: { mode: string; storage: string; count: number };
  secrets: { included: boolean; count: number };
}

interface ImportJob {
  id: string;
  strategy: "keep" | "replace";
  phase: "importing" | "index" | "done";
  startedAt: string;
  done: string[];
  cursor: { file: string; index: number } | null;
  results: Partial<Record<Category, Counters>>;
  reconnect: ReconnectClient[];
  warnings: string[];
  index: { done: number; total: number; finished: boolean } | null;
  manifest: PublicManifest;
  next: string | null;
}

type Stage =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "inspecting"; done: number; total: number }
  | { kind: "preview"; reports: CategoryReport[] }
  | { kind: "importing"; done: number; total: number; text: string }
  | { kind: "done"; job: ImportJob };

function manifestOf(c: BrainFileContents): {
  id: string;
  createdAt: string;
  secrets: { included: boolean; count: number };
  notes: { mode: string; storage: string; github?: { repo?: string } | null };
  files: Record<string, unknown>;
} {
  return c.manifest as ReturnType<typeof manifestOf>;
}

function fileTotal(c: BrainFileContents): number {
  return Object.keys(manifestOf(c).files ?? {}).filter((p) => p !== "notes/index.json").length;
}

function stepText(path: string | null): string {
  if (!path) return "Finishing…";
  if (path.startsWith("notes/part-")) return "Bringing your notes…";
  const map: Record<string, string> = {
    "brain/about.json": "About you and your instructions…",
    "brain/skills.json": "Skills…",
    "brain/custom-tools.json": "Custom tools…",
    "brain/api-connections.json": "API connections…",
    "brain/connectors.json": "Connector settings…",
    "secrets.json": "Secrets…",
    "brain/settings.json": "Instance settings…",
    "brain/profiles.json": "Profiles…",
    "brain/clients.json": "AI clients…",
  };
  return map[path] ?? "Importing…";
}

function PreviewTable({ reports }: { reports: CategoryReport[] }) {
  const byCat = new Map<Category, CategoryReport>();
  for (const r of reports) {
    const prev = byCat.get(r.category);
    if (!prev || r.total > prev.total) byCat.set(r.category, r);
  }
  const rows = ORDER.map((c) => byCat.get(c)).filter((r): r is CategoryReport => !!r);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" data-testid="brain-preview">
        <caption className="sr-only">What the import will do</caption>
        <thead>
          <tr className="text-left text-xs text-text-muted">
            <th scope="col" className="py-1 pr-3 font-medium">
              What
            </th>
            <th scope="col" className="py-1 px-2 font-medium text-right">
              New
            </th>
            <th scope="col" className="py-1 px-2 font-medium text-right">
              Already here
            </th>
            <th scope="col" className="py-1 pl-2 font-medium text-right">
              Different here
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.category} className="border-t border-border align-top">
              <th scope="row" className="py-1.5 pr-3 font-normal text-text-dim">
                {r.label}
                {r.notes.map((n) => (
                  <span key={n} className="block text-xs text-text-muted">
                    {n}
                  </span>
                ))}
                {r.samples.conflicts.length > 0 && (
                  <span className="block text-xs text-text-muted break-words">
                    Different: {r.samples.conflicts.slice(0, 5).join(", ")}
                    {r.conflicts > 5 ? "…" : ""}
                  </span>
                )}
              </th>
              <td className="py-1.5 px-2 text-right tabular-nums">{r.added}</td>
              <td className="py-1.5 px-2 text-right tabular-nums">{r.unchanged}</td>
              <td className="py-1.5 pl-2 text-right tabular-nums">{r.conflicts}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ResultTable({ job }: { job: ImportJob }) {
  const rows = ORDER.filter((c) => job.results[c]);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" data-testid="brain-result">
        <caption className="sr-only">What the import did</caption>
        <thead>
          <tr className="text-left text-xs text-text-muted">
            <th scope="col" className="py-1 pr-3 font-medium">
              What
            </th>
            <th scope="col" className="py-1 px-2 font-medium text-right">
              Added
            </th>
            <th scope="col" className="py-1 px-2 font-medium text-right">
              Replaced
            </th>
            <th scope="col" className="py-1 px-2 font-medium text-right">
              Kept as here
            </th>
            <th scope="col" className="py-1 pl-2 font-medium text-right">
              Not imported
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const r = job.results[c]!;
            return (
              <tr key={c} className="border-t border-border">
                <th scope="row" className="py-1.5 pr-3 font-normal text-text-dim">
                  {LABEL[c]}
                </th>
                <td className="py-1.5 px-2 text-right tabular-nums">{r.added}</td>
                <td className="py-1.5 px-2 text-right tabular-nums">{r.replaced}</td>
                <td className="py-1.5 px-2 text-right tabular-nums">{r.kept + r.unchanged}</td>
                <td className="py-1.5 pl-2 text-right tabular-nums">{r.failed}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ReconnectList({
  clients,
  onClear,
}: {
  clients: ReconnectClient[];
  onClear?: (() => void) | undefined;
}) {
  if (clients.length === 0) return null;
  return (
    <div className="border border-border rounded-lg p-4 space-y-2" data-testid="brain-reconnect">
      <h4 className="text-sm font-medium text-text">AI clients to connect again</h4>
      <p className="text-xs text-text-muted">
        Their keys stay with the old instance. Connect each one here; give it the same profile.
      </p>
      <ul className="text-sm text-text-dim list-disc pl-5">
        {clients.map((c) => (
          <li key={`${c.kind}|${c.label}`}>
            {c.label}
            {c.profileId ? ` (profile ${c.profileId})` : ""}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <a href={CONNECT_CLIENT_HREF} className={BUTTON.secondary}>
          Connect an AI client
        </a>
        {onClear && (
          <button type="button" className={BUTTON.link} onClick={onClear}>
            Clear this list
          </button>
        )}
      </div>
    </div>
  );
}

export function BringYourBrain({ highlight = false }: { highlight?: boolean }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const contents = useRef<BrainFileContents | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ImportJob | null>(null);
  const [reconnect, setReconnect] = useState<ReconnectClient[]>([]);
  const [strategy, setStrategy] = useState<"keep" | "replace">("keep");
  const [secretsChoice, setSecretsChoice] = useState<"import" | "skip">("import");
  const [pass, setPass] = useState("");
  const [passChecked, setPassChecked] = useState<CategoryReport | null>(null);
  const [passError, setPassError] = useState<string | null>(null);
  const [checkingPass, setCheckingPass] = useState(false);
  const [rightsOk, setRightsOk] = useState(false);
  const [storageOk, setStorageOk] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);

  const loadState = async () => {
    try {
      const res = await fetch("/api/admin/brain/import", { credentials: "include" });
      const data = await readJson<{ job: ImportJob | null; reconnect: ReconnectClient[] }>(res);
      if (!res.ok) return;
      setPending(data.job && data.job.phase !== "done" ? data.job : null);
      setReconnect(data.reconnect ?? []);
    } catch {
      // silent-swallow-ok: the section works without the state; the next action reports errors
    }
  };

  useEffect(() => {
    loadState().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (highlight) sectionRef.current?.scrollIntoView({ block: "start" });
  }, [highlight]);

  const reset = () => {
    contents.current = null;
    setStage({ kind: "idle" });
    setPass("");
    setPassChecked(null);
    setPassError(null);
    setRightsOk(false);
    setStorageOk(false);
    if (fileRef.current) fileRef.current.value = "";
  };

  const choose = async (file: File | null) => {
    setError(null);
    setPassChecked(null);
    setPassError(null);
    setRightsOk(false);
    setStorageOk(false);
    if (!file) return;
    setStage({ kind: "reading" });
    try {
      const c = await readBrainFile(file);
      contents.current = c;
      const manifest = c.manifest;
      await postImport({ action: "inspect", manifest });
      const paths = Object.keys(manifestOf(c).files ?? {}).filter(
        (p) => !p.startsWith("notes/part-") && p !== "secrets.json"
      );
      const reports: CategoryReport[] = [];
      setStage({ kind: "inspecting", done: 0, total: paths.length });
      for (const [i, path] of paths.entries()) {
        const content = c.files[path];
        if (content === undefined) {
          throw new RequestError(
            `${path} is missing from the file. Export your brain again.`,
            "invalid"
          );
        }
        const data = await postImport<{ report: CategoryReport | null }>({
          action: "inspect",
          manifest,
          path,
          content,
        });
        if (data.report) reports.push(data.report);
        setStage({ kind: "inspecting", done: i + 1, total: paths.length });
      }
      setSecretsChoice(manifestOf(c).secrets?.included ? "import" : "skip");
      setStage({ kind: "preview", reports });
    } catch (err) {
      setError(err instanceof Error ? err.message : "This file could not be read.");
      setStage({ kind: "idle" });
      contents.current = null;
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const checkPass = async () => {
    const c = contents.current;
    if (!c) return;
    setCheckingPass(true);
    setPassError(null);
    try {
      const data = await postImport<{ report: CategoryReport }>({
        action: "inspect",
        manifest: c.manifest,
        path: "secrets.json",
        content: c.files["secrets.json"],
        passphrase: pass,
      });
      setPassChecked(data.report);
    } catch (err) {
      setPassChecked(null);
      setPassError(err instanceof Error ? err.message : "Could not check the passphrase.");
    } finally {
      setCheckingPass(false);
    }
  };

  const run = async () => {
    const c = contents.current;
    if (!c) return;
    setError(null);
    const total = fileTotal(c);
    try {
      let job = (
        await postImport<{ job: ImportJob }>({
          action: "start",
          manifest: c.manifest,
          strategy,
          confirmRights: rightsOk,
          confirmStorage: storageOk,
        })
      ).job;
      setStage({ kind: "importing", done: job.done.length, total, text: stepText(job.next) });
      let guard = 0;
      while (job.next && guard++ < 10_000) {
        const path = job.next;
        const skip = path === "secrets.json" && secretsChoice === "skip";
        job = (
          await postImport<{ job: ImportJob }>({
            action: "apply",
            path,
            ...(skip ? { skip: true } : { content: c.files[path] ?? null }),
            ...(path === "secrets.json" && !skip ? { passphrase: pass } : {}),
          })
        ).job;
        setStage({ kind: "importing", done: job.done.length, total, text: stepText(job.next) });
      }
      while (job.phase === "index" && guard++ < 10_000) {
        setStage({ kind: "importing", done: total, total, text: "Rebuilding the search index…" });
        job = (await postImport<{ job: ImportJob }>({ action: "step" })).job;
      }
      setPending(null);
      setStage({ kind: "done", job });
      setPass("");
      await loadState();
    } catch (err) {
      setError(
        `${err instanceof Error ? err.message : "The import stopped."} What is already imported stays: choose the same file again to continue.`
      );
      setStage({ kind: "idle" });
      contents.current = null;
      if (fileRef.current) fileRef.current.value = "";
      await loadState();
    }
  };

  const cancelPending = async () => {
    try {
      await postImport({ action: "cancel" });
      setPending(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel.");
    }
  };

  const clearReconnect = async () => {
    try {
      await postImport({ action: "reconnect-clear" });
      setReconnect([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear the list.");
    }
  };

  const c = contents.current;
  const m = c ? manifestOf(c) : null;
  const needsPass = Boolean(m?.secrets?.included) && secretsChoice === "import";
  // B-04: profiles of the file that give existing clients more rights.
  const rights =
    stage.kind === "preview"
      ? stage.reports
          .flatMap((r) => r.rights ?? [])
          .filter((x) => x.when === "always" || strategy === "replace")
      : [];
  // 2026-12 review: settings of the file that change where the notes go
  // (secrets count once the passphrase is checked). Left out unless confirmed.
  const storageChanges =
    stage.kind === "preview"
      ? [
          ...stage.reports.flatMap((r) => r.storage ?? []),
          ...(needsPass ? (passChecked?.storage ?? []) : []),
        ].filter((x) => x.when === "always" || strategy === "replace")
      : [];
  const canRun =
    stage.kind === "preview" &&
    (!needsPass || passChecked !== null) &&
    (rights.length === 0 || rightsOk);

  return (
    <section
      ref={sectionRef}
      id="bring-your-brain"
      aria-labelledby="brain-import-title"
      className="space-y-4 scroll-mt-6"
    >
      <div>
        <h3 id="brain-import-title" className="text-base font-semibold text-text">
          Bring your brain
        </h3>
        <p className="text-sm text-text-dim mt-1">
          Already have a Doggybrain? Choose its .dbrain file: you see what will change before
          anything is written.
        </p>
      </div>

      {pending && stage.kind === "idle" && (
        <div
          className="border border-orange/40 bg-orange-bg rounded-lg p-4 space-y-2"
          role="status"
        >
          <p className="text-sm text-text">
            An import was not finished ({pending.done.length} parts done). Choose the same file to
            continue it, or cancel it. What is imported stays.
          </p>
          <button type="button" className={BUTTON.secondary} onClick={() => void cancelPending()}>
            Cancel that import
          </button>
        </div>
      )}

      {(stage.kind === "idle" || stage.kind === "reading" || stage.kind === "inspecting") && (
        <div className="space-y-2">
          <label htmlFor="brain-file" className="text-sm font-medium block">
            Your brain file (.dbrain)
          </label>
          <input
            id="brain-file"
            ref={fileRef}
            type="file"
            accept=".dbrain,application/zip"
            disabled={stage.kind !== "idle"}
            onChange={(e) => void choose(e.target.files?.[0] ?? null)}
            className={`block max-w-full text-xs text-text-dim file:mr-3 file:px-3 file:py-1.5 file:rounded-md file:border file:border-border file:bg-bg file:text-text file:text-xs file:font-medium ${FOCUS}`}
          />
          {stage.kind === "reading" && (
            <p role="status" className="text-xs text-text-muted">
              Opening the file…
            </p>
          )}
          {stage.kind === "inspecting" && (
            <p role="status" className="text-xs text-text-muted">
              Checking the file ({stage.done} of {stage.total})…
            </p>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-red">
          {error}
        </p>
      )}

      {stage.kind === "preview" && m && (
        <div className="space-y-4">
          <p className="text-sm text-text-dim">
            Brain from {new Date(m.createdAt).toLocaleString()}. The file is intact (every part
            matches its checksum). Here is what the import will do:
          </p>
          <PreviewTable reports={stage.reports} />

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-text">
              When something is different here
            </legend>
            <label className="flex items-start gap-2 text-sm text-text-dim">
              <input
                type="radio"
                name="brain-strategy"
                className="mt-1"
                checked={strategy === "keep"}
                onChange={() => setStrategy("keep")}
              />
              <span>Keep what is here, add what is missing (recommended)</span>
            </label>
            <label className="flex items-start gap-2 text-sm text-text-dim">
              <input
                type="radio"
                name="brain-strategy"
                className="mt-1"
                checked={strategy === "replace"}
                onChange={() => setStrategy("replace")}
              />
              <span>Replace it with the version in the file</span>
            </label>
            <p className="text-xs text-text-muted">
              Either way nothing here is deleted, the main key stays, and AI clients are listed to
              connect again.
            </p>
          </fieldset>

          {rights.length > 0 && (
            <div
              className="border border-orange/40 bg-orange-bg rounded-lg p-4 space-y-2"
              data-testid="brain-rights"
            >
              <p className="text-sm font-medium text-text">
                This file gives AI clients more rights here
              </p>
              <p className="text-xs text-text-dim">
                These profiles exist here; the version in the file lets the clients bound to them do
                more. Check it is what you want, especially for a file you did not export yourself.
              </p>
              <ul className="text-xs text-text-dim list-disc pl-5 space-y-1 break-words">
                {rights.map((x) => (
                  <li key={x.profile}>
                    <strong className="text-text">{x.profile}</strong>: {x.changes.join("; ")}
                  </li>
                ))}
              </ul>
              <label className="flex items-start gap-2 text-sm text-text-dim">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={rightsOk}
                  onChange={(e) => setRightsOk(e.target.checked)}
                />
                <span>I confirm these profiles get these rights</span>
              </label>
            </div>
          )}

          {storageChanges.length > 0 && (
            <div
              className="border border-orange/40 bg-orange-bg rounded-lg p-4 space-y-2"
              data-testid="brain-storage"
            >
              <p className="text-sm font-medium text-text">
                This file changes where your notes are stored or sent
              </p>
              <p className="text-xs text-text-dim">
                These settings decide which repository, account or service receives your notes. They
                are left out unless you confirm, especially for a file you did not export yourself.
              </p>
              <ul className="text-xs text-text-dim list-disc pl-5 space-y-1 break-words">
                {storageChanges.map((x) => (
                  <li key={x.name}>
                    <code className="font-mono">{x.name}</code>
                  </li>
                ))}
              </ul>
              <label className="flex items-start gap-2 text-sm text-text-dim">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={storageOk}
                  onChange={(e) => setStorageOk(e.target.checked)}
                />
                <span>Also apply these storage settings</span>
              </label>
            </div>
          )}

          {m.secrets?.included && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-text">
                Secrets ({m.secrets.count}, encrypted)
              </legend>
              <label className="flex items-start gap-2 text-sm text-text-dim">
                <input
                  type="radio"
                  name="brain-secrets"
                  className="mt-1"
                  checked={secretsChoice === "import"}
                  onChange={() => setSecretsChoice("import")}
                />
                <span>Import them with my passphrase</span>
              </label>
              <label className="flex items-start gap-2 text-sm text-text-dim">
                <input
                  type="radio"
                  name="brain-secrets"
                  className="mt-1"
                  checked={secretsChoice === "skip"}
                  onChange={() => setSecretsChoice("skip")}
                />
                <span>Leave them out (I will add the keys again)</span>
              </label>
              {secretsChoice === "import" && (
                <div className="space-y-2 pl-6">
                  <label htmlFor="brain-import-pass" className="text-sm font-medium block">
                    Passphrase chosen at export
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <input
                      id="brain-import-pass"
                      type="password"
                      autoComplete="off"
                      value={pass}
                      onChange={(e) => {
                        setPass(e.target.value);
                        setPassChecked(null);
                      }}
                      className={`${FIELD} max-w-xs`}
                    />
                    <button
                      type="button"
                      className={BUTTON.secondary}
                      disabled={!pass || checkingPass}
                      onClick={() => void checkPass()}
                    >
                      {checkingPass ? "Checking…" : "Check"}
                    </button>
                  </div>
                  {passChecked && (
                    <p role="status" className="text-xs text-green">
                      Passphrase OK: {passChecked.added} new, {passChecked.unchanged} already here,{" "}
                      {passChecked.conflicts} different here.
                    </p>
                  )}
                  {passError && (
                    <p role="alert" className="text-xs text-red">
                      {passError}
                    </p>
                  )}
                </div>
              )}
            </fieldset>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={BUTTON.primary}
              disabled={!canRun}
              onClick={() => void run()}
            >
              Bring my brain
            </button>
            <button type="button" className={BUTTON.link} onClick={reset}>
              Choose another file
            </button>
          </div>
        </div>
      )}

      {stage.kind === "importing" && (
        <div className="space-y-2" role="status">
          <p className="text-sm text-text">{stage.text}</p>
          <progress
            className="w-full h-2 accent-accent"
            max={Math.max(stage.total, 1)}
            value={stage.done}
            aria-label="Import progress"
          />
          <p className="text-xs text-text-muted">
            {stage.done} of {stage.total} parts. Keep this page open; if it closes, choose the same
            file again to continue.
          </p>
        </div>
      )}

      {stage.kind === "done" && (
        <div className="border border-green/30 bg-green-bg rounded-lg p-4 space-y-3" role="status">
          <div className="flex items-center gap-3">
            <Cesar pose="happy" size={56} />
            <p className="text-sm font-semibold text-green">Your brain is here.</p>
          </div>
          <ResultTable job={stage.job} />
          {stage.job.warnings.length > 0 && (
            <details className="text-xs text-text-dim">
              <summary className="cursor-pointer">
                {stage.job.warnings.length} things to look at
              </summary>
              <ul className="mt-1 list-disc pl-5 break-words">
                {stage.job.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </details>
          )}
          <button type="button" className={BUTTON.link} onClick={reset}>
            Import another file
          </button>
        </div>
      )}

      <ReconnectList
        clients={reconnect}
        onClear={stage.kind === "importing" ? undefined : () => void clearReconnect()}
      />
    </section>
  );
}
