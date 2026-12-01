"use client";

/**
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2 "Après la mise à jour",
 * PRF-13) — the one card the Overview shows after the update: "Your AI
 * clients now use profiles. Name your main profile." (name + role, PATCH of
 * `default`), and, when a bot seems to use the main key, "Your bot shares
 * your main key. Give it its own profile and key." with the bot flow.
 * Shown once: dismissed (or saved) is remembered like the other Overview
 * dismissals (localStorage). The naming part is also gone once the main
 * profile has a name of its own (not its built-in one) or a role, however it got
 * it; the bot line then stays alone, while the server reports one.
 *
 * The bot line follows the server's main-key signal only (`main.unattended`
 * of /api/admin/devices: a client on the main key that declared itself
 * headless, a script's User-Agent, or calls at fixed times) — never a
 * client's name.
 *
 * Also applies the name and role typed in the setup wizard ("Name your
 * assistant", app/welcome/steps/test.tsx): the wizard has no dashboard
 * session yet, so it leaves them in localStorage and the first Overview
 * saves them on `default`.
 */
import { useEffect, useId, useState } from "react";
import { BUTTON } from "../../../components/buttons";
import { api, profileUrl, type ProfilesList } from "../profile-editor/api";
import { PENDING_ASSISTANT_KEY } from "../../../components/pending-assistant";
import { DEFAULT_PROFILE_NAME, LEGACY_DEFAULT_PROFILE_NAME } from "@/core/default-profile-name";

export const UPGRADE_DISMISS_KEY = "kebab.overview.profilesUpgradeDismissed";

/** The names the main profile has before the owner names it (today's, and the one before v0.1.36). */
const UNNAMED_DEFAULTS = new Set([DEFAULT_PROFILE_NAME, LEGACY_DEFAULT_PROFILE_NAME]);

const FIELD =
  "mt-1 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-text focus-visible:outline-3 focus-visible:outline-accent";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // localStorage unavailable — remembered for this visit only
  }
}

/** Saves the wizard's name and role on `default`, once. True when it did. */
async function applyPendingName(): Promise<boolean> {
  const raw = read(PENDING_ASSISTANT_KEY);
  if (!raw) return false;
  let v: { name?: unknown; role?: unknown };
  try {
    v = JSON.parse(raw) as { name?: unknown; role?: unknown };
  } catch {
    write(PENDING_ASSISTANT_KEY, null);
    return false;
  }
  const name = typeof v.name === "string" ? v.name.trim() : "";
  const role = typeof v.role === "string" ? v.role.trim() : "";
  if (!name) {
    write(PENDING_ASSISTANT_KEY, null);
    return false;
  }
  try {
    await api(profileUrl("default"), { method: "PATCH", body: { name, role } });
    write(PENDING_ASSISTANT_KEY, null);
    return true;
  } catch {
    // Kept for the next visit (the server may not have profiles yet).
    return false;
  }
}

export function ProfilesUpgradeCard({
  botOnMainKey,
  onBot,
}: {
  /** The client on the main key that looks like a bot, if any. */
  botOnMainKey: string | null;
  onBot: () => void;
}) {
  const [shown, setShown] = useState(false);
  /** The main profile already has its own name or a role: nothing to ask. */
  const [named, setNamed] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const roleId = useId();
  const titleId = useId();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (await applyPendingName()) write(UPGRADE_DISMISS_KEY, "1");
      if (read(UPGRADE_DISMISS_KEY) === "1") return;
      try {
        const data = await api<ProfilesList>("/api/admin/profiles");
        const def = data.profiles.find((p) => p.id === (data.defaultProfileId || "default"));
        if (cancelled || !def) return;
        setName(def.name);
        setRole(def.role ?? "");
        setNamed(!UNNAMED_DEFAULTS.has(def.name.trim()) || Boolean(def.role?.trim()));
        setShown(true);
      } catch {
        // No profiles on this server yet: nothing to announce.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!shown || (named && !botOnMainKey)) return null;

  const dismiss = () => {
    write(UPGRADE_DISMISS_KEY, "1");
    setShown(false);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(profileUrl("default"), {
        method: "PATCH",
        body: { name: name.trim(), role: role.trim() },
      });
      dismiss();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the profile.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby={titleId}
      data-testid="profiles-upgrade"
      className="rounded-lg border border-accent/40 bg-accent/5 p-4 space-y-3"
    >
      {named ? (
        <h2 id={titleId} className="sr-only">
          Your bot shares your main key
        </h2>
      ) : (
        <>
          <div>
            <h2 id={titleId} className="text-[19px] font-bold tracking-[-0.02em] text-text">
              Your AI clients now use profiles. Name your main profile.
            </h2>
            <p className="mt-0.5 text-sm text-text-dim">
              A profile is the brief an AI gets from your brain. Your clients start on the main one;
              its name and role are what they call it.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={nameId} className="block text-sm font-medium text-text">
                Name
              </label>
              <input
                id={nameId}
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                className={FIELD}
              />
            </div>
            <div>
              <label htmlFor={roleId} className="block text-sm font-medium text-text">
                Role <span className="font-normal text-text-muted">(optional)</span>
              </label>
              <input
                id={roleId}
                value={role}
                maxLength={80}
                placeholder="For example: runs my week"
                onChange={(e) => setRole(e.target.value)}
                className={FIELD}
              />
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-red">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={BUTTON.secondary} onClick={dismiss} disabled={busy}>
              Not now
            </button>
            <button
              type="button"
              className={BUTTON.primary}
              onClick={() => void save()}
              disabled={busy || !name.trim()}
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </>
      )}
      {botOnMainKey && (
        <div
          role="note"
          data-testid="profiles-upgrade-bot"
          className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${
            named ? "" : "border-t border-border pt-3"
          }`}
        >
          <p className="min-w-0 flex-1 basis-56 text-sm text-text">
            <strong className="font-medium">
              Your bot shares your main key. Give it its own profile and key.
            </strong>{" "}
            <span className="text-text-dim">{botOnMainKey} looks like one.</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {named && (
              <button type="button" className={BUTTON.secondary} onClick={dismiss}>
                Not now
              </button>
            )}
            <button type="button" className={BUTTON.secondary} onClick={onBot}>
              Give it its own key
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
