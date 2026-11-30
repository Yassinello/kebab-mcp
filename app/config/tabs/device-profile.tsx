"use client";

/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2 "AI clients", PRF-11) — what
 * the AI clients page shows of a client's profile:
 *
 *   - `ProfileLine`: the profile (a link to its page) and its mode, or
 *     "Custom settings" for a client not on a profile yet;
 *   - `ChangeProfile`: one "Change profile…" action; its dialog holds the
 *     profile select, then a confirmation that names
 *     the old and the new profile with their modes (and, when both grids
 *     load, what the client gains and loses), then `set-profile-id`;
 *   - `SharedKeyNote`: the main key (it also opens the dashboard, §4.4) and
 *     a key several detected clients share;
 *   - `useProfiles`: GET /api/admin/profiles, `null` while loading and
 *     `[]` when the server has no profiles yet.
 */
import { LeashIcon } from "../../components/leash-icon";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { BUTTON } from "../../components/buttons";
import {
  api,
  modeLabel,
  modeSummary,
  profileHref,
  profileUrl,
  type ClientChange,
  type PermissionsGrid,
  type ProfileMode,
  type ProfileSummary,
  type ProfilesList,
} from "./profile-editor/api";
import { ChangeList, RANK, moveChanges } from "./profile-editor/clients";
import { Dialog } from "./profile-editor/dialog";
import { ACCESS_LEVEL_SUBTITLES } from "@/core/access-levels";

export const MAIN_KEY_NOTE =
  "This is your main key: it also opens your dashboard, so it can undo its profile's limits. Give this client its own connection to make them stick.";

export const SHARED_KEY_NOTE =
  "Several clients share this key, so they all use the same profile. Give each client its own connection to give it its own profile.";

export interface ProfilesState {
  profiles: ProfileSummary[] | null;
  defaultProfileId: string;
  reload: () => Promise<void>;
}

/** The profiles, for the AI clients page and the Connect flows. */
export function useProfiles(): ProfilesState {
  const [profiles, setProfiles] = useState<ProfileSummary[] | null>(null);
  const [defaultProfileId, setDefault] = useState("default");
  const reload = useCallback(async () => {
    try {
      const data = await api<ProfilesList>("/api/admin/profiles");
      setProfiles(Array.isArray(data.profiles) ? data.profiles : []);
      if (typeof data.defaultProfileId === "string") setDefault(data.defaultProfileId);
    } catch {
      // An older server without profiles: the page keeps its other parts.
      setProfiles([]);
    }
  }, []);
  useEffect(() => {
    // fire-and-forget OK: reload() never throws
    void reload();
  }, [reload]);
  return { profiles, defaultProfileId, reload };
}

/** A client's profile as the page knows it (the row's name, else the list's). */
export interface CurrentProfile {
  id: string;
  name: string;
  mode: ProfileMode | null;
  custom: boolean;
}

export function currentProfile(
  row: { profileId?: string | null | undefined; profileName?: string | null | undefined },
  profiles: readonly ProfileSummary[] | null
): CurrentProfile | null {
  if (!row.profileId) return null;
  const p = profiles?.find((x) => x.id === row.profileId);
  return {
    id: row.profileId,
    name: p?.name ?? row.profileName ?? row.profileId,
    mode: p?.mode ?? null,
    custom: p?.custom ?? false,
  };
}

/** "Profile Captain · Asks first", or "Custom settings". */
export function ProfileLine({ current }: { current: CurrentProfile | null }) {
  if (!current) {
    return (
      <p className="text-[13px] text-text-dim" data-testid="device-profile">
        Custom settings
      </p>
    );
  }
  return (
    <p className="text-[13px] text-text-dim" data-testid="device-profile">
      Profile{" "}
      <Link
        href={profileHref(current.id)}
        onClick={(e) => e.stopPropagation()}
        className="font-medium text-accent-ink underline underline-offset-2 hover:no-underline"
      >
        {current.name}
      </Link>
      {current.mode && (
        <>
          {" · "}
          <LeashIcon mode={current.mode} size={22} className="mr-1 inline align-middle" />
          {modeSummary(current.mode, current.custom)}
        </>
      )}
    </p>
  );
}

function describe(p: { name: string; mode: ProfileMode | null; custom?: boolean }): string {
  return p.mode ? `${p.name} (${modeSummary(p.mode, p.custom ?? false)})` : p.name;
}

/**
 * One "Change profile…" action: a dialog with the profile select, then —
 * once a profile is chosen — what the client gains and loses, and
 * `set-profile-id` on "Change profile".
 */
export function ChangeProfile({
  clientId,
  clientName,
  current,
  profiles,
  onChanged,
  label,
}: {
  clientId: string;
  clientName: string;
  current: CurrentProfile | null;
  profiles: readonly ProfileSummary[];
  onChanged: () => void;
  /** "Change profile…" (default) or "Move to a profile…". */
  label?: string | undefined;
}) {
  const buttonLabel = label ?? "Change profile…";
  const targets = profiles.filter((p) => p.id !== current?.id);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  /** The comparison for `target` (null while it loads). */
  const [changes, setChanges] = useState<ClientChange[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectId = useId();
  const latest = useRef("");

  if (targets.length === 0) return null;
  const to = targets.find((p) => p.id === target) ?? null;

  const choose = async (id: string) => {
    setTarget(id);
    latest.current = id;
    setError(null);
    if (!id || !current) {
      // Custom settings: there is no profile grid to compare with.
      setChanges([]);
      return;
    }
    setChanges(null);
    let next: ClientChange[] = [];
    try {
      const [a, b] = await Promise.all([
        api<PermissionsGrid>(profileUrl(current.id, "/permissions")),
        api<PermissionsGrid>(profileUrl(id, "/permissions")),
      ]);
      next = moveChanges(a.groups, b.groups);
    } catch {
      // Without the grids, the change can still be confirmed on the modes.
    }
    if (latest.current === id) setChanges(next);
  };

  const close = () => {
    setOpen(false);
    setTarget("");
    latest.current = "";
    setChanges(null);
  };

  const save = async () => {
    if (!to) return;
    setBusy(true);
    try {
      await api("/api/admin/devices", {
        method: "POST",
        body: { action: "set-profile-id", id: clientId, profileId: to.id },
      });
      close();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change the profile.");
    } finally {
      setBusy(false);
    }
  };

  const gains = changes?.filter((ch) => RANK[ch.to] > RANK[ch.from]) ?? [];
  const loses = changes?.filter((ch) => RANK[ch.to] < RANK[ch.from]) ?? [];

  return (
    <div className="flex flex-col gap-2" data-testid="change-profile">
      <div>
        <button type="button" className={BUTTON.secondary} onClick={() => setOpen(true)}>
          {buttonLabel}
        </button>
      </div>
      {open && (
        <Dialog
          title={to ? `Move ${clientName} to ${to.name}?` : `Change the profile of ${clientName}`}
          confirmLabel="Change profile"
          onConfirm={() => void save()}
          onCancel={close}
          busy={busy}
          confirmDisabled={!to || changes === null}
          wide
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={selectId} className="text-sm font-medium text-text">
              New profile
            </label>
            <select
              id={selectId}
              value={target}
              onChange={(e) => void choose(e.target.value)}
              className="max-w-full rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-text"
            >
              <option value="">Choose a profile…</option>
              {targets.map((p) => (
                <option key={p.id} value={p.id}>
                  {describe(p)}
                </option>
              ))}
            </select>
          </div>
          {to && (
            <>
              <p data-testid="change-profile-summary">
                {current ? (
                  <>
                    From <strong className="font-medium text-text">{describe(current)}</strong> to{" "}
                    <strong className="font-medium text-text">{describe(to)}</strong>.
                  </>
                ) : (
                  <>
                    From its custom settings to{" "}
                    <strong className="font-medium text-text">{describe(to)}</strong>. Its own
                    settings stop applying.
                  </>
                )}{" "}
                It uses the new profile from its next call.
              </p>
              <p>
                {modeLabel(to.mode)}: {ACCESS_LEVEL_SUBTITLES[to.mode]}
              </p>
              {changes === null ? (
                <p>Comparing the two profiles…</p>
              ) : changes.length > 0 ? (
                <div data-testid="move-summary" className="space-y-2">
                  <ChangeList title="It gains" changes={gains} />
                  <ChangeList title="It loses" changes={loses} />
                </div>
              ) : current ? (
                <p>It keeps the same permissions.</p>
              ) : null}
            </>
          )}
          {error && (
            <p role="alert" className="text-xs text-red">
              {error}
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}

/** §4.4: the main key also opens the dashboard; a shared key gives one profile to all. */
export function SharedKeyNote({
  main,
  onOwnConnection,
}: {
  main: boolean;
  onOwnConnection: () => void;
}) {
  return (
    <div
      role="note"
      data-testid="shared-key-note"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-amber-primary/40 bg-amber-soft px-3 py-2"
    >
      <p className="min-w-0 flex-1 basis-56 text-xs text-text">
        {main ? MAIN_KEY_NOTE : SHARED_KEY_NOTE}
      </p>
      <button type="button" className={BUTTON.secondary} onClick={onOwnConnection}>
        Give it its own connection
      </button>
    </div>
  );
}
