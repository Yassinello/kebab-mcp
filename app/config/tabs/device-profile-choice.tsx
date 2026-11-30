"use client";

/**
 * Profiles v3 (spec §6.2 "Connect a client", step 2) — "Which profile": a
 * radio list of the profiles with their mode, the default preselected, and
 * "New profile" (name + mode) inline. The new profile is created only when
 * the flow goes on (`resolveProfileChoice`).
 */
import { useId } from "react";
import {
  api,
  profileModeTag,
  profileSummaryLine,
  MODES,
  type BrainProfile,
  type ProfileMode,
  type ProfileSummary,
} from "./profile-editor/api";

export const NEW_PROFILE = "__new__";

export interface NewProfileDraft {
  name: string;
  mode: ProfileMode;
}

export interface ChosenProfile {
  id: string;
  name: string;
  mode: ProfileMode;
}

const FIELD =
  "mt-1 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-text focus-visible:outline-2 focus-visible:outline-accent";

/** Whether the choice can be used as is (a new profile needs a name). */
export function choiceReady(value: string, draft: NewProfileDraft): boolean {
  return value === NEW_PROFILE ? draft.name.trim().length > 0 : value.length > 0;
}

/** The chosen profile; a new one is created first (POST /api/admin/profiles). */
export async function resolveProfileChoice(
  value: string,
  draft: NewProfileDraft,
  profiles: readonly ProfileSummary[]
): Promise<ChosenProfile> {
  if (value !== NEW_PROFILE) {
    const p = profiles.find((x) => x.id === value);
    return { id: value, name: p?.name ?? value, mode: p?.mode ?? "full" };
  }
  const res = await api<{ profile: BrainProfile }>("/api/admin/profiles", {
    method: "POST",
    body: { name: draft.name.trim(), mode: draft.mode },
  });
  return { id: res.profile.id, name: res.profile.name, mode: res.profile.mode };
}

export function ProfileChoice({
  profiles,
  defaultProfileId,
  value,
  onChange,
  draft,
  onDraft,
  legend = "Which profile",
}: {
  /** `null` while loading. */
  profiles: readonly ProfileSummary[] | null;
  defaultProfileId: string;
  value: string;
  onChange: (value: string) => void;
  draft: NewProfileDraft;
  onDraft: (draft: NewProfileDraft) => void;
  legend?: string;
}) {
  const name = useId();
  const nameId = useId();
  const modeId = useId();
  if (profiles === null) return <p className="text-sm text-text-muted">Loading your profiles…</p>;
  const options = [
    ...profiles.map((p) => ({
      id: p.id,
      title: p.name,
      hint: [
        // A profile named like its mode ("Read only") says what it does instead.
        profileModeTag(p) ?? profileSummaryLine(p),
        p.id === defaultProfileId ? "default" : "",
      ]
        .filter(Boolean)
        .join(" · "),
    })),
    { id: NEW_PROFILE, title: "New profile", hint: "Name it and choose how it works" },
  ];
  return (
    <fieldset className="min-w-0" data-testid="profile-choice">
      <legend className="text-sm font-medium text-text mb-2">{legend}</legend>
      <div className="space-y-1.5">
        {options.map((o) => {
          const checked = value === o.id;
          const hintId = `${name}-${o.id}-hint`;
          return (
            <label
              key={o.id}
              className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                checked ? "border-accent bg-accent/5" : "border-border bg-bg hover:bg-bg-muted"
              }`}
            >
              <input
                type="radio"
                name={name}
                value={o.id}
                checked={checked}
                onChange={() => onChange(o.id)}
                aria-describedby={hintId}
                className="mt-1 accent-[var(--color-accent)]"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-text break-words">{o.title}</span>
                <span id={hintId} className="block text-xs text-text-dim">
                  {o.hint}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {value === NEW_PROFILE && (
        <div
          className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2"
          data-testid="new-profile-fields"
        >
          <div>
            <label htmlFor={nameId} className="block text-sm font-medium text-text">
              Profile name
            </label>
            <input
              id={nameId}
              value={draft.name}
              maxLength={60}
              onChange={(e) => onDraft({ ...draft, name: e.target.value })}
              placeholder="For example Work, Research"
              className={FIELD}
            />
          </div>
          <div>
            <label htmlFor={modeId} className="block text-sm font-medium text-text">
              Mode
            </label>
            <select
              id={modeId}
              value={draft.mode}
              onChange={(e) => onDraft({ ...draft, mode: e.target.value as ProfileMode })}
              className={FIELD}
            >
              {MODES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          <p className="text-xs text-text-muted sm:col-span-2">
            {MODES.find((m) => m.id === draft.mode)?.subtitle} You can fine-tune each tool on its
            page later.
          </p>
        </div>
      )}
    </fieldset>
  );
}
