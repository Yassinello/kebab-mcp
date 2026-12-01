"use client";

/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2, PRF-10) — one profile.
 *
 * Header (name, role, mode, clients, Delete), then four views: Instructions,
 * Permissions, Accounts & data (Accounts, Notes, Skills, Limits), Clients.
 *
 * Every change is staged here and saved with one sticky "Save changes"
 * bar: the draft goes to POST /diff first, and when it changes what a
 * client can do, the owner sees the list (both directions) before the
 * PATCH. Choosing a mode is the exception: it resets the permissions, so it
 * asks first and is saved at once.
 */
import { LeashIcon } from "../../../components/leash-icon";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BUTTON } from "../../../components/buttons";
import { OutlineIcon } from "../../../components/outline-icon";
import { TabPanel, UnderlineTabs, useSubTab } from "../../../components/page-tabs";
import {
  ApiError,
  api,
  clientDisplayName,
  customChangeCount,
  modeLabel,
  modeSummary,
  profileUrl,
  toolDisplayTitle,
  type BrainProfile,
  type ClientRef,
  type DiffResult,
  type PermissionConnector,
  type PermissionsGrid,
  type ProfileDetail,
  type ProfileMode,
  type ProfilePatch,
  type ProfilesList,
  type ToolRule,
} from "./api";
import { DANGER, Dialog, DiffSummary } from "./dialog";
import { ConfirmModeBanner, ModeCards } from "./modes";
import { PermissionGrid } from "./permissions";
import { AboutYouLine, InstructionsBlock } from "./instructions";
import { AccountsBlock, LimitsBlock, NotesBlock, SkillsBlock } from "./scope";
import { ClientsBlock } from "./clients";
import { ProfileApprovalChannel } from "../profile-approval-channel";

const VIEWS = ["instructions", "permissions", "data", "clients"] as const;
type DraftKey = keyof ProfilePatch;

/** Saved and staged values compare equal ("" and a missing role included). */
const norm = (v: unknown): string => JSON.stringify(v === "" || v === undefined ? null : v);
const same = (a: unknown, b: unknown): boolean => norm(a) === norm(b);

function hasChanges(diff: DiffResult): boolean {
  return diff.clients.some((c) => c.changes.length > 0);
}

export function ProfileEditor({ id }: { id: string }) {
  const router = useRouter();
  const [detail, setDetail] = useState<ProfileDetail | null>(null);
  const [grid, setGrid] = useState<PermissionsGrid | null>(null);
  const [list, setList] = useState<ProfilesList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [draft, setDraft] = useState<ProfilePatch>({});
  const [edits, setEdits] = useState<Record<string, ToolRule>>({});
  const [groupEdits, setGroupEdits] = useState<Record<string, ToolRule>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  /** The draft waiting for the owner's OK, with what it changes. */
  const [pending, setPending] = useState<{ patch: ProfilePatch; diff: DiffResult | null } | null>(
    null
  );
  const [modeChange, setModeChange] = useState<{
    mode: ProfileMode;
    diff: DiffResult | null;
    /** Back to the profile's own mode (a Custom profile's "Reset"). */
    reset?: boolean;
  } | null>(null);
  const [view, setView] = useSubTab(VIEWS, "instructions");

  const load = useCallback(async () => {
    try {
      const [d, g, l] = await Promise.all([
        api<ProfileDetail>(profileUrl(id)),
        api<PermissionsGrid>(profileUrl(id, "/permissions")),
        api<ProfilesList>("/api/admin/profiles").catch(() => null),
      ]);
      setDetail(d);
      setGrid(g);
      setList(l);
      setLoadError(null);
    } catch (err) {
      setLoadError(
        err instanceof ApiError && err.status === 404
          ? "This profile does not exist any more."
          : err instanceof Error
            ? err.message
            : "Could not load this profile."
      );
    }
  }, [id]);

  useEffect(() => {
    // fire-and-forget OK: load() reports its own errors
    void load();
  }, [load]);

  const saved = detail?.profile ?? null;
  const profile: BrainProfile | null = useMemo(
    () => (saved ? ({ ...saved, ...draft } as BrainProfile) : null),
    [saved, draft]
  );

  /** Stage fields; a field set back to its saved value leaves the draft. */
  const patch = useCallback(
    (p: ProfilePatch) => {
      if (!saved) return;
      setDraft((d) => {
        const next: ProfilePatch = { ...d, ...p };
        for (const k of Object.keys(p) as DraftKey[]) {
          if (same(next[k], saved[k as keyof BrainProfile])) delete next[k];
        }
        return next;
      });
      setFlash(null);
    },
    [saved]
  );

  const groups = useMemo(() => grid?.groups ?? [], [grid]);
  const connectorIds = useMemo(
    () => groups.filter((g) => g.id !== "brain" && !g.alwaysOn && g.configured).map((g) => g.id),
    [groups]
  );

  const isEnabled = useCallback(
    (g: PermissionConnector): boolean => {
      if (g.id === "brain" || g.alwaysOn) return true;
      if (draft.connectors === undefined) return g.enabled;
      return draft.connectors === null || draft.connectors.includes(g.id);
    },
    [draft.connectors]
  );

  const toggleConnector = (g: PermissionConnector, on: boolean) => {
    if (!saved) return;
    // Always-on connectors (every client reaches them) never enter the list.
    const always = new Set(groups.filter((x) => x.alwaysOn).map((x) => x.id));
    const current = groups
      .filter((x) => x.id !== "brain" && !x.alwaysOn && x.configured && isEnabled(x))
      .map((x) => x.id);
    const next = on ? [...new Set([...current, g.id])] : current.filter((x) => x !== g.id);
    const all = connectorIds.every((x) => next.includes(x));
    const savedOwn = saved.connectors?.filter((x) => !always.has(x)) ?? null;
    if (saved.connectors === null && all) patch({ connectors: null });
    else if (savedOwn !== null && same([...next].sort(), [...savedOwn].sort())) {
      patch({ connectors: saved.connectors });
    } else patch({ connectors: next });
  };

  const rows = useMemo(() => {
    const m = new Map<string, { state: ToolRule }>();
    for (const g of groups) for (const r of [...g.read, ...g.write]) m.set(r.name, r);
    return m;
  }, [groups]);
  const titles = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of groups)
      for (const r of [...g.read, ...g.write]) m.set(r.name, toolDisplayTitle(r));
    return m;
  }, [groups]);

  const setRules = (tools: string[], state: ToolRule) => {
    setEdits((e) => {
      const next = { ...e };
      for (const t of tools) {
        if (rows.get(t)?.state === state) delete next[t];
        else next[t] = state;
      }
      return next;
    });
    setFlash(null);
  };

  /** A group selector also sets the group's rule, for tools the app adds later. */
  const setGroupRule = (key: string, state: ToolRule) => {
    setGroupEdits((e) => ({ ...e, [key]: state }));
  };

  const dirty =
    Object.keys(draft).length > 0 ||
    Object.keys(edits).length > 0 ||
    Object.keys(groupEdits).length > 0;

  const buildPatch = (): ProfilePatch => ({
    ...draft,
    ...(Object.keys(edits).length > 0 && saved ? { rules: { ...saved.rules, ...edits } } : {}),
    ...(Object.keys(groupEdits).length > 0 && saved
      ? { groupRules: { ...(saved.groupRules ?? {}), ...groupEdits } }
      : {}),
  });

  const discard = () => {
    setDraft({});
    setEdits({});
    setGroupEdits({});
    setSaveError(null);
  };

  const commit = async (p: ProfilePatch) => {
    setSaving(true);
    setSaveError(null);
    try {
      await api<{ profile: BrainProfile }>(profileUrl(id), { method: "PATCH", body: p });
      setDraft({});
      setEdits({});
      setGroupEdits({});
      setPending(null);
      setModeChange(null);
      await load();
      setFlash("Changes saved");
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not save.");
      setPending(null);
      setModeChange(null);
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    const p = buildPatch();
    if (p.name !== undefined && !p.name.trim()) {
      setSaveError("Give the profile a name.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    let diff: DiffResult | null;
    try {
      diff = await api<DiffResult>(profileUrl(id, "/diff"), { method: "POST", body: { patch: p } });
    } catch {
      diff = null;
    }
    setSaving(false);
    if (diff && !hasChanges(diff)) {
      await commit(p);
      return;
    }
    setPending({ patch: p, diff });
  };

  /** Choosing a mode — or, with `reset`, the same mode again — resets the grid after a confirmation. */
  const askMode = (mode: ProfileMode, reset = false) => {
    if (!saved || (mode === saved.mode && !reset)) return;
    setModeChange({ mode, diff: null, reset });
    api<DiffResult>(profileUrl(id, "/diff"), { method: "POST", body: { patch: { mode } } })
      .then((diff) => setModeChange((m) => (m && m.mode === mode ? { ...m, diff } : m)))
      .catch(() =>
        setModeChange((m) => (m && m.mode === mode ? { ...m, diff: { clients: [] } } : m))
      );
  };

  if (loadError) {
    return (
      <div className="max-w-3xl space-y-3">
        <BackLink />
        <p
          role="alert"
          className="rounded-lg border border-red/20 bg-red-bg text-red px-3 py-2 text-sm"
        >
          {loadError}
        </p>
      </div>
    );
  }
  if (!detail || !grid || !profile || !saved) {
    return <p className="text-sm text-text-muted">Loading the profile…</p>;
  }

  const defaultId = list?.defaultProfileId ?? "default";
  const isDefault = saved.id === defaultId;
  const noApproval = grid.approvalMode === "confirm";
  const clients = detail.clients;
  const missingDocs = detail.contextDocs.filter((d) => !d.exists).map((d) => d.name);
  const changedCount = customChangeCount(saved);
  const custom =
    changedCount > 0 || (list?.profiles.find((p) => p.id === saved.id)?.custom ?? false);

  return (
    <div className={`max-w-3xl ${dirty ? "pb-24" : ""}`}>
      <ProfileHeader
        saved={saved}
        profile={profile}
        custom={custom}
        isDefault={isDefault}
        clients={clients}
        onPatch={patch}
        onDeleted={() => router.push("/config?tab=profiles")}
        onShowClients={() => setView("clients")}
        onShowInstructions={() => setView("instructions")}
      />

      {noApproval && <ConfirmModeBanner />}

      <UnderlineTabs
        label="Profile sections"
        idBase="prf"
        value={view}
        onChange={setView}
        tabs={[
          { id: "instructions", label: "Instructions" },
          { id: "permissions", label: "Permissions" },
          { id: "data", label: "Accounts & data" },
          { id: "clients", label: "Clients", count: clients.length },
        ]}
      />
      <TabPanel idBase="prf" value={view}>
        {view === "instructions" && (
          <InstructionsBlock
            profileId={saved.id}
            docs={profile.contextDocs}
            missing={missingDocs}
            onChange={(contextDocs) => patch({ contextDocs })}
          />
        )}

        {view === "permissions" && (
          <div className="space-y-6">
            <section aria-labelledby="prf-mode-title">
              <h2
                id="prf-mode-title"
                className="text-[19px] font-bold tracking-[-0.02em] text-text"
              >
                Mode
              </h2>
              <p className="text-sm text-text-dim mt-1 mb-3">
                The starting point for every tool below. Choosing another mode resets them.
              </p>
              {changedCount > 0 && (
                <div
                  className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-bg-muted px-3 py-2"
                  data-testid="custom-note"
                >
                  <p className="min-w-0 flex-1 basis-48 text-sm text-text">
                    Custom: {changedCount} tool{changedCount === 1 ? "" : "s"} changed from{" "}
                    {modeLabel(saved.mode)}.
                  </p>
                  <button
                    type="button"
                    className={BUTTON.secondary}
                    onClick={() => askMode(saved.mode, true)}
                  >
                    Reset to {modeLabel(saved.mode)}
                  </button>
                </div>
              )}
              <ModeCards
                value={saved.mode}
                onChange={askMode}
                legend="Mode of this profile"
                legendHidden
              />
            </section>
            <ProfileApprovalChannel profileId={saved.id} mode={saved.mode} />
            <section aria-labelledby="prf-tools-title">
              <h2
                id="prf-tools-title"
                className="text-[19px] font-bold tracking-[-0.02em] text-text"
              >
                Tools
              </h2>
              <p className="text-sm text-text-dim mt-1 mb-3">
                What each tool may do for this profile. Turn an app off to hide all its tools.
              </p>
              <PermissionGrid
                groups={groups}
                edits={edits}
                isEnabled={isEnabled}
                onRule={setRules}
                onGroupRule={setGroupRule}
                onToggle={toggleConnector}
                noApproval={noApproval}
              />
            </section>
          </div>
        )}

        {view === "data" && (
          <div className="space-y-6">
            <AccountsBlock
              groups={groups}
              accounts={profile.accounts}
              isEnabled={isEnabled}
              onPatch={patch}
            />
            <NotesBlock
              mode={saved.mode}
              vaultRead={profile.vaultRead}
              vaultWrite={profile.vaultWrite}
              onPatch={patch}
            />
            <SkillsBlock skillTags={profile.skillTags} onPatch={patch} />
            {saved.mode === "assist" && (
              <LimitsBlock
                budgets={profile.budgets}
                approvalTtlSeconds={profile.approvalTtlSeconds}
                onPatch={patch}
              />
            )}
          </div>
        )}

        {view === "clients" && (
          <ClientsBlock
            profileId={saved.id}
            clients={clients}
            profiles={list?.profiles ?? []}
            grid={groups}
            onMoved={() => void load()}
          />
        )}
      </TabPanel>

      {flash && !dirty && (
        <p role="status" className="mt-6 text-sm text-green">
          {flash}
        </p>
      )}
      {saveError && !dirty && (
        <p role="alert" className="mt-6 text-sm text-red">
          {saveError}
        </p>
      )}

      {dirty && (
        <div
          className="sig-card sticky bottom-3 z-20 mt-8 mr-[5px] py-2.5 pl-[18px] pr-3"
          data-testid="save-bar"
        >
          <div className="flex flex-wrap items-center gap-3">
            <p className="mr-auto text-sm font-semibold text-text">
              You have unsaved changes.
              {saveError && (
                <span role="alert" className="block text-xs text-red">
                  {saveError}
                </span>
              )}
            </p>
            <button type="button" className={BUTTON.secondary} onClick={discard} disabled={saving}>
              Discard
            </button>
            <button
              type="button"
              className={BUTTON.primary}
              onClick={() => void save()}
              disabled={saving}
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </div>
      )}

      {pending && (
        <Dialog
          title="Save these changes?"
          confirmLabel="Save changes"
          onConfirm={() => void commit(pending.patch)}
          onCancel={() => setPending(null)}
          busy={saving}
          wide
        >
          {pending.diff ? (
            <>
              <p>These clients will be able to do more, or less, from their next call:</p>
              <DiffSummary diff={pending.diff} titles={titles} />
            </>
          ) : (
            <p>Could not check which clients are affected. Their permissions may change.</p>
          )}
        </Dialog>
      )}

      {modeChange && (
        <Dialog
          title={`${modeChange.reset ? "Reset" : "Switch"} to ${modeLabel(modeChange.mode)}?`}
          confirmLabel={`${modeChange.reset ? "Reset" : "Switch"} to ${modeLabel(modeChange.mode)}`}
          onConfirm={() => void commit({ mode: modeChange.mode })}
          onCancel={() => setModeChange(null)}
          busy={saving}
          confirmDisabled={modeChange.diff === null}
          wide
        >
          <p className="font-medium text-text">This resets the permissions below.</p>
          <p>Every tool goes back to what {modeLabel(modeChange.mode)} allows.</p>
          {dirty && <p>Your unsaved changes are discarded too.</p>}
          {modeChange.diff === null ? (
            <p>Checking your clients…</p>
          ) : (
            hasChanges(modeChange.diff) && <DiffSummary diff={modeChange.diff} titles={titles} />
          )}
        </Dialog>
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link
      href="/config?tab=profiles"
      className="inline-flex items-center gap-1 rounded text-sm text-text-dim hover:text-text focus-visible:outline-3 focus-visible:outline-accent"
    >
      <span aria-hidden="true" className="rotate-180">
        <OutlineIcon name="chevron" size={14} />
      </span>
      All profiles
    </Link>
  );
}

const INPUT =
  "mt-1 w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus-visible:outline-3 focus-visible:outline-accent";

function ProfileHeader({
  saved,
  profile,
  custom,
  isDefault,
  clients,
  onPatch,
  onDeleted,
  onShowClients,
  onShowInstructions,
}: {
  saved: BrainProfile;
  profile: BrainProfile;
  custom: boolean;
  isDefault: boolean;
  clients: ClientRef[];
  onPatch: (p: ProfilePatch) => void;
  onDeleted: () => void;
  onShowClients: () => void;
  onShowInstructions: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState<
    | null
    | { step: "confirm" }
    | { step: "in-use"; clients: ClientRef[] }
    | { step: "error"; message: string }
  >(null);
  const [busy, setBusy] = useState(false);
  const nameId = useId();
  const roleId = useId();

  const remove = async () => {
    setBusy(true);
    try {
      await api(profileUrl(saved.id), { method: "DELETE" });
      setDeleting(null);
      onDeleted();
    } catch (err) {
      if (err instanceof ApiError && err.code === "profile_in_use") {
        const list = Array.isArray(err.body.clients) ? (err.body.clients as ClientRef[]) : clients;
        setDeleting({ step: "in-use", clients: list });
      } else if (err instanceof ApiError && err.code === "default_profile") {
        setDeleting({ step: "error", message: "The default profile cannot be deleted." });
      } else {
        setDeleting({
          step: "error",
          message: err instanceof Error ? err.message : "Could not delete.",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const n = clients.length;
  return (
    <header className="mb-6">
      <BackLink />
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[26px] font-extrabold leading-tight tracking-[-0.03em] text-text break-words min-w-0">
              {profile.name || saved.name}
            </h2>
            {isDefault && (
              <span className="rounded-full bg-bg-soft px-2 py-px text-[11px] font-medium text-text-dim">
                Default
              </span>
            )}
          </div>
          {profile.role && (
            <p className="mt-0.5 text-sm text-text-dim break-words">{profile.role}</p>
          )}
          <p
            className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-text-muted"
            data-testid="profile-meta"
          >
            <LeashIcon mode={saved.mode} size={28} />
            {modeSummary(saved.mode, custom)} ·{" "}
            {n === 0 ? "no client" : n === 1 ? "1 client" : `${n} clients`}
          </p>
          <AboutYouLine docs={profile.contextDocs} onShowInstructions={onShowInstructions} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={BUTTON.secondary}
            aria-expanded={editing}
            onClick={() => setEditing((e) => !e)}
          >
            {editing ? "Done" : "Edit name and role"}
          </button>
          {!isDefault && (
            <button
              type="button"
              className={DANGER}
              onClick={() => setDeleting({ step: "confirm" })}
            >
              Delete
            </button>
          )}
        </div>
      </div>

      {editing && (
        <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-border bg-bg-card p-4 sm:grid-cols-2">
          <div>
            <label htmlFor={nameId} className="block text-sm font-medium text-text">
              Name
            </label>
            <input
              id={nameId}
              type="text"
              maxLength={60}
              value={profile.name}
              onChange={(e) => onPatch({ name: e.target.value })}
              className={INPUT}
            />
          </div>
          <div>
            <label htmlFor={roleId} className="block text-sm font-medium text-text">
              Role <span className="font-normal text-text-muted">(optional)</span>
            </label>
            <input
              id={roleId}
              type="text"
              maxLength={200}
              value={profile.role ?? ""}
              placeholder="For example: runs my week"
              onChange={(e) => onPatch({ role: e.target.value })}
              className={INPUT}
            />
          </div>
          <p className="text-xs text-text-muted sm:col-span-2">
            The AI reads its name and role first. Save with the bar at the bottom.
          </p>
        </div>
      )}

      {deleting?.step === "confirm" && (
        <Dialog
          title={`Delete ${saved.name}?`}
          confirmLabel="Delete the profile"
          danger
          busy={busy}
          onConfirm={() => void remove()}
          onCancel={() => setDeleting(null)}
        >
          <p>Its settings are removed. Its instruction documents are kept.</p>
        </Dialog>
      )}
      {deleting?.step === "in-use" && (
        <Dialog
          title={`${saved.name} is still in use`}
          confirmLabel="Show its clients"
          onConfirm={() => {
            setDeleting(null);
            onShowClients();
          }}
          onCancel={() => setDeleting(null)}
        >
          <p>Move these clients to another profile first, then delete it:</p>
          <ul className="list-disc pl-5" data-testid="in-use-clients">
            {deleting.clients.map((c) => (
              <li key={c.id} className="break-words">
                {clientDisplayName(c)}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
      {deleting?.step === "error" && (
        <Dialog title="Could not delete" onCancel={() => setDeleting(null)}>
          <p>{deleting.message}</p>
        </Dialog>
      )}
    </header>
  );
}
