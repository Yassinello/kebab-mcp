"use client";

/**
 * COS-01 — "Chief of staff", the bot path of Connect a client: a bot or a
 * scheduled agent gets its own key and a profile in Asks first (profiles
 * v3, docs/specs/profiles-cdc.md §6.2).
 *
 * A three-step flow.
 *   1. Name and profile: the bot's name (default "Captain") and its profile.
 *      An existing Asks first profile is preselected; else (or on request)
 *      a new Asks first profile named after the bot, with its work folder:
 *      prefilled with the preset's zone Agents/<name>/, or with a top-level
 *      vault folder already named like the bot (`existingFolder` of POST
 *      action "preset-settings"). The folder is checked by the server
 *      (preset-settings with `workFolder`) before anything is created, then
 *      set on the PROFILE (PATCH `vaultWrite`). No tool list and no level to
 *      choose here: they are the profile's.
 *   2. Its token, shown once, with a copy button: action "create-preset" (a
 *      managed `assist` device) bound to the profile — at creation when the
 *      server takes `profileId`, else with `set-profile-id` right after (the
 *      key is revoked if that fails; see createBoundKey).
 *   3. Hand it over: where the key goes — the variable KEBAB_TOKEN of the
 *      bot's host (Railway: project → Variables), then a redeploy — the MCP
 *      URL, the kit recipe (docs/CHIEF-OF-STAFF.md) and its CLAUDE.md
 *      projection. When the main key already shows a bot-looking client
 *      (`replaceClient`), a note says to replace the key it uses today.
 * The new key lives in KV only and never opens the dashboard, so AGT-05
 * (no admin key on an Asks first profile) does not refuse it; any refusal
 * of the server is shown as is. A button that cannot be used says why next
 * to it.
 */
import { useEffect, useId, useState } from "react";
import { CopyButton } from "./device-copy";
import { toMsg } from "@/core/error-utils";
import { isAgentsPath } from "@/core/vault-zones";
import { ACCESS_LEVEL_LABELS, ACCESS_LEVEL_SUBTITLES } from "@/core/access-levels";
import { BUTTON } from "../../components/buttons";
import { LINKS } from "./overview/hub-state";
import { WORK_FOLDER_GLOSSARY } from "../../components/glossary";
import { useProfiles } from "./device-profile";
import { createBoundKey } from "./device-connect-chooser";
import { api, modeSummary, profileUrl, type BrainProfile } from "./profile-editor/api";

interface PresetSettings {
  vaultWrite: string[];
}

const STEPS = ["Name and profile", "Its key", "Hand it over"] as const;
const NEW = "__new__";

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch("/api/admin/devices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.message ?? data.error ?? `HTTP ${res.status}`), {
      cause: data.error,
    });
  }
  return data;
}

/** Server refusals that are about the work folder: shown under its field. */
const FOLDER_ERRORS = ["reserved_vault_zone", "invalid_work_folder"];

class FolderError extends Error {}

/** The hand-off sentence, the same on steps 2 and 3. */
function HandOff() {
  return (
    <>
      Paste this key in the variable <code className="font-mono">KEBAB_TOKEN</code> of your
      assistant&apos;s host (Railway: project → Variables), then redeploy.
    </>
  );
}

export function DevicePresetModal({
  baseUrl,
  onClose,
  replaceClient = null,
}: {
  baseUrl: string;
  onClose: () => void;
  /** A client on the main key that looks like a bot: it should move to this key. */
  replaceClient?: string | null | undefined;
}) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [name, setName] = useState("Captain");
  const { profiles } = useProfiles();
  const assistProfiles = (profiles ?? []).filter((p) => p.mode === "assist");
  /** The chosen profile id, or NEW; "" until the profiles are in. */
  const [choice, setChoice] = useState("");
  const [settings, setSettings] = useState<PresetSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  /** The owner's own work folder; null = follow what the server suggests. */
  const [folder, setFolder] = useState<string | null>(null);
  /** A top-level vault folder already named like the bot. */
  const [found, setFound] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  /** A profile created by an earlier try that failed later: reused. */
  const [created, setCreated] = useState<BrainProfile | null>(null);
  const [usedProfile, setUsedProfile] = useState<string | null>(null);
  const radioName = useId();

  // Preselect an existing Asks first profile, else a new one.
  useEffect(() => {
    if (choice || profiles === null) return;
    setChoice(assistProfiles[0]?.id ?? NEW);
  }, [profiles, choice, assistProfiles]);

  const isNew = choice === NEW;

  // The preset's zone and an existing folder for this name (debounced while typing).
  useEffect(() => {
    const label = name.trim();
    if (!label || !isNew) return undefined;
    let cancelled = false;
    const t = setTimeout(
      () => {
        setLoading(true);
        post({ action: "preset-settings", label })
          .then((data) => {
            if (cancelled) return;
            const st = data.settings as PresetSettings;
            setSettings({ vaultWrite: Array.isArray(st?.vaultWrite) ? st.vaultWrite : [] });
            setFound(typeof data.existingFolder === "string" ? data.existingFolder : null);
            setError(null);
          })
          .catch((err: unknown) => {
            if (!cancelled) setError(toMsg(err));
          })
          .finally(() => {
            if (!cancelled) setLoading(false);
          });
      },
      settings ? 400 : 0
    );
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // `settings` only picks the debounce delay.
  }, [name, isNew]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  // What the field shows: the owner's edit, else the detected folder, else the preset's zone.
  const workFolder = folder ?? found ?? settings?.vaultWrite[0] ?? "";

  /** The new Asks first profile with its work folder (checked first, then set on it). */
  const newProfile = async (): Promise<string> => {
    const label = name.trim();
    try {
      await post({ action: "preset-settings", label, workFolder: workFolder.trim() });
    } catch (err) {
      if (err instanceof Error && FOLDER_ERRORS.includes(String(err.cause))) {
        throw new FolderError(err.message);
      }
      throw err;
    }
    let p = created;
    if (!p) {
      p = (
        await api<{ profile: BrainProfile }>("/api/admin/profiles", {
          method: "POST",
          body: { name: label, mode: "assist" },
        })
      ).profile;
      setCreated(p);
    }
    try {
      await api(profileUrl(p.id), { method: "PATCH", body: { vaultWrite: [workFolder.trim()] } });
    } catch (err) {
      throw new FolderError(toMsg(err));
    }
    setUsedProfile(p.name);
    return p.id;
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    setFolderError(null);
    try {
      let profileId: string;
      if (isNew) profileId = await newProfile();
      else {
        profileId = choice;
        setUsedProfile(assistProfiles.find((p) => p.id === choice)?.name ?? choice);
      }
      const key = await createBoundKey({ action: "create-preset", label: name.trim() }, profileId);
      setToken(key.token);
      setStep(1);
    } catch (err) {
      if (err instanceof FolderError) setFolderError(err.message);
      else setError(toMsg(err));
    } finally {
      setBusy(false);
    }
  };

  // Why "Create" cannot be used right now — always said next to it.
  const blocker = !name.trim()
    ? "Give it a name first."
    : profiles === null || !choice
      ? "Loading your profiles…"
      : isNew && (loading || !settings)
        ? "Preparing its work folder…"
        : isNew && !workFolder.trim()
          ? "Choose a work folder."
          : null;

  const mcpUrl = `${baseUrl}/api/mcp`;
  const projectionUrl = `${baseUrl}/api/projections/claude-md`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="preset-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-2xl max-h-[90dvh] overflow-auto rounded-xl border border-border bg-bg p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="preset-title" className="text-lg font-semibold text-text">
              New chief of staff
            </h2>
            <p className="text-xs text-text-muted mt-0.5" aria-live="polite">
              Step {step + 1} of 3 · {STEPS[step]}
            </p>
          </div>
          {step !== 1 && (
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              aria-label="Close"
              className="rounded-md px-2 text-xl leading-none text-text-muted hover:text-text focus-visible:outline-3 focus-visible:outline-accent"
            >
              ×
            </button>
          )}
        </div>

        <ol className="mt-3 flex gap-2" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li
              key={s}
              aria-current={i === step ? "step" : undefined}
              className={`h-1 flex-1 rounded-full ${i <= step ? "bg-accent" : "bg-bg-soft"}`}
            >
              <span className="sr-only">{s}</span>
            </li>
          ))}
        </ol>

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-lg border border-red/20 bg-red-bg text-red px-3 py-2 text-sm"
          >
            {error}
          </p>
        )}

        {step === 0 && (
          <div className="mt-4 space-y-4" data-testid="preset-step-1">
            <p className="text-sm text-text-dim">
              A bot or a scheduled agent that runs without you: Claude Code on a small server, a
              Telegram bot. It gets its own key and a profile that asks you first.
            </p>
            <div>
              <label className="block text-sm font-medium text-text" htmlFor="preset-name">
                Name
              </label>
              <input
                id="preset-name"
                value={name}
                maxLength={40}
                autoFocus
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus-visible:outline-3 focus-visible:outline-accent"
              />
            </div>

            {profiles === null && <p className="text-sm text-text-muted">Loading…</p>}
            {profiles !== null && assistProfiles.length > 0 && (
              <fieldset className="min-w-0" data-testid="preset-profile">
                <legend className="text-sm font-medium text-text mb-2">Which profile</legend>
                <div className="space-y-1.5">
                  {[
                    ...assistProfiles.map((p) => ({
                      id: p.id,
                      title: p.name,
                      hint: modeSummary(p.mode, p.custom),
                    })),
                    {
                      id: NEW,
                      title: `New profile “${name.trim() || "Captain"}”`,
                      hint: ACCESS_LEVEL_LABELS.assist,
                    },
                  ].map((o) => (
                    <label
                      key={o.id}
                      className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-2 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-accent ${
                        choice === o.id
                          ? "border-accent bg-accent/5"
                          : "border-border bg-bg hover:bg-bg-muted"
                      }`}
                    >
                      <input
                        type="radio"
                        name={radioName}
                        value={o.id}
                        checked={choice === o.id}
                        onChange={() => setChoice(o.id)}
                        className="mt-1 accent-[var(--color-accent)]"
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-text break-words">
                          {o.title}
                        </span>
                        <span className="block text-xs text-text-dim">{o.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {isNew && (
              <p className="text-sm text-text-dim" data-testid="preset-new-profile">
                It gets a new profile,{" "}
                <strong className="font-medium text-text">{name.trim() || "…"}</strong>, in{" "}
                <strong className="font-medium text-text">{ACCESS_LEVEL_LABELS.assist}</strong>:{" "}
                {ACCESS_LEVEL_SUBTITLES.assist}
              </p>
            )}

            {isNew && settings && (
              <div>
                <label className="block text-sm font-medium text-text" htmlFor="preset-folder">
                  {WORK_FOLDER_GLOSSARY.label}
                </label>
                <input
                  id="preset-folder"
                  value={workFolder}
                  maxLength={300}
                  spellCheck={false}
                  aria-invalid={folderError ? true : undefined}
                  aria-describedby="preset-folder-help"
                  onChange={(e) => {
                    setFolder(e.target.value);
                    setFolderError(null);
                  }}
                  className="mt-1 w-full px-3 py-2 bg-bg border border-border rounded-md font-mono text-sm text-text focus-visible:outline-3 focus-visible:outline-accent"
                />
                <div id="preset-folder-help" className="mt-1 space-y-1 text-xs text-text-muted">
                  <p>
                    {found !== null && workFolder === found
                      ? `Found an existing folder ${found} — it will keep writing there.`
                      : WORK_FOLDER_GLOSSARY.description}
                  </p>
                  {!folderError && workFolder.trim() && !isAgentsPath(workFolder.trim()) && (
                    <p data-testid="folder-visible-hint">{WORK_FOLDER_GLOSSARY.outsideAgents}</p>
                  )}
                  {folderError && (
                    <p role="alert" className="text-red">
                      {folderError}
                    </p>
                  )}
                </div>
              </div>
            )}
            {!isNew && choice && (
              <p className="text-sm text-text-dim">
                It writes in that profile&apos;s work folder and follows its permissions. You can
                change them on the profile&apos;s page.
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
              {blocker && (
                <p className="mr-auto text-xs text-text-muted" id="preset-blocker">
                  {blocker}
                </p>
              )}
              <button type="button" className={BUTTON.secondary} onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className={BUTTON.primary}
                disabled={busy || blocker !== null}
                aria-describedby={blocker ? "preset-blocker" : undefined}
                onClick={() => void create()}
              >
                {busy ? "Creating…" : "Create"}
              </button>
            </div>
          </div>
        )}

        {step === 1 && token && (
          <div className="mt-4 space-y-4" data-testid="preset-step-2">
            <p className="text-sm text-text">
              <strong>{name.trim()}</strong> is created
              {usedProfile ? (
                <>
                  , with the profile <strong>{usedProfile}</strong>
                </>
              ) : null}
              . This is its key: it uses it to reach your Doggybrain.
            </p>
            <div>
              <label className="block text-sm font-medium text-text" htmlFor="preset-token">
                Token
              </label>
              <div className="mt-1 flex flex-wrap gap-2">
                <input
                  id="preset-token"
                  readOnly
                  value={token}
                  onFocus={(e) => e.currentTarget.select()}
                  className="min-w-0 flex-1 rounded-md border border-border bg-bg-muted px-3 py-2 font-mono text-xs text-text"
                />
                <CopyButton value={token} label="Copy token" />
              </div>
            </div>
            <p
              role="note"
              className="rounded-lg border border-orange/30 bg-orange-bg px-3 py-2 text-sm text-orange-dark"
            >
              You won&apos;t see it again. <HandOff /> Lost it? Rotate the key in AI clients.
            </p>
            <div className="flex justify-end">
              <button type="button" className={BUTTON.primary} onClick={() => setStep(2)}>
                I saved it — next
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="mt-4 space-y-4" data-testid="preset-step-3">
            <h3 className="text-sm font-semibold text-text">Hand it to your assistant</h3>
            <ol className="list-decimal space-y-2 pl-5 text-sm text-text" data-testid="handoff">
              <li>
                <HandOff />
              </li>
              <li>
                Set <code className="font-mono">KEBAB_MCP_URL</code> to your MCP endpoint:
                <span className="mt-1 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 break-all rounded bg-bg-muted px-2 py-1 font-mono text-xs text-text">
                    {mcpUrl}
                  </code>
                  <CopyButton value={mcpUrl} label="Copy" />
                </span>
              </li>
              <li>
                Send it a message once it is back: its first call shows up in Activity, and here
                under its name.
              </li>
            </ol>
            {replaceClient && (
              <p
                role="note"
                data-testid="replace-note"
                className="rounded-lg border border-orange/30 bg-orange-bg px-3 py-2 text-sm text-orange-dark"
              >
                <strong className="font-medium">Replace the key it uses today.</strong> Your main
                key is used by {replaceClient}, which looks like this assistant. Put the new key in
                its place; once it works, rotate the main key in AI clients so the assistant no
                longer has full access.
              </p>
            )}
            <div className="space-y-2 border-t border-border pt-3 text-sm">
              <p className="text-text-dim">First time? The recipe walks you through the host.</p>
              <div className="space-y-3">
                <a
                  href={LINKS.chiefOfStaffKit}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={BUTTON.link}
                >
                  Open the kit recipe (docs/CHIEF-OF-STAFF.md) ↗
                </a>
                <p className="text-text-muted">
                  Its <code className="font-mono">CLAUDE.md</code>, rebuilt at every start
                </p>
                <code className="block break-all rounded bg-bg-muted px-2 py-1 font-mono text-xs text-text">
                  curl -fsS -H &quot;Authorization: Bearer $KEBAB_TOKEN&quot; {projectionUrl} -o
                  CLAUDE.md
                </code>
              </div>
            </div>
            <p className="text-sm text-text-dim">
              What it sends waits for your approval; what it proposes waits in the Inbox.
            </p>
            <div className="flex justify-end">
              <button type="button" className={BUTTON.primary} onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
