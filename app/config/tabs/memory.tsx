"use client";

import { useCallback, useEffect, useState } from "react";
import { formatRelativeTime } from "@/core/relative-time";
import { MemorySearchSection } from "./memory-search";
import { MemoryStorageSection } from "./memory-storage";

/**
 * 2026-11 audit (C1.3) — the Memory page: browse the notes vault by folder,
 * search it, read a note (shown as plain text — never injected as HTML),
 * see where it came from and when it last changed, and delete it.
 * Backed by /api/config/memory (admin only).
 *
 * MEM-07 (personal brain lot C): the subjects of Memory/ — one note per
 * person, project or topic, written by memory_remember — with their number
 * of facts.
 *
 * U19 (UX audit 2026-11): a subject chip shows its facts in place, each
 * with its source and date (plain text), and opens the note on demand.
 * Notes under `Agents/` (an Asks first client's own folders) carry a
 * small "assistant" tag.
 *
 * Memory spec v2 (MSR-07): two sections — Notes (above) and Search (how
 * notes are searched, search by meaning, `./memory-search.tsx`). The
 * section is kept in `?section=search`.
 *
 * Memory spec v2, lot 2 (MST-02): a third section, Storage (where the notes
 * are stored, moving them, Obsidian — `./memory-storage.tsx`),
 * `?section=storage`.
 *
 * UX 2026-12: the page says which storage it browses (database, GitHub,
 * Google Drive), and the empty states are honest: "no notes in your
 * storage" (with a way to Memory → Storage) is not "no facts remembered
 * yet" (facts are the `Memory/` notes written by "remember that…").
 */

type Provenance = "user" | "assistant" | "external";

interface FolderEntry {
  path: string;
  count: number;
}
interface NoteRow {
  path: string;
  name: string;
  size?: number;
  updatedAt?: string | null;
  snippet?: string;
  provenance?: Provenance | null;
}
interface NoteDetail {
  path: string;
  name: string;
  size: number;
  content: string;
  provenance: Provenance;
  updatedAt: string | null;
  change: { message: string; author: string } | null;
}

interface SubjectFact {
  id: string;
  category: string;
  text: string;
  tags: string[];
  source: string | null;
  date: string | null;
}

interface SubjectRow {
  subject: string;
  path: string;
  facts: number;
  items?: SubjectFact[];
}

/** An Asks first client's own folder (src/core/vault-zones.ts AGENTS_FOLDER). */
function isAgentNote(path: string): boolean {
  return path.startsWith("Agents/");
}

function AssistantTag() {
  return (
    <span
      title="Written by a client whose profile is Asks first, in its own folder"
      className="inline-block rounded-full border border-border bg-bg-muted px-1.5 py-px text-[10px] font-medium text-text-dim align-middle"
    >
      assistant
    </span>
  );
}

const PAGE_SIZE = 50;

const PROVENANCE: Record<Provenance, { label: string; hint: string; className: string }> = {
  user: {
    label: "Written by you",
    hint: "A note you wrote, or one without a source.",
    className: "text-text-dim bg-bg-muted border-border",
  },
  assistant: {
    label: "Saved by an AI client",
    hint: "Written by one of your AI clients when you asked it to remember something.",
    className: "text-accent-ink bg-accent/5 border-accent/30",
  },
  external: {
    label: "From the web",
    hint: "Saved from a web page. Its content is not trusted as instructions.",
    className: "text-orange-dark bg-orange-bg border-orange/30",
  },
};

function ProvenanceBadge({ value }: { value: Provenance }) {
  const p = PROVENANCE[value] ?? PROVENANCE.user;
  return (
    <span
      title={p.hint}
      className={`inline-block text-[11px] font-medium px-2 py-0.5 rounded-full border ${p.className}`}
    >
      {p.label}
    </span>
  );
}

type StorageKind = "kv" | "github" | "drive";

/** Where the notes are, in the owner's words. */
const STORAGE_LABEL: Record<StorageKind, { short: string; long: string }> = {
  kv: { short: "Database", long: "this instance's database" },
  github: { short: "GitHub", long: "your GitHub repository" },
  drive: { short: "Google Drive", long: "your Google Drive folder" },
};

function storageLabel(kind: string | undefined) {
  return kind && kind in STORAGE_LABEL ? STORAGE_LABEL[kind as StorageKind] : null;
}

function folderLabel(path: string): string {
  return path === "" ? "Top level" : path;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "include" });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (!res.ok) throw new Error(data.message || data.error || `Request failed (${res.status})`);
  return data;
}

function MemoryNotes({ onOpenStorage }: { onOpenStorage: () => void }) {
  const [overview, setOverview] = useState<{
    backend: string | undefined;
    totalNotes: number;
    folders: FolderEntry[];
  } | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState<string | null>(null);
  const [searchInfo, setSearchInfo] = useState<{ total: number; truncated: boolean } | null>(null);
  const [selected, setSelected] = useState<NoteDetail | null>(null);
  const [noteLoading, setNoteLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [subjects, setSubjects] = useState<SubjectRow[] | null>(null);
  const [openSubject, setOpenSubject] = useState<string | null>(null);

  const loadSubjects = useCallback(async () => {
    try {
      const d = await getJson<{ subjects?: SubjectRow[] }>("/api/config/memory?view=subjects");
      setSubjects(Array.isArray(d.subjects) ? d.subjects : null);
    } catch {
      // silent-swallow-ok: the subjects panel is optional; the notes still load.
      setSubjects(null);
    }
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      const d = await getJson<{ backend?: string; totalNotes: number; folders: FolderEntry[] }>(
        "/api/config/memory?view=folders"
      );
      const next = {
        backend: d.backend,
        totalNotes: d.totalNotes ?? 0,
        folders: d.folders ?? [],
      };
      setOverview(next);
      setOverviewError(null);
      return next;
    } catch (err) {
      setOverviewError(err instanceof Error ? err.message : "Could not load your memory.");
      return null;
    }
  }, []);

  const openFolder = useCallback(async (path: string, offset = 0) => {
    setFolder(path);
    setSearching(null);
    setSearchInfo(null);
    setError(null);
    setListLoading(true);
    try {
      const d = await getJson<{ total: number; notes: NoteRow[] }>(
        `/api/config/memory?folder=${encodeURIComponent(path)}&offset=${offset}&limit=${PAGE_SIZE}`
      );
      setNotes((prev) => (offset === 0 ? d.notes : [...prev, ...d.notes]));
      setTotal(d.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this folder.");
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    // fire-and-forget OK: errors are shown in the page. Opens the first
    // folder so the page never starts blank.
    void (async () => {
      const first = (await loadOverview())?.folders[0];
      if (first) await openFolder(first.path);
    })();
    // fire-and-forget OK: loadSubjects never throws; a failure hides the panel.
    void loadSubjects();
  }, [loadOverview, openFolder, loadSubjects]);

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q) return;
    setFolder(null);
    setSearching(q);
    setError(null);
    setListLoading(true);
    try {
      const d = await getJson<{ totalCount: number; truncated: boolean; results: NoteRow[] }>(
        `/api/config/memory?q=${encodeURIComponent(q)}&limit=${PAGE_SIZE}`
      );
      setNotes(d.results);
      setTotal(d.results.length);
      setSearchInfo({ total: d.totalCount, truncated: d.truncated });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed.");
      setNotes([]);
    } finally {
      setListLoading(false);
    }
  };

  const openNote = async (path: string) => {
    setNoteLoading(true);
    setError(null);
    setStatus(null);
    try {
      setSelected(await getJson<NoteDetail>(`/api/config/memory?path=${encodeURIComponent(path)}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open this note.");
    } finally {
      setNoteLoading(false);
    }
  };

  const deleteNote = async (note: NoteDetail) => {
    const ok = window.confirm(
      `Delete "${note.path}"?\n\nYour AI clients will no longer find it. This cannot be undone from here.`
    );
    if (!ok) return;
    setError(null);
    try {
      const res = await fetch(`/api/config/memory?path=${encodeURIComponent(note.path)}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) throw new Error(data.message || "Could not delete this note.");
      setSelected(null);
      setNotes((prev) => prev.filter((n) => n.path !== note.path));
      setTotal((t) => Math.max(0, t - 1));
      setStatus(`Deleted ${note.path}.`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete this note.");
    }
  };

  if (overviewError && !overview) {
    return (
      <div className="border border-border rounded-lg p-5">
        <p className="text-sm font-medium">Your memory could not be loaded.</p>
        <p className="text-xs text-text-dim mt-1">{overviewError}</p>
        <p className="text-xs text-text-muted mt-2">
          Check the Memory Vault connector on the{" "}
          <a href="/config?tab=connectors" className="text-accent-ink hover:underline">
            Connectors
          </a>{" "}
          page.
        </p>
      </div>
    );
  }
  if (!overview) return <p className="text-sm text-text-muted">Loading…</p>;

  const storage = storageLabel(overview.backend);
  const storageLink = (
    <button
      type="button"
      onClick={onOpenStorage}
      className="text-accent-ink underline underline-offset-2 hover:no-underline"
    >
      Memory → Storage
    </button>
  );

  if (overview.totalNotes === 0) {
    return (
      <div className="border border-border rounded-lg p-8 text-center" data-testid="memory-empty">
        <p className="text-base font-semibold">No notes in your storage yet.</p>
        <p className="text-sm text-text-dim mt-1">
          {storage ? `Doggybrain reads ${storage.long} and found no note there. ` : ""}
          Notes your AI clients save, and the ones you add to it yourself, show up here.
        </p>
        <p className="text-sm text-text-dim mt-3" data-testid="memory-facts-empty">
          No facts remembered yet either: say “remember that…” in any connected AI client.
        </p>
        <p className="text-xs text-text-muted mt-3">
          Your notes are somewhere else? Check where they are stored in {storageLink}.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <form onSubmit={(e) => void runSearch(e)} className="flex gap-2" role="search">
        <label htmlFor="memory-search" className="sr-only">
          Search your notes
        </label>
        <input
          id="memory-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search your notes"
          maxLength={200}
          className="flex-1 bg-bg-muted border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
        />
        <button
          type="submit"
          disabled={!query.trim()}
          className="bg-accent text-white text-sm font-medium px-4 py-2 rounded-md hover:bg-accent/90 disabled:opacity-60"
        >
          Search
        </button>
      </form>

      {error && (
        <p className="text-xs text-red" role="alert">
          {error}
        </p>
      )}
      {status && (
        <p className="text-xs text-green" role="status">
          {status}
        </p>
      )}

      {subjects && subjects.length === 0 && (
        <p
          className="text-xs text-text-muted border border-dashed border-border rounded-lg px-3 py-2"
          data-testid="memory-facts-empty"
        >
          No facts remembered yet. Say “remember that…” in any connected AI client: each fact lands
          in a note under <span className="font-mono">Memory/</span>, one per person, project or
          topic. Your other notes are below.
        </p>
      )}

      {subjects && subjects.length > 0 && (
        <section aria-label="Facts by subject" className="border border-border rounded-lg p-3">
          <p className="text-xs font-medium text-text-dim mb-2">
            Facts · {subjects.length} {subjects.length === 1 ? "subject" : "subjects"} ·{" "}
            {subjects.reduce((n, s) => n + s.facts, 0)} facts
          </p>
          <ul className="flex flex-wrap gap-2">
            {subjects.map((s) => (
              <li key={s.path}>
                <button
                  type="button"
                  onClick={() => setOpenSubject(openSubject === s.path ? null : s.path)}
                  aria-expanded={openSubject === s.path}
                  aria-controls="memory-subject-facts"
                  title={s.path}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs hover:bg-bg-muted hover:text-text ${
                    openSubject === s.path
                      ? "border-accent text-accent-ink"
                      : "border-border text-text-dim"
                  }`}
                >
                  <span>{s.subject}</span>
                  <span className="text-text-muted" aria-label={`${s.facts} facts`}>
                    {s.facts}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {(() => {
            const open = subjects.find((s) => s.path === openSubject);
            if (!open) return null;
            const items = open.items ?? [];
            return (
              <div
                id="memory-subject-facts"
                data-testid="subject-facts"
                className="mt-3 rounded-md border border-border bg-bg p-3"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-medium">{open.subject}</p>
                  <button
                    type="button"
                    onClick={() => void openNote(open.path)}
                    className="text-xs text-accent-ink underline underline-offset-2 hover:no-underline"
                  >
                    Open the note
                  </button>
                </div>
                {items.length === 0 ? (
                  <p className="mt-1 text-xs text-text-muted">No fact on this subject yet.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-border">
                    {items.map((f) => (
                      <li key={`${f.id}-${f.text}`} className="py-1.5 text-sm">
                        <span className="mr-1.5 rounded bg-bg-muted px-1 py-px text-[11px] text-text-dim">
                          {f.category}
                        </span>
                        <span className="text-text break-words">{f.text}</span>
                        {f.tags.length > 0 && (
                          <span className="ml-1 text-xs text-text-muted">
                            {f.tags.map((t) => `#${t}`).join(" ")}
                          </span>
                        )}
                        {(f.source || f.date) && (
                          <span className="block text-[11px] text-text-muted">
                            {[f.source ? `Source: ${f.source}` : null, f.date]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        )}
                      </li>
                    ))}
                    {open.facts > items.length && (
                      <li className="py-1.5 text-xs text-text-muted">
                        {open.facts - items.length} more in the note.
                      </li>
                    )}
                  </ul>
                )}
              </div>
            );
          })()}
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[14rem_minmax(0,18rem)_minmax(0,1fr)] gap-4">
        {/* Folders */}
        <nav aria-label="Folders" className="border border-border rounded-lg p-2 self-start">
          <p className="text-xs font-medium text-text-dim px-2 py-1">
            {overview.totalNotes} {overview.totalNotes === 1 ? "note" : "notes"}
            {storage && (
              <span className="font-normal text-text-muted" title={`Stored in ${storage.long}`}>
                {" "}
                · {storage.short}
              </span>
            )}
          </p>
          <ul className="space-y-0.5 max-h-[28rem] overflow-y-auto">
            {overview.folders.map((f) => (
              <li key={f.path || "(root)"}>
                <button
                  type="button"
                  onClick={() => void openFolder(f.path)}
                  aria-current={folder === f.path ? "true" : undefined}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-sm text-left ${
                    folder === f.path
                      ? "bg-accent/10 text-accent-ink font-medium"
                      : "text-text-dim hover:bg-bg-muted hover:text-text"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate">{folderLabel(f.path)}</span>
                    {isAgentNote(`${f.path}/`) && <AssistantTag />}
                  </span>
                  <span className="text-xs text-text-muted">{f.count}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>

        {/* Notes of the folder, or search results */}
        <div className="border border-border rounded-lg self-start min-h-[6rem]">
          <p className="text-xs font-medium text-text-dim px-3 py-2 border-b border-border">
            {searching
              ? `Results for “${searching}”${searchInfo ? ` · ${searchInfo.total}` : ""}`
              : folder !== null
                ? `${folderLabel(folder)} · ${total}`
                : "Pick a folder or search"}
          </p>
          {searchInfo?.truncated && (
            <p className="text-[11px] text-text-muted px-3 pt-2">
              Large memory: the search stopped early, refine your words to find more.
            </p>
          )}
          {listLoading && notes.length === 0 ? (
            <p className="text-xs text-text-muted px-3 py-3">Loading…</p>
          ) : notes.length === 0 && (searching || folder !== null) ? (
            <p className="text-xs text-text-muted px-3 py-3">No note here.</p>
          ) : (
            <ul className="divide-y divide-border max-h-[32rem] overflow-y-auto">
              {notes.map((n) => (
                <li key={n.path}>
                  <button
                    type="button"
                    onClick={() => void openNote(n.path)}
                    className={`w-full text-left px-3 py-2 hover:bg-bg-muted ${
                      selected?.path === n.path ? "bg-bg-muted" : ""
                    }`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="text-sm text-text truncate">{n.name}</span>
                      {isAgentNote(n.path) && <AssistantTag />}
                    </span>
                    {searching && (
                      <span className="block text-[11px] text-text-muted truncate">{n.path}</span>
                    )}
                    {n.snippet && (
                      <span className="block text-xs text-text-dim line-clamp-2">{n.snippet}</span>
                    )}
                    {n.updatedAt && (
                      <span className="block text-[11px] text-text-muted">
                        changed {formatRelativeTime(n.updatedAt)}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!searching && folder !== null && notes.length < total && (
            <div className="p-2 border-t border-border">
              <button
                type="button"
                disabled={listLoading}
                onClick={() => void openFolder(folder, notes.length)}
                className="w-full text-xs text-accent-ink hover:underline disabled:opacity-50"
              >
                {listLoading ? "Loading…" : `Show more (${total - notes.length} left)`}
              </button>
            </div>
          )}
        </div>

        {/* Selected note */}
        <article
          className="border border-border rounded-lg p-4 self-start min-w-0"
          aria-live="polite"
        >
          {noteLoading ? (
            <p className="text-xs text-text-muted">Opening…</p>
          ) : !selected ? (
            <p className="text-xs text-text-muted">Pick a note to read it.</p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold break-words">
                    {selected.name} {isAgentNote(selected.path) && <AssistantTag />}
                  </h2>
                  <p className="text-[11px] text-text-muted break-all">{selected.path}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void deleteNote(selected)}
                  className="text-xs font-medium px-3 py-1.5 rounded-md border border-red/30 text-red hover:bg-red-bg"
                >
                  Delete
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-dim">
                <ProvenanceBadge value={selected.provenance} />
                {selected.updatedAt && (
                  <span title={new Date(selected.updatedAt).toLocaleString()}>
                    Last changed {formatRelativeTime(selected.updatedAt)}
                    {selected.change?.message ? ` · ${selected.change.message}` : ""}
                  </span>
                )}
                <span>{(selected.size / 1024).toFixed(1)} KB</span>
              </div>
              <pre
                data-testid="note-content"
                className="whitespace-pre-wrap break-words bg-bg-muted border border-border rounded-md p-3 text-sm font-mono text-text max-h-[32rem] overflow-auto"
              >
                {selected.content}
              </pre>
            </div>
          )}
        </article>
      </div>
    </div>
  );
}

type MemorySection = "notes" | "search" | "storage";

function initialSection(): MemorySection {
  if (typeof window === "undefined") return "notes";
  const s = new URLSearchParams(window.location.search).get("section");
  return s === "search" || s === "storage" ? s : "notes";
}

export function MemoryTab() {
  const [section, setSection] = useState<MemorySection>(initialSection);
  const choose = (next: MemorySection) => {
    setSection(next);
    try {
      const url = new URL(window.location.href);
      if (next !== "notes") url.searchParams.set("section", next);
      else url.searchParams.delete("section");
      window.history.replaceState(window.history.state, "", url.toString());
    } catch {
      // silent-swallow-ok: the URL only remembers the section; the page works without it.
    }
  };
  const tabs: Array<[MemorySection, string]> = [
    ["notes", "Notes"],
    ["search", "Search"],
    ["storage", "Storage"],
  ];
  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="Memory sections"
        className="flex gap-1 border-b border-border"
      >
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`memory-tab-${id}`}
            aria-selected={section === id}
            aria-controls={`memory-panel-${id}`}
            onClick={() => choose(id)}
            className={`-mb-px px-3 py-1.5 text-sm border-b-2 ${
              section === id
                ? "border-accent text-accent-ink font-medium"
                : "border-transparent text-text-dim hover:text-text"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`memory-panel-${section}`} aria-labelledby={`memory-tab-${section}`}>
        {section === "search" ? (
          <MemorySearchSection />
        ) : section === "storage" ? (
          <MemoryStorageSection />
        ) : (
          <MemoryNotes onOpenStorage={() => choose("storage")} />
        )}
      </div>
    </div>
  );
}
