"use client";

/**
 * AI clients page — "Connect a client": one button, three plain choices,
 * then (profiles v3, spec §6.2) "Which profile".
 *
 *   (a) Claude or ChatGPT — they sign in with the Doggybrain URL (OAuth): pick
 *       the profile here, then the URL to copy and the few steps in each
 *       app; the consent page asks for the same profile. No key is created.
 *   (b) A tool that needs a key (Claude Code, Cursor, scripts) — a managed
 *       key (POST action "create-key") bound to the chosen profile, named,
 *       shown once with how to paste it. When the server does not bind it at
 *       creation, the page binds it (`set-profile-id`) before showing it,
 *       and revokes it if that fails.
 *   (c) A bot or a scheduled agent — handed to the bot flow
 *       (device-preset-modal.tsx) by the page.
 */
import { useEffect, useState } from "react";
import { toMsg } from "@/core/error-utils";
import { PRODUCT } from "@/core/constants/brand";
import { BUTTON } from "../../components/buttons";
import { CopyButton, CopyField } from "./device-copy";
import { useProfiles, type ProfilesState } from "./device-profile";
import {
  ProfileChoice,
  choiceReady,
  resolveProfileChoice,
  type ChosenProfile,
  type NewProfileDraft,
} from "./device-profile-choice";
import { modeLabel } from "./profile-editor/api";

export type ConnectPath = "signin" | "key" | "assistant";

const CHOICES: { path: ConnectPath; title: string; text: string }[] = [
  {
    path: "signin",
    title: "Claude or ChatGPT (signs in with your Doggybrain URL)",
    text: "Paste one address in the app and sign in. No key to copy.",
  },
  {
    path: "key",
    title: "A tool that needs a key (Claude Code, Cursor, scripts)",
    text: "Creates a key for that one tool, with the profile you choose. You copy it once.",
  },
  {
    path: "assistant",
    title: "An assistant that works without you (chief of staff)",
    text: "Its own key and a profile that asks you first before changing or sending anything.",
  },
];

function SignInSteps({ mcpUrl, profile }: { mcpUrl: string; profile: ChosenProfile }) {
  return (
    <div className="mt-4 space-y-4" data-testid="connect-signin">
      <p className="rounded-lg border border-border bg-bg-muted px-3 py-2 text-sm text-text">
        On the consent page, pick the profile{" "}
        <strong className="font-medium">{profile.name}</strong> ({modeLabel(profile.mode)}), then
        Allow.
      </p>
      <CopyField id="connect-url" label="Your Doggybrain URL" value={mcpUrl} copyLabel="Copy URL" />
      <div className="space-y-3 text-sm text-text">
        <div>
          <p className="font-medium">Claude (web, Desktop or mobile)</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-text-dim">
            <li>Settings → Connectors → Add custom connector.</li>
            <li>Paste the URL, then Connect.</li>
            <li>Sign in here and pick the profile.</li>
          </ol>
        </div>
        <div>
          <p className="font-medium">ChatGPT (web)</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-text-dim">
            <li>Settings → Apps &amp; Connectors → Advanced: turn on Developer mode.</li>
            <li>Create a connector with the URL.</li>
            <li>Sign in here and pick the profile.</li>
          </ol>
        </div>
      </div>
      <p className="text-sm text-text-dim">
        No key is created: it appears on this page under “Signed in” after its first sign-in.
      </p>
    </div>
  );
}

/** Removes a key the page could not bind to its profile (it must not stay unbound). */
async function revokeKey(tokenId: string): Promise<void> {
  await fetch(`/api/admin/devices?tokenId=${encodeURIComponent(tokenId)}`, {
    method: "DELETE",
  }).catch(() => undefined);
}

/**
 * The managed key of the key path, bound to `profileId`: sent at creation;
 * when the answer does not say it is bound, `set-profile-id` binds it (the
 * key is revoked and an error thrown if that fails).
 */
export async function createBoundKey(
  body: Record<string, unknown>,
  profileId: string
): Promise<{ token: string; tokenId: string }> {
  const res = await fetch("/api/admin/devices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, profileId }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.message ?? data.error ?? `HTTP ${res.status}`), {
      cause: data.error,
    });
  }
  if (typeof data.token !== "string" || typeof data.tokenId !== "string") {
    throw new Error("The server did not return a key.");
  }
  const created = { token: data.token, tokenId: data.tokenId };
  if (data.profileId === profileId) return created;
  const bind = await fetch("/api/admin/devices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "set-profile-id", id: created.tokenId, profileId }),
  }).catch(() => null);
  if (!bind?.ok) {
    const why = (await bind?.json().catch(() => ({}))) as Record<string, unknown> | undefined;
    await revokeKey(created.tokenId);
    throw new Error(
      `The key could not be given its profile, so it was removed${
        why?.message ? `: ${String(why.message)}` : "."
      } Try again.`
    );
  }
  return created;
}

const EMPTY_DRAFT: NewProfileDraft = { name: "", mode: "full" };

function useChoice(state: ProfilesState) {
  const [value, setValue] = useState("");
  const [draft, setDraft] = useState<NewProfileDraft>(EMPTY_DRAFT);
  // Preselect the default profile once the list is in.
  useEffect(() => {
    if (value || state.profiles === null) return;
    const def = state.profiles.find((p) => p.id === state.defaultProfileId) ?? state.profiles[0];
    if (def) setValue(def.id);
  }, [state.profiles, state.defaultProfileId, value]);
  return { value, setValue, draft, setDraft };
}

function SignInPath({ mcpUrl, state }: { mcpUrl: string; state: ProfilesState }) {
  const { value, setValue, draft, setDraft } = useChoice(state);
  const [chosen, setChosen] = useState<ChosenProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (chosen) return <SignInSteps mcpUrl={mcpUrl} profile={chosen} />;
  const next = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = await resolveProfileChoice(value, draft, state.profiles ?? []);
      if (p.id !== value) await state.reload();
      setChosen(p);
    } catch (err) {
      setError(toMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 space-y-3" data-testid="connect-signin-profile">
      <ProfileChoice
        profiles={state.profiles}
        defaultProfileId={state.defaultProfileId}
        value={value}
        onChange={setValue}
        draft={draft}
        onDraft={setDraft}
      />
      <p className="text-sm text-text-dim">
        Claude or ChatGPT asks you for it when it signs in. Nothing is created yet.
      </p>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red/20 bg-red-bg px-3 py-2 text-sm text-red"
        >
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <button
          type="button"
          className={BUTTON.primary}
          disabled={busy || !choiceReady(value, draft)}
          onClick={() => void next()}
        >
          {busy ? "Creating the profile…" : "Continue"}
        </button>
      </div>
    </div>
  );
}

/**
 * The key path. Its own footer: before the key exists, Back, Cancel and
 * "Create the key" (no "Done": nothing is done yet); once created, Done.
 */
function KeySteps({
  mcpUrl,
  state,
  onCreated,
  onBack,
  onClose,
}: {
  mcpUrl: string;
  state: ProfilesState;
  onCreated: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("Claude Code");
  const { value, setValue, draft, setDraft } = useChoice(state);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<ChosenProfile | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      // A profile created on an earlier failed try is reused.
      const p = profile ?? (await resolveProfileChoice(value, draft, state.profiles ?? []));
      setProfile(p);
      if (p.id !== value) {
        setValue(p.id);
        await state.reload();
      }
      const created = await createBoundKey({ action: "create-key", label: name.trim() }, p.id);
      setToken(created.token);
      onCreated();
    } catch (err) {
      setError(toMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (!token) {
    return (
      <div className="mt-4 space-y-3" data-testid="connect-key">
        <div>
          <label className="block text-sm font-medium text-text" htmlFor="key-name">
            Name it after the tool
          </label>
          <input
            id="key-name"
            value={name}
            maxLength={40}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-text focus-visible:outline-2 focus-visible:outline-accent"
          />
        </div>
        <ProfileChoice
          profiles={state.profiles}
          defaultProfileId={state.defaultProfileId}
          value={value}
          onChange={(v) => {
            setValue(v);
            setProfile(null);
          }}
          draft={draft}
          onDraft={setDraft}
        />
        <p className="text-sm text-text-dim">
          Only this tool holds the key: revoke it here and the others keep working.
        </p>
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-red/20 bg-red-bg px-3 py-2 text-sm text-red"
          >
            {error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap justify-between gap-2">
          <button type="button" className={BUTTON.secondary} onClick={onBack}>
            Back
          </button>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BUTTON.secondary} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className={BUTTON.primary}
              disabled={busy || !name.trim() || !choiceReady(value, draft)}
              onClick={() => void create()}
            >
              {busy ? "Creating…" : "Create the key"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const claudeCode = `claude mcp add --transport http ${PRODUCT.slug} ${mcpUrl} --header "Authorization: Bearer ${token}"`;
  const cursor = JSON.stringify(
    {
      mcpServers: {
        [PRODUCT.slug]: { url: mcpUrl, headers: { Authorization: `Bearer ${token}` } },
      },
    },
    null,
    2
  );
  return (
    <div className="mt-4 space-y-4" data-testid="connect-key-created">
      <CopyField id="new-key" label={`Key for ${name.trim()}`} value={token} copyLabel="Copy key" />
      {profile && (
        <p className="text-sm text-text-dim">
          It uses the profile <strong className="font-medium text-text">{profile.name}</strong> (
          {modeLabel(profile.mode)}).
        </p>
      )}
      <p
        role="note"
        className="rounded-lg border border-orange/30 bg-orange-bg px-3 py-2 text-sm text-orange-dark"
      >
        You won&apos;t see it again. Paste it in the tool now.
      </p>
      <div className="space-y-3 text-sm">
        <div>
          <p className="font-medium text-text">Claude Code</p>
          <div className="mt-1 flex flex-wrap items-start gap-2">
            <code className="min-w-0 flex-1 basis-56 break-all rounded bg-bg-muted px-2 py-1 font-mono text-xs text-text">
              {claudeCode}
            </code>
            <CopyButton value={claudeCode} label="Copy" />
          </div>
        </div>
        <div>
          <p className="font-medium text-text">Cursor (mcp.json) and other tools</p>
          <pre className="mt-1 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded bg-bg-muted px-2 py-1 font-mono text-xs text-text">
            {cursor}
          </pre>
          <p className="mt-1 text-text-dim">
            Scripts send it as <code className="font-mono">Authorization: Bearer &lt;key&gt;</code>.
          </p>
        </div>
      </div>
      <div className="mt-5 flex justify-end">
        <button type="button" className={BUTTON.primary} onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}

export function ConnectChooser({
  baseUrl,
  onClose,
  onAssistant,
  onCreated,
}: {
  baseUrl: string;
  onClose: () => void;
  /** Path (c): the page opens the bot flow. */
  onAssistant: () => void;
  /** A key was created (the list reloads). */
  onCreated: () => void;
}) {
  const [path, setPath] = useState<ConnectPath | null>(null);
  const profiles = useProfiles();
  const mcpUrl = `${baseUrl}/api/mcp`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const choice = CHOICES.find((c) => c.path === path);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-xl max-h-[90dvh] overflow-auto rounded-xl border border-border bg-bg p-5 sm:p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="connect-title" className="text-lg font-semibold text-text">
              Connect a client
            </h2>
            <p className="mt-0.5 text-sm text-text-dim">
              {choice ? choice.title : "What do you want to connect?"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md px-2 text-xl leading-none text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-accent"
          >
            ×
          </button>
        </div>

        {path === null && (
          <ul className="mt-4 space-y-2" data-testid="connect-choices">
            {CHOICES.map((c) => (
              <li key={c.path}>
                <button
                  type="button"
                  onClick={() => (c.path === "assistant" ? onAssistant() : setPath(c.path))}
                  className="w-full rounded-lg border border-border bg-bg px-4 py-3 text-left hover:bg-bg-muted focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="block text-sm font-medium text-text">{c.title}</span>
                  <span className="mt-0.5 block text-sm text-text-dim">{c.text}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {path === "signin" && <SignInPath mcpUrl={mcpUrl} state={profiles} />}
        {path === "key" && (
          <KeySteps
            mcpUrl={mcpUrl}
            state={profiles}
            onCreated={onCreated}
            onBack={() => setPath(null)}
            onClose={onClose}
          />
        )}
        {path === "signin" && (
          <div className="mt-5 flex flex-wrap justify-between gap-2">
            <button type="button" className={BUTTON.secondary} onClick={() => setPath(null)}>
              Back
            </button>
            <button type="button" className={BUTTON.secondary} onClick={onClose}>
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
