"use client";

/**
 * AI clients page — "Connect a client": one button, three plain choices.
 *
 *   (a) Claude or ChatGPT — they sign in with the Kebab URL (OAuth): the URL
 *       to copy and the few steps in each app. No key is created.
 *   (b) A tool that needs a key (Claude Code, Cursor, scripts) — a
 *       full-access device key (POST action "create-key"), named, shown
 *       once with how to paste it.
 *   (c) An assistant that works without you (chief of staff) — handed to
 *       the three-step preset flow (device-preset-modal.tsx) by the page.
 */
import { useEffect, useState } from "react";
import { toMsg } from "@/core/error-utils";
import { BUTTON } from "../../components/buttons";
import { CopyButton, CopyField } from "./device-copy";

export type ConnectPath = "signin" | "key" | "assistant";

const CHOICES: { path: ConnectPath; title: string; text: string }[] = [
  {
    path: "signin",
    title: "Claude or ChatGPT (signs in with your Kebab URL)",
    text: "Paste one address in the app and sign in. No key to copy.",
  },
  {
    path: "key",
    title: "A tool that needs a key (Claude Code, Cursor, scripts)",
    text: "Creates a key with full access for that one tool. You copy it once.",
  },
  {
    path: "assistant",
    title: "An assistant that works without you (chief of staff)",
    text: "Its own key, a short list of tools, and what it sends waits for your approval.",
  },
];

function SignInSteps({ mcpUrl }: { mcpUrl: string }) {
  return (
    <div className="mt-4 space-y-4" data-testid="connect-signin">
      <CopyField id="connect-url" label="Your Kebab URL" value={mcpUrl} copyLabel="Copy URL" />
      <div className="space-y-3 text-sm text-text">
        <div>
          <p className="font-medium">Claude (web, Desktop or mobile)</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-text-dim">
            <li>Settings → Connectors → Add custom connector.</li>
            <li>Paste the URL, then Connect.</li>
            <li>Sign in here and choose what it may do.</li>
          </ol>
        </div>
        <div>
          <p className="font-medium">ChatGPT (web)</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-text-dim">
            <li>Settings → Apps &amp; Connectors → Advanced: turn on Developer mode.</li>
            <li>Create a connector with the URL.</li>
            <li>Sign in here and choose what it may do.</li>
          </ol>
        </div>
      </div>
      <p className="text-sm text-text-dim">
        No key is created: it appears on this page under “Signed in” after its first sign-in.
      </p>
    </div>
  );
}

function KeySteps({ mcpUrl, onCreated }: { mcpUrl: string; onCreated: () => void }) {
  const [name, setName] = useState("Claude Code");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "create-key", label: name.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(data.message ?? data.error ?? `HTTP ${res.status}`));
      if (typeof data.token !== "string") throw new Error("The server did not return a key.");
      setToken(data.token);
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
        <label className="block text-sm font-medium text-text" htmlFor="key-name">
          Name it after the tool
        </label>
        <input
          id="key-name"
          value={name}
          maxLength={40}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-text focus-visible:outline-2 focus-visible:outline-accent"
        />
        <p className="text-sm text-text-dim">
          The key has full access, like your main key, but only this tool holds it: revoke it here
          and the others keep working.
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
            disabled={busy || !name.trim()}
            onClick={() => void create()}
          >
            {busy ? "Creating…" : "Create the key"}
          </button>
        </div>
      </div>
    );
  }

  const claudeCode = `claude mcp add --transport http kebab ${mcpUrl} --header "Authorization: Bearer ${token}"`;
  const cursor = JSON.stringify(
    { mcpServers: { kebab: { url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } },
    null,
    2
  );
  return (
    <div className="mt-4 space-y-4" data-testid="connect-key-created">
      <CopyField id="new-key" label={`Key for ${name.trim()}`} value={token} copyLabel="Copy key" />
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
  /** Path (c): the page opens the chief-of-staff flow. */
  onAssistant: () => void;
  /** A key was created (the list reloads). */
  onCreated: () => void;
}) {
  const [path, setPath] = useState<ConnectPath | null>(null);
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
        {path === "signin" && <SignInSteps mcpUrl={mcpUrl} />}
        {path === "key" && <KeySteps mcpUrl={mcpUrl} onCreated={onCreated} />}
        {path !== null && (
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
