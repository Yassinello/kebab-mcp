"use client";

/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2, PRF-10) — the Profiles page.
 *
 * `?tab=profiles` lists the profiles; `?tab=profiles&id=<id>` opens one in
 * the editor (lazy-loaded: it is the heavy part).
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BUTTON } from "../../components/buttons";
import { OutlineIcon } from "../../components/outline-icon";
import {
  api,
  clientDisplayName,
  profileHref,
  profileModeTag,
  profileSummaryLine,
  type BrainProfile,
  type ProfileMode,
  type ProfileSummary,
  type ProfilesList,
} from "./profile-editor/api";
import { ConfirmModeBanner, ModeCards } from "./profile-editor/modes";
import { Dialog } from "./profile-editor/dialog";

const ProfileEditor = dynamic(
  () => import("./profile-editor/editor").then((m) => ({ default: m.ProfileEditor })),
  { ssr: false, loading: () => <p className="text-sm text-text-muted">Loading the profile…</p> }
);

export function ProfilesTab() {
  const params = useSearchParams();
  const id = params?.get("id") ?? null;
  if (id) return <ProfileEditor key={id} id={id} />;
  return <ProfilesListView />;
}

function ProfilesListView() {
  const router = useRouter();
  const [data, setData] = useState<ProfilesList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<ProfilesList>("/api/admin/profiles"));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your profiles.");
    }
  }, []);

  useEffect(() => {
    // fire-and-forget OK: load() reports its own errors
    void load();
  }, [load]);

  return (
    <div className="max-w-3xl">
      {/* The page subtitle explains what a profile is: no second paragraph here. */}
      <div className="flex flex-wrap items-start justify-end gap-3 mb-6">
        <button type="button" className={BUTTON.primary} onClick={() => setCreating(true)}>
          New profile
        </button>
      </div>

      {data?.approvalMode === "confirm" && <ConfirmModeBanner />}

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red/20 bg-red-bg text-red px-3 py-2 text-sm"
        >
          Could not load your profiles: {error}
        </p>
      )}
      {!data && !error && <p className="text-sm text-text-muted">Loading…</p>}

      {data && (
        <ul className="space-y-3" aria-label="Profiles">
          {data.profiles.map((p) => (
            <ProfileCard key={p.id} profile={p} isDefault={p.id === data.defaultProfileId} />
          ))}
        </ul>
      )}

      {creating && (
        <NewProfileModal
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false);
            router.push(profileHref(p.id));
          }}
        />
      )}
    </div>
  );
}

function ProfileCard({ profile: p, isDefault }: { profile: ProfileSummary; isDefault: boolean }) {
  const clients = p.clients;
  const modeTag = profileModeTag(p);
  return (
    <li className="relative rounded-lg border border-border bg-bg-card px-4 py-3 hover:border-accent/50 focus-within:border-accent/50">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-[15px] font-semibold text-text break-words min-w-0">
          {/* The whole card is the link (stretched ::after). */}
          <Link
            href={profileHref(p.id)}
            className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none"
          >
            {p.name}
          </Link>
        </h2>
        {isDefault && (
          <span className="rounded-full bg-bg-soft px-2 py-px text-[11px] font-medium text-text-dim">
            Default
          </span>
        )}
        {modeTag && (
          <span className="ml-auto text-xs text-text-muted" data-testid="profile-mode">
            {modeTag}
          </span>
        )}
      </div>
      {p.role && <p className="mt-1 text-sm text-text-dim break-words">{p.role}</p>}
      <p className="mt-1 text-xs text-text-muted break-words" data-testid="profile-summary">
        {profileSummaryLine(p)}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        {clients.length === 0 ? (
          <span className="text-text-muted">No client uses it yet</span>
        ) : (
          <>
            <span className="sr-only">Used by:</span>
            {clients.map((c) => (
              <span
                key={c.id}
                className={`inline-flex max-w-full items-center gap-1 truncate rounded-full border border-border px-2 py-px text-text-dim ${c.suspended ? "opacity-70" : ""}`}
              >
                <OutlineIcon name="devices" size={12} />
                <span className="truncate">{clientDisplayName(c)}</span>
                {c.suspended && <span className="text-text-muted">(paused)</span>}
              </span>
            ))}
          </>
        )}
      </div>
    </li>
  );
}

function NewProfileModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (p: BrainProfile) => void;
}) {
  const [name, setName] = useState("");
  const [mode, setMode] = useState<ProfileMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  // The dialog focuses Cancel; here the first thing to do is to type a name.
  useEffect(() => nameRef.current?.focus(), []);

  const create = async () => {
    if (!name.trim() || !mode) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ profile: BrainProfile }>("/api/admin/profiles", {
        method: "POST",
        body: { name: name.trim(), mode },
      });
      onCreated(res.profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the profile.");
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="New profile"
      wide
      confirmLabel="Create profile"
      onConfirm={() => void create()}
      onCancel={onClose}
      busy={busy}
      confirmDisabled={!name.trim() || !mode}
    >
      <div>
        <label htmlFor={nameId} className="block text-sm font-medium text-text">
          Name
        </label>
        <input
          ref={nameRef}
          id={nameId}
          type="text"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          placeholder="For example Captain, Work, Research"
          className="mt-1 w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus-visible:outline-2 focus-visible:outline-accent"
        />
      </div>
      <ModeCards value={mode} onChange={setMode} legend="Mode" />
      <p className="text-xs text-text-muted">You can fine-tune each tool after creating it.</p>
      {error && (
        <p role="alert" className="text-red">
          {error}
        </p>
      )}
    </Dialog>
  );
}
