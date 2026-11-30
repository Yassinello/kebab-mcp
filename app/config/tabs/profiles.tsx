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
import { LeashIcon, LEASH_NAMES } from "../../components/leash-icon";
import {
  api,
  clientDisplayName,
  MODES,
  modeLabel,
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
    <div>
      {/* The page subtitle explains what a profile is: no second paragraph here. */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {data ? <LeashLegend /> : <span />}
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
        <>
          <ul
            className="overflow-hidden rounded-lg border border-border bg-bg-card"
            aria-label="Profiles"
          >
            {data.profiles.map((p) => (
              <ProfileCard key={p.id} profile={p} isDefault={p.id === data.defaultProfileId} />
            ))}
          </ul>
        </>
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
  const n = clients.length;
  return (
    <li className="relative grid grid-cols-[52px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-1 border-t border-border px-[18px] py-3.5 first:border-t-0 hover:bg-bg-soft focus-within:bg-bg-soft sm:grid-cols-[56px_minmax(0,1fr)_auto]">
      <LeashIcon mode={p.mode} className="self-start mt-1" />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="font-display text-base font-bold tracking-[-0.01em] text-text break-words min-w-0">
            {/* The whole row is the link (stretched ::after). */}
            <Link
              href={profileHref(p.id)}
              className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-3 focus-visible:after:-outline-offset-3 focus-visible:after:outline-accent"
            >
              {p.name}
            </Link>
          </h2>
          {isDefault && (
            <span className="rounded-full bg-bg-soft px-2 py-px text-xs font-semibold text-text">
              Default
            </span>
          )}
        </div>
        {p.role && <p className="mt-0.5 text-[15px] text-text-muted break-words">{p.role}</p>}
        <p className="mt-0.5 text-xs text-text-muted break-words" data-testid="profile-summary">
          {profileSummaryLine(p)}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px]">
          {n === 0 ? (
            <span className="text-text-muted">No client uses it yet</span>
          ) : (
            <>
              <span className="sr-only">Used by:</span>
              {clients.map((c) => (
                <span
                  key={c.id}
                  className={`inline-flex max-w-full items-center gap-1 truncate rounded-full border border-border bg-bg px-2 py-px text-text ${c.suspended ? "opacity-70" : ""}`}
                >
                  <OutlineIcon name="devices" size={12} />
                  <span className="truncate">{clientDisplayName(c)}</span>
                  {c.suspended && <span className="text-text-muted">(paused)</span>}
                </span>
              ))}
            </>
          )}
        </div>
      </div>
      <div className="col-start-2 text-[13px] sm:col-start-auto sm:text-right">
        {/* A profile named like its mode shows the mode once (its name). */}
        {modeTag && (
          <b className="block font-semibold text-text" data-testid="profile-mode">
            {modeLabel(p.mode)}
          </b>
        )}
        <span className="text-text-muted" data-testid="profile-clients">
          {[p.custom ? "Custom" : null, n === 1 ? "1 client" : `${n} clients`]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
    </li>
  );
}

/** The four leashes, longest first (the mode names next to them). */
function LeashLegend() {
  return (
    <ul
      aria-label="Modes"
      className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12.5px] text-text-muted"
    >
      {MODES.map((m) => (
        <li key={m.id} className="inline-flex items-center gap-1.5">
          <LeashIcon mode={m.id} size={34} />
          {LEASH_NAMES[m.id]} · {m.label}
        </li>
      ))}
    </ul>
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
          className="mt-1 w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus-visible:outline-3 focus-visible:outline-accent"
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
