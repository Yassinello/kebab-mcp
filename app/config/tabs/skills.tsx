"use client";

import { Cesar } from "../../components/cesar";
import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ImportSkillModal } from "./skills-import-modal";
import { SkillComposer } from "./skill-composer";
import { SkillEditPage } from "./skill-edit-page";
import { BundleImportModal } from "./skills-bundle-import-modal";
import { KEBAB_SKILL_PANEL, KebabSkillPanel, SkillsEverywherePanel } from "./skills-everywhere";
import { AddSkillChooser, type AddSkillStep } from "./skills-add-chooser";
import { OutlineIcon } from "../../components/outline-icon";
import { formatRelativeTime } from "@/core/relative-time";
import { BUTTON } from "../../components/buttons";
import {
  ListSection,
  RowChevron,
  RowList,
  RowMeta,
  StatusDot,
  type RowTone,
} from "../../components/list-rows";

interface SkillArgument {
  name: string;
  description?: string;
  required?: boolean;
}

interface SkillSourceInline {
  type: "inline";
}
interface SkillSourceRemote {
  type: "remote";
  url: string;
  cachedContent?: string;
  cachedAt?: string;
  lastError?: string;
}
type SkillSource = SkillSourceInline | SkillSourceRemote;

interface SkillSyncState {
  target: string;
  lastSyncedHash: string;
  lastSyncedAt: string;
  lastSyncStatus: "ok" | "error";
  lastSyncError?: string;
}

interface Skill {
  id: string;
  name: string;
  description: string;
  content: string;
  arguments: SkillArgument[];
  toolsAllowed?: string[];
  source: SkillSource;
  syncState?: Record<string, SkillSyncState>;
  tags?: string[];
  files?: { path: string; size: number }[];
  exposeAsTool?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Agent Skills name used by skill_load (`meeting_prep` → `meeting-prep`). */
function agentName(id: string): string {
  return id.replace(/_/g, "-");
}

function download(href: string) {
  window.location.href = href;
}

interface SyncTarget {
  name: string;
  path: string;
}

interface SkillVersionSummary {
  version: number;
  savedAt: string;
  name: string;
  description: string;
  contentPreview: string;
}

export function SkillsTab() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editId = searchParams.get("edit");

  if (editId) {
    return <SkillEditPage skillId={editId} />;
  }

  // Old sub-tab links: ?sub=templates opens the chooser on its templates,
  // ?sub=clients the "every AI client" card.
  const sub = searchParams.get("sub");
  return (
    <SkillsListView
      router={router}
      focusKebabSkill={searchParams.get("panel") === KEBAB_SKILL_PANEL}
      openClients={sub === "clients"}
      openTemplates={sub === "templates"}
    />
  );
}

/**
 * Simplification 2026-11: one list. Your skills first, one "Add a skill"
 * button (write, template, file, URL, compose), then two folded help
 * cards: using your skills in every AI client, and how skills work.
 */
function SkillsListView({
  router,
  focusKebabSkill = false,
  openClients = false,
  openTemplates = false,
}: {
  router: ReturnType<typeof useRouter>;
  /** Contract 3: /config?tab=skills&panel=kebab-skill. */
  focusKebabSkill?: boolean;
  /** Old ?sub=clients link: the "every AI client" card starts open. */
  openClients?: boolean;
  /** Old ?sub=templates link: the chooser starts on its templates. */
  openTemplates?: boolean;
}) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [bundleImportOpen, setBundleImportOpen] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [versionMap, setVersionMap] = useState<Record<string, number>>({});
  // SKX-04 / SKX-07: per skill id, why it is not served through the MCP
  // skills extension, and when it was last used.
  const [nativeIssues, setNativeIssues] = useState<Record<string, string>>({});
  const [lastUsed, setLastUsed] = useState<Record<string, string>>({});
  const [historyOpen, setHistoryOpen] = useState<string | null>(null);
  const [historyData, setHistoryData] = useState<SkillVersionSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [syncTargets, setSyncTargets] = useState<SyncTarget[]>([]);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [clientsOpen, setClientsOpen] = useState(focusKebabSkill || openClients);
  const [chooser, setChooser] = useState<AddSkillStep | null>(openTemplates ? "templates" : null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("kebab.skills.helpOpen");
      if (saved !== null) setHelpOpen(saved === "1");
    } catch {
      /* localStorage unavailable — keep default */
    }
  }, []);

  const toggleHelp = () => {
    setHelpOpen((v) => {
      const next = !v;
      try {
        localStorage.setItem("kebab.skills.helpOpen", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const loadVersions = useCallback(async (skillIds: string[]) => {
    const map: Record<string, number> = {};
    await Promise.all(
      skillIds.map(async (id) => {
        try {
          const res = await fetch(`/api/config/skill-versions?id=${id}`, {
            credentials: "include",
          });
          const data = await res.json();
          if (data.ok) map[id] = data.currentVersion || 0;
        } catch {
          /* ignore */
        }
      })
    );
    setVersionMap((prev) => ({ ...prev, ...map }));
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/config/skills", { credentials: "include" });
      const data = await res.json();
      if (data.ok) {
        const skillList = data.skills || [];
        setSkills(skillList);
        setNativeIssues(data.nativeIssues || {});
        setLastUsed(data.lastUsed || {});
        loadVersions(skillList.map((s: Skill) => s.id));
      }
    } finally {
      setLoading(false);
    }
  }, [loadVersions]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    fetch("/api/config/skills-sync-targets", { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) setSyncTargets(d.targets || []);
      })
      .catch(() => {
        /* ignore */
      });
  }, []);

  const startCreate = () => {
    router.push("/config?tab=skills&edit=new");
  };

  const startEdit = (skill: Skill) => {
    router.push(`/config?tab=skills&edit=${skill.id}`);
  };

  const deleteSkill = async (id: string) => {
    if (!confirm("Delete this skill? This cannot be undone.")) return;
    try {
      const res = await fetch(`/api/config/skills/${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json();
      if (data.ok) await reload();
      else alert(data.error || "Delete failed");
    } catch {
      alert("Network error");
    }
  };

  const refreshSkill = async (id: string) => {
    setRefreshing(id);
    try {
      const res = await fetch(`/api/config/skills/${id}/refresh`, {
        method: "POST",
        credentials: "include",
      });
      const data = await res.json();
      if (data.ok) await reload();
      else alert(data.error || "Refresh failed");
    } catch {
      alert("Network error");
    }
    setRefreshing(null);
  };

  const exportSkill = (id: string) => {
    window.location.href = `/api/config/skills/${id}/export`;
  };

  const syncSkill = async (id: string, targetName?: string) => {
    setSyncing(id);
    try {
      const res = await fetch(`/api/config/skills/${id}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(targetName ? { target: targetName } : { all: true }),
      });
      const data = await res.json();
      if (data.ok) {
        setFlash(`Synced to ${data.results.map((r: { target: string }) => r.target).join(", ")}`);
        setTimeout(() => setFlash(null), 2500);
        await reload();
      } else {
        const failed = (data.results || [])
          .filter((r: { ok: boolean }) => !r.ok)
          .map((r: { target: string; error?: string }) => `${r.target}: ${r.error ?? "error"}`);
        alert(failed.join("\n") || data.error || "Sync failed");
      }
    } catch {
      alert("Network error");
    }
    setSyncing(null);
  };

  const syncAllSkills = async () => {
    if (syncTargets.length === 0) {
      alert("No sync targets configured. Set KEBAB_SKILLS_SYNC_TARGETS env var.");
      return;
    }
    setSyncingAll(true);
    const failed: string[] = [];
    for (const skill of skills) {
      try {
        const res = await fetch(`/api/config/skills/${skill.id}/sync`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ all: true }),
        });
        const data = await res.json();
        if (!data.ok) failed.push(skill.id);
      } catch {
        failed.push(skill.id);
      }
    }
    setSyncingAll(false);
    if (failed.length > 0) {
      alert(`Sync failed for: ${failed.join(", ")}`);
    } else {
      setFlash(`Synced ${skills.length} skills`);
      setTimeout(() => setFlash(null), 2500);
    }
    await reload();
  };

  const computeDrift = (skill: Skill): { stale: boolean; targets: string[] } => {
    const state = skill.syncState ?? {};
    const staleTargets: string[] = [];
    for (const [targetName, s] of Object.entries(state)) {
      if (s.lastSyncStatus !== "ok") continue;
      if (new Date(skill.updatedAt).getTime() > new Date(s.lastSyncedAt).getTime()) {
        staleTargets.push(targetName);
      }
    }
    return { stale: staleTargets.length > 0, targets: staleTargets };
  };

  const toggleHistory = async (skillId: string) => {
    if (historyOpen === skillId) {
      setHistoryOpen(null);
      setHistoryData([]);
      return;
    }
    setHistoryOpen(skillId);
    setHistoryLoading(true);
    try {
      const res = await fetch(`/api/config/skill-versions?id=${skillId}`, {
        credentials: "include",
      });
      const data = await res.json();
      if (data.ok) setHistoryData(data.versions || []);
      else setHistoryData([]);
    } catch {
      setHistoryData([]);
    }
    setHistoryLoading(false);
  };

  const rollbackTo = async (skillId: string, version: number) => {
    if (
      !confirm(
        `Rollback to version ${version}? A new version will be created with the old content.`
      )
    )
      return;
    setRollingBack(true);
    try {
      const res = await fetch("/api/config/skill-rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: skillId, version }),
      });
      const data = await res.json();
      if (data.ok) {
        setFlash("Rolled back");
        setTimeout(() => setFlash(null), 2000);
        setHistoryOpen(null);
        await reload();
      } else {
        alert(data.error || "Rollback failed");
      }
    } catch {
      alert("Network error");
    }
    setRollingBack(false);
  };

  if (loading) {
    return <p className="text-sm text-text-muted">Loading skills...</p>;
  }

  const tagCounts = new Map<string, number>();
  for (const sk of skills)
    for (const t of sk.tags ?? []) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
  const allTags = [...tagCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const visible = tagFilter ? skills.filter((sk) => (sk.tags ?? []).includes(tagFilter)) : skills;

  const secondaryBtn =
    "text-sm font-medium text-text-dim hover:text-text bg-bg hover:bg-bg-muted px-3 py-1.5 border border-border rounded-lg whitespace-nowrap disabled:opacity-60";
  const showFlash = (message: string, ms = 2500) => {
    setFlash(message);
    setTimeout(() => setFlash(null), ms);
  };

  return (
    <div className="space-y-10">
      {flash && (
        <p
          role="status"
          className="inline-block text-xs font-medium text-green bg-green-bg px-2.5 py-1 rounded-full"
        >
          {flash}
        </p>
      )}
      <ListSection
        id="skills-library-title"
        title={
          <>
            Your skills
            {skills.length > 0 && (
              <span className="ml-2 text-sm font-normal text-text-muted tabular-nums">
                {skills.length}
              </span>
            )}
          </>
        }
        description="Reusable instructions every connected AI client can load. Open a row for its details and history."
        actions={
          !composerOpen && (
            <>
              {syncTargets.length > 0 && skills.length > 0 && (
                <button
                  onClick={syncAllSkills}
                  disabled={syncingAll}
                  className={secondaryBtn}
                  title={`Sync all skills to ${syncTargets.map((t) => t.name).join(", ")}`}
                >
                  {syncingAll ? "Syncing..." : "Sync all"}
                </button>
              )}
              {/* One primary action: every way to add a skill is in the chooser. */}
              <button
                type="button"
                onClick={() => setChooser("menu")}
                aria-haspopup="dialog"
                className={BUTTON.primary}
              >
                Add a skill
              </button>
            </>
          )
        }
      >
        {composerOpen && (
          <div className="mb-6">
            <SkillComposer
              onClose={() => setComposerOpen(false)}
              onCreated={async () => {
                setComposerOpen(false);
                showFlash("Skill created via composer");
                await reload();
              }}
            />
          </div>
        )}

        {allTags.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap text-xs mb-4">
            <span className="text-text-muted">Tags:</span>
            <button
              type="button"
              onClick={() => setTagFilter(null)}
              aria-pressed={tagFilter === null}
              className={`px-2 py-0.5 rounded-full border ${tagFilter === null ? "border-accent text-accent-ink" : "border-border text-text-dim"}`}
            >
              all ({skills.length})
            </button>
            {allTags.map(([t, n]) => (
              <button
                key={t}
                type="button"
                onClick={() => setTagFilter(tagFilter === t ? null : t)}
                aria-pressed={tagFilter === t}
                className={`px-2 py-0.5 rounded-full border ${tagFilter === t ? "border-accent text-accent-ink" : "border-border text-text-dim"}`}
              >
                #{t} ({n})
              </button>
            ))}
          </div>
        )}

        {skills.length === 0 ? (
          <div className="flex items-center gap-4 border-t border-b border-border py-6 text-sm text-text-dim">
            <Cesar pose="sleep" size={110} />
            <p>
              No skills yet: a skill teaches every AI client how you like a task done.{" "}
              <button type="button" onClick={() => setChooser("templates")} className={BUTTON.link}>
                Start from a template
              </button>
            </p>
          </div>
        ) : (
          <RowList>
            {visible.map((skill) => (
              <SkillRow
                key={skill.id}
                skill={skill}
                drift={computeDrift(skill)}
                syncedTargets={Object.keys(skill.syncState ?? {}).filter(
                  (t) => (skill.syncState ?? {})[t]?.lastSyncStatus === "ok"
                )}
                version={versionMap[skill.id] ?? 0}
                nativeIssue={nativeIssues[skill.id] ?? null}
                lastUsed={lastUsed[skill.id] ?? null}
                syncTargets={syncTargets}
                refreshing={refreshing === skill.id}
                syncing={syncing === skill.id}
                historyOpen={historyOpen === skill.id}
                historyLoading={historyLoading}
                historyData={historyData}
                rollingBack={rollingBack}
                onEdit={() => startEdit(skill)}
                onDelete={() => deleteSkill(skill.id)}
                onRefresh={() => refreshSkill(skill.id)}
                onSync={() => syncSkill(skill.id)}
                onToggleHistory={() => toggleHistory(skill.id)}
                onExport={() => exportSkill(skill.id)}
                onDownloadZip={() => download(`/api/config/skills/${skill.id}/export?format=zip`)}
                onDownloadRelay={() =>
                  download(`/api/config/skills/${skill.id}/export?format=relay`)
                }
                onRollback={(version) => rollbackTo(skill.id, version)}
              />
            ))}
          </RowList>
        )}

        {(skills.length > 0 || syncTargets.length > 0) && (
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-text-dim">
            {skills.length > 0 && (
              <button
                type="button"
                onClick={() => download("/api/config/skills/export-all")}
                title="Download the whole library as Agent Skills folders (.zip)"
                className={BUTTON.link}
              >
                Download all skills (.zip)
              </button>
            )}
            {syncTargets.length > 0 && (
              <p>
                Sync targets:{" "}
                {syncTargets.map((t) => (
                  <code key={t.name} className="mr-2">
                    {t.name} → {t.path}
                  </code>
                ))}
              </p>
            )}
          </div>
        )}
      </ListSection>

      <div className="border-t border-border">
        <FoldedCard
          id="skills-every-client"
          icon="devices"
          title="Use your skills in every AI client"
          text="The Doggybrain skill for Claude and ChatGPT, native copies, per-client tags."
          open={clientsOpen}
          onToggle={() => setClientsOpen((o) => !o)}
        >
          <div className="space-y-6">
            <KebabSkillPanel
              tags={allTags.map(([t]) => t)}
              focus={focusKebabSkill}
              primary={focusKebabSkill}
            />
            <SkillsEverywherePanel embedded />
          </div>
        </FoldedCard>
        <SkillsHelp open={helpOpen} onToggle={toggleHelp} />
      </div>

      {chooser && (
        <AddSkillChooser
          initialStep={chooser}
          refreshKey={skills.map((sk) => `${sk.id}:${sk.updatedAt}`).join("|")}
          onClose={() => setChooser(null)}
          onWrite={startCreate}
          onImportFile={() => setBundleImportOpen(true)}
          onImportUrl={() => setImportOpen(true)}
          onCompose={() => setComposerOpen(true)}
          onInstalled={async (message) => {
            showFlash(message);
            await reload();
          }}
        />
      )}

      {bundleImportOpen && (
        <BundleImportModal
          onClose={() => setBundleImportOpen(false)}
          onImported={async (summary) => {
            setBundleImportOpen(false);
            showFlash(`Imported: ${summary}`, 3000);
            await reload();
          }}
        />
      )}

      {importOpen && (
        <ImportSkillModal
          onClose={() => setImportOpen(false)}
          onImported={async () => {
            setImportOpen(false);
            showFlash("Skill imported");
            await reload();
          }}
        />
      )}
    </div>
  );
}

/** A folded help card under the list: icon, title, one line, chevron. */
function FoldedCard({
  id,
  icon,
  title,
  text,
  open,
  onToggle,
  children,
}: {
  id: string;
  icon: string;
  title: string;
  text: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="border-b border-border">
      <h2 id={`${id}-title`} className="m-0">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={id}
          className="w-full flex items-center gap-3 py-3 px-1 text-left rounded-md hover:bg-bg-muted/60 transition-colors focus-visible:outline-3 focus-visible:outline-accent"
        >
          <span className="text-text-dim shrink-0">
            <OutlineIcon name={icon} size={20} />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[15px] font-medium text-text">{title}</span>
            <span className="block text-[13px] text-text-dim mt-0.5">{text}</span>
          </span>
          <span
            aria-hidden="true"
            className={`text-text-muted inline-flex transition-transform ${open ? "rotate-90" : ""}`}
          >
            <OutlineIcon name="chevron" size={16} />
          </span>
        </button>
      </h2>
      <div id={id} hidden={!open} className="pl-1 sm:pl-11 pr-1 pb-6 pt-1">
        {open && children}
      </div>
    </section>
  );
}

/** "How to use skills": a closed-by-default explainer under the library. */
function SkillsHelp({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <FoldedCard
      id="skills-help"
      icon="help"
      title="How to use skills"
      text="What skills are, how clients see them, and when to reach for one."
      open={open}
      onToggle={onToggle}
    >
      <div className="text-sm text-text-dim space-y-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-1">
            What is a skill?
          </h3>
          <p>
            Reusable instructions in the open <strong>Agent Skills</strong> format (a{" "}
            <code>SKILL.md</code> + optional bundled files such as references or scripts) — the same
            format Claude, ChatGPT, Codex and Claude Code use. Optional typed{" "}
            <strong>arguments</strong> fill <code>{`{{placeholders}}`}</code>.
          </p>
        </div>
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-1">
            How clients see it
          </h3>
          <p>
            Every client connected to Doggybrain gets your catalogue (name + description) and loads
            a skill on demand with <code className="text-text">skill_load</code> — so 50 skills cost
            3 tools, not 50. Skills also appear as prompts (slash commands) and{" "}
            <code>skill://</code> resources, and clients that support MCP skills (Claude, Claude
            Code, VS Code) list and load them natively. Older skills, or ones you opt in,
            additionally keep a dedicated <code className="text-text">skill_&lt;name&gt;</code>{" "}
            tool. The <strong>description</strong> is what the model reads to decide when to use a
            skill, so make it precise.
          </p>
        </div>
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-1">
            When to use a skill (vs a direct prompt)
          </h3>
          <ul className="list-disc pl-5 space-y-1">
            <li>
              <strong>Use a skill</strong> when you repeat the same prompt shape often (status
              reports, brief drafts, code reviews) — the LLM picks it for you and arguments enforce
              the structure.
            </li>
            <li>
              <strong>Use a direct prompt</strong> for one-shot, exploratory questions where the
              structure isn&apos;t reusable.
            </li>
            <li>
              Bundle a skill with <code className="text-text">toolsAllowed</code> when you want to
              constrain which integrations it touches (governance + reviewability).
            </li>
          </ul>
        </div>
        <p className="text-xs text-text-muted pt-1">
          Tip: use <strong className="text-text-dim">{`{{argument}}`}</strong> placeholders in the
          body to inject typed inputs from the caller.
        </p>
      </div>
    </FoldedCard>
  );
}

function SkillRow({
  skill,
  drift,
  syncedTargets,
  version,
  nativeIssue,
  lastUsed,
  syncTargets,
  refreshing,
  syncing,
  historyOpen,
  historyLoading,
  historyData,
  rollingBack,
  onEdit,
  onDelete,
  onRefresh,
  onSync,
  onToggleHistory,
  onExport,
  onDownloadZip,
  onDownloadRelay,
  onRollback,
}: {
  skill: Skill;
  drift: { stale: boolean; targets: string[] };
  syncedTargets: string[];
  version: number;
  /** SKX-04: why the MCP skills extension cannot serve this skill, if so. */
  nativeIssue: string | null;
  /** SKX-07: ISO time of the last use (tool call or native load), if known. */
  lastUsed: string | null;
  syncTargets: SyncTarget[];
  refreshing: boolean;
  syncing: boolean;
  historyOpen: boolean;
  historyLoading: boolean;
  historyData: SkillVersionSummary[];
  rollingBack: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onRefresh: () => void;
  onSync: () => void;
  onToggleHistory: () => void;
  onExport: () => void;
  onDownloadZip: () => void;
  onDownloadRelay: () => void;
  onRollback: (version: number) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const close = () => setMenuOpen(false);
  const run = (fn: () => void) => () => {
    close();
    fn();
  };

  const isRemote = skill.source.type === "remote";
  const remoteHasError = skill.source.type === "remote" && !!skill.source.lastError;
  const callName = skill.exposeAsTool !== false ? `skill_${skill.id}` : agentName(skill.id);
  const status: { tone: RowTone; label: string } | null = remoteHasError
    ? { tone: "warn", label: "Fetch error" }
    : drift.stale
      ? { tone: "warn", label: "Out of sync" }
      : null; // U25: a live skill needs no pill; only a state that asks for attention gets one.
  const detailsId = `skill-${skill.id}-details`;
  const fileCount = skill.files?.length ?? 0;
  const toolCount = skill.toolsAllowed?.length ?? 0;
  const menuItem =
    "w-full text-left text-sm px-3 py-2 text-text-dim hover:bg-bg-muted hover:text-text disabled:opacity-60";

  return (
    <li className="border-b border-border">
      <div
        onClick={onEdit}
        className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 sm:px-2 py-4 cursor-pointer"
        title="Click to edit"
      >
        <span className="text-text-dim shrink-0 self-start mt-0.5">
          <OutlineIcon name="sparkles" size={20} />
        </span>
        <div className="flex-1 min-w-[11rem]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEdit();
              }}
              className="text-left text-[15px] font-medium text-text hover:underline focus-visible:outline-3 focus-visible:outline-accent rounded-sm"
            >
              {skill.name}
            </button>
            {status && <StatusDot tone={status.tone} label={status.label} />}
            {syncedTargets.length > 0 && !status && <RowMeta>Synced</RowMeta>}
            {(skill.tags ?? []).map((t) => (
              <span key={t} className="text-[11px] px-1.5 py-0.5 rounded bg-bg-muted text-text-dim">
                #{t}
              </span>
            ))}
            {nativeIssue && (
              <span
                className="text-[11px] px-1.5 py-0.5 rounded border border-border text-text-dim"
                title={`${nativeIssue}. Clients that load skills natively (MCP skills extension) do not see this skill; it still works through skill_load and skills_list. Create it again under a valid name to fix this.`}
              >
                Tools only
              </span>
            )}
          </div>
          <p className="text-[13px] text-text-dim mt-0.5 line-clamp-2 md:line-clamp-none md:truncate">
            {skill.description || <em className="text-text-muted">no description</em>}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-3 shrink-0">
          {lastUsed && (
            <span title={`Last used ${new Date(lastUsed).toLocaleString()}`}>
              <RowMeta>Used {formatRelativeTime(lastUsed)}</RowMeta>
            </span>
          )}
          {version > 0 && <RowMeta>v{version}</RowMeta>}
          <div
            className="relative shrink-0"
            ref={menuRef}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            role="presentation"
          >
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              className="text-[13px] font-medium text-text-dim hover:text-text border border-border hover:bg-bg-muted rounded-lg px-2.5 py-1 inline-flex items-center gap-1"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="Skill actions"
            >
              Actions
              <span
                aria-hidden="true"
                className={`inline-flex transition-transform ${menuOpen ? "rotate-180" : ""}`}
              >
                <OutlineIcon name="chevron-down" size={12} />
              </span>
            </button>
            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1 w-60 bg-bg border border-border rounded-lg shadow-lg overflow-hidden z-10 py-1"
              >
                <button type="button" role="menuitem" onClick={run(onEdit)} className={menuItem}>
                  Edit
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={run(onToggleHistory)}
                  className={menuItem}
                >
                  {historyOpen ? "Hide history" : "View history"}
                </button>
                {isRemote && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={run(onRefresh)}
                    disabled={refreshing}
                    className={menuItem}
                  >
                    {refreshing ? "Refreshing..." : "Refresh from URL"}
                  </button>
                )}
                {syncTargets.length > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={run(onSync)}
                    disabled={syncing}
                    className={menuItem}
                    title={`Sync to ${syncTargets.map((t) => t.name).join(", ")}`}
                  >
                    {syncing ? "Syncing..." : "Sync to targets"}
                  </button>
                )}
                <div className="border-t border-border my-1" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={run(onDownloadZip)}
                  className={menuItem}
                  title="SKILL.md + bundled files — uploadable to Claude, ChatGPT, Codex"
                >
                  Download .zip (Agent Skill)
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={run(onDownloadRelay)}
                  className={menuItem}
                  title="Tiny native skill that loads this one from Doggybrain — install once in claude.ai / ChatGPT, never re-upload"
                >
                  Download relay .zip
                </button>
                <button type="button" role="menuitem" onClick={run(onExport)} className={menuItem}>
                  Export as Markdown
                </button>
                <div className="border-t border-border my-1" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={run(onDelete)}
                  className="w-full text-left text-sm px-3 py-2 text-red hover:bg-red-bg"
                >
                  Delete
                </button>
              </div>
            )}
          </div>
          <RowChevron
            open={historyOpen}
            onClick={onToggleHistory}
            label={skill.name}
            controls={detailsId}
          />
        </div>
      </div>
      {historyOpen && (
        <div id={detailsId} className="pl-1 sm:pl-11 pr-1 sm:pr-2 pb-6 space-y-4">
          <dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            <dt className="text-text-muted">Called as</dt>
            <dd>
              <code
                className="text-text"
                title={
                  skill.exposeAsTool !== false
                    ? "Loaded via skill_load and also exposed as a dedicated tool"
                    : "Loaded on demand via skill_load"
                }
              >
                {callName}
              </code>
            </dd>
            <dt className="text-text-muted">Source</dt>
            <dd className="text-text-dim break-all">
              {skill.source.type === "remote" ? skill.source.url : "Written here"}
              {remoteHasError && skill.source.type === "remote" && (
                <span className="block text-red">{skill.source.lastError}</span>
              )}
            </dd>
            {fileCount > 0 && (
              <>
                <dt className="text-text-muted">Files</dt>
                <dd className="text-text-dim">{skill.files!.map((f) => f.path).join(", ")}</dd>
              </>
            )}
            {toolCount > 0 && (
              <>
                <dt className="text-text-muted">Allowed tools</dt>
                <dd className="text-text-dim">{skill.toolsAllowed!.join(", ")}</dd>
              </>
            )}
            {(syncedTargets.length > 0 || drift.stale) && (
              <>
                <dt className="text-text-muted">Synced to</dt>
                <dd className="text-text-dim">
                  {syncedTargets.join(", ") || "—"}
                  {drift.stale && (
                    <span className="block text-orange">
                      Edited after the last sync to: {drift.targets.join(", ")}
                    </span>
                  )}
                </dd>
              </>
            )}
          </dl>
          <div>
            <h4 className="text-xs font-semibold text-text-muted mb-2">Version history</h4>
            {historyLoading ? (
              <p className="text-xs text-text-muted">Loading...</p>
            ) : historyData.length === 0 ? (
              <p className="text-xs text-text-muted">No version history available.</p>
            ) : (
              <ul className="border-t border-border">
                {[...historyData].reverse().map((v) => (
                  <li
                    key={v.version}
                    className="flex items-center gap-3 text-xs border-b border-border py-2"
                  >
                    <span className="font-mono font-medium text-accent-ink shrink-0">
                      v{v.version}
                    </span>
                    <span className="text-text-muted shrink-0">
                      {new Date(v.savedAt).toLocaleString()}
                    </span>
                    <span className="text-text-dim flex-1 truncate">
                      {v.contentPreview || "(empty)"}
                    </span>
                    {v.version !== version && (
                      <button
                        onClick={() => onRollback(v.version)}
                        disabled={rollingBack}
                        className="text-xs text-orange hover:underline shrink-0 disabled:opacity-50"
                      >
                        Rollback
                      </button>
                    )}
                    {v.version === version && (
                      <span className="text-[10px] font-medium text-green bg-green-bg px-1.5 py-0.5 rounded shrink-0">
                        current
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
