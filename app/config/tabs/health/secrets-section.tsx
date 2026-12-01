"use client";

/**
 * S1 — Settings → Health → "Protect your secrets".
 *
 * Without DOGGYBRAIN_MASTER_KEY the saved connector secrets sit in clear in
 * the instance's storage: this block says so and walks a non-technical owner
 * through adding the key (generated here, in the browser, shown once).
 * Once the key is set, it shows the progress of the encryption; when the key
 * is missing or changed, how to recover.
 */
import { useCallback, useEffect, useState } from "react";
import { BADGE_TONES } from "../../../components/list-rows";

interface SecretsStatus {
  ok: boolean;
  state: "off" | "on" | "missing-key" | "wrong-key" | "bad-key";
  plaintext: number;
  sealed: number;
  unreadable: string[];
  message?: string;
  host: {
    platform: "vercel" | "self-hosted";
    envVar: string;
    vercelEnvSettingsUrl: string | null;
    vercelProject: string | null;
    canInstallOnVercel: boolean;
  };
}

/** 32 random bytes, base64 — generated in the browser, never sent anywhere. */
function newMasterKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function Badge({ tone, children }: { tone: keyof typeof BADGE_TONES; children: React.ReactNode }) {
  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 font-mono text-xs ${BADGE_TONES[tone]}`}
    >
      {children}
    </span>
  );
}

function KeyBox({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="break-all rounded border border-border bg-bg-muted px-2 py-1 font-mono text-[13px]">
        {value}
      </code>
      <button
        type="button"
        className="text-xs font-medium px-3 py-1 rounded-md border border-border bg-bg-muted hover:bg-border-light"
        onClick={() => {
          // fire-and-forget OK: a failed copy just leaves the button as "Copy"
          void navigator.clipboard?.writeText(value).then(() => setCopied(true));
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Steps({ status, keyValue }: { status: SecretsStatus; keyValue: string }) {
  const { host } = status;
  if (host.platform === "vercel") {
    return (
      <ol className="list-decimal space-y-1 pl-5 text-sm text-text-dim">
        <li>
          Save this key in your password manager first. If it is lost, your connectors will need to
          be reconnected.
        </li>
        <li>
          Open your project&apos;s{" "}
          <a
            className="underline"
            href={host.vercelEnvSettingsUrl ?? "https://vercel.com/dashboard"}
            target="_blank"
            rel="noreferrer"
          >
            Environment Variables on Vercel
          </a>
          {host.vercelProject ? (
            <>
              {" "}
              (project <code className="font-mono">{host.vercelProject}</code>)
            </>
          ) : null}
          .
        </li>
        <li>
          Add a variable named <code className="font-mono">{host.envVar}</code> with the key above
          as its value, for all environments, and save.
        </li>
        <li>
          Go to <b>Deployments</b>, open the menu (⋯) of the latest one and choose <b>Redeploy</b>.
          When it is done, come back here: the badge turns to “encrypted”.
        </li>
      </ol>
    );
  }
  return (
    <ol className="list-decimal space-y-1 pl-5 text-sm text-text-dim">
      <li>
        Save this key in your password manager first. If it is lost, your connectors will need to be
        reconnected.
      </li>
      <li>
        Add this line to the <code className="font-mono">.env</code> file next to your{" "}
        <code className="font-mono">docker-compose.yml</code> (or to your host&apos;s environment):
        <pre className="mt-1 overflow-x-auto rounded border border-border bg-bg-muted px-2 py-1 font-mono text-[13px]">
          {`${host.envVar}=${keyValue}`}
        </pre>
      </li>
      <li>
        Restart with <code className="font-mono">docker compose up -d</code> (a plain{" "}
        <code className="font-mono">restart</code> does not reload <code>.env</code>), then come
        back here.
      </li>
    </ol>
  );
}

export function SecretsSection() {
  const [status, setStatus] = useState<SecretsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyValue, setKeyValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/secrets", { credentials: "include" });
      if (!res.ok) {
        setError(res.status === 401 ? "admin auth required" : `HTTP ${res.status}`);
        return;
      }
      setStatus((await res.json()) as SecretsStatus);
      setError(null);
    } catch {
      setError("network error");
    }
  }, []);

  useEffect(() => {
    // fire-and-forget OK: initial fetch; errors land in state via setError
    void load();
  }, [load]);

  const post = async (body: Record<string, string>) => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/secrets", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        key?: string;
      };
      if (!data.ok) setError(data.error ?? `HTTP ${res.status}`);
      else if (data.key) setKeyValue(data.key);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const tone =
    status?.state === "on" ? "ok" : status?.state === "off" ? "warn" : status ? "bad" : "muted";
  const label =
    status?.state === "on"
      ? "encrypted"
      : status?.state === "off"
        ? "not encrypted"
        : status
          ? "locked"
          : "loading…";

  return (
    <section
      aria-labelledby="secrets-title"
      className="rounded-lg border border-border bg-bg-card px-4 py-3 space-y-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="secrets-title" className="text-sm font-semibold text-text">
          Protect your secrets
        </h3>
        <Badge tone={tone}>{label}</Badge>
      </div>
      {error && <p className="text-sm text-red">{error}</p>}

      {status?.state === "off" && (
        <>
          <p className="text-sm text-text-dim">
            Your connector keys and tokens are saved <b>unencrypted</b> in this instance&apos;s
            storage. Anyone who gets a copy of it (a leaked backup, a database access) can read
            them. Add a master key, kept by your host outside the storage, and Doggybrain encrypts
            them all.
          </p>
          {keyValue ? (
            <div className="space-y-2">
              <p className="text-sm font-medium text-text">
                Your master key — shown once, it is not stored anywhere yet:
              </p>
              <KeyBox value={keyValue} />
              <Steps status={status} keyValue={keyValue} />
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="text-sm font-medium px-4 py-1.5 rounded-md bg-accent text-white disabled:opacity-60"
                onClick={() => setKeyValue(newMasterKey())}
              >
                Generate a master key
              </button>
              {status.host.canInstallOnVercel && (
                <button
                  type="button"
                  disabled={busy}
                  className="text-sm font-medium px-4 py-1.5 rounded-md border border-border bg-bg-muted hover:bg-border-light disabled:opacity-60"
                  onClick={() => void post({ action: "install-vercel" })}
                >
                  {busy ? "Setting it up…" : "Set it up on Vercel for me"}
                </button>
              )}
            </div>
          )}
        </>
      )}

      {status?.state === "on" && (
        <div className="space-y-2 text-sm text-text-dim">
          <p>
            Saved secrets are encrypted ({status.sealed} encrypted
            {status.plaintext > 0 ? `, ${status.plaintext} still to encrypt` : ""}). They can no
            longer be displayed: the dashboard only shows whether each connector is connected.
          </p>
          <p>
            Keep a copy of <code className="font-mono">{status.host.envVar}</code> in your password
            manager: if it is lost, your connectors will need to be reconnected.
          </p>
          {status.plaintext > 0 && (
            <button
              type="button"
              disabled={busy}
              className="text-sm font-medium px-4 py-1.5 rounded-md border border-border bg-bg-muted hover:bg-border-light disabled:opacity-60"
              onClick={() => void post({ action: "migrate" })}
            >
              Encrypt now
            </button>
          )}
          {status.unreadable.length > 0 && (
            <p className="text-red">
              Reconnect needed: {status.unreadable.join(", ")} cannot be decrypted.
            </p>
          )}
        </div>
      )}

      {status && status.state !== "on" && status.state !== "off" && (
        <div className="space-y-2 text-sm text-text-dim">
          <p className="text-red">{status.message}</p>
          <p>
            Nothing was deleted: {status.unreadable.length} saved secret
            {status.unreadable.length === 1 ? "" : "s"} wait for the right key. The connectors that
            need them say “reconnect needed”, and saving new secrets is blocked until this is fixed.
          </p>
          {status.state === "wrong-key" && (
            <div className="space-y-2">
              <p>
                Lost the original key for good? Start over with the key set now: the secrets that
                cannot be decrypted are removed and you reconnect those connectors.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label='Type "start over" to confirm'
                  placeholder='type "start over"'
                  value={confirmReset}
                  onChange={(e) => setConfirmReset(e.target.value)}
                  className="rounded-md border border-border bg-bg px-2 py-1 text-sm"
                />
                <button
                  type="button"
                  disabled={busy || confirmReset !== "start over"}
                  className="text-sm font-medium px-4 py-1.5 rounded-md border border-border bg-bg-muted hover:bg-border-light disabled:opacity-60"
                  onClick={() => void post({ action: "reset", confirm: confirmReset })}
                >
                  Start over
                </button>
              </div>
            </div>
          )}
          {status.state === "bad-key" && (
            <div className="space-y-2">
              <button
                type="button"
                className="text-sm font-medium px-4 py-1.5 rounded-md border border-border bg-bg-muted hover:bg-border-light"
                onClick={() => setKeyValue(newMasterKey())}
              >
                Generate a valid key
              </button>
              {keyValue && (
                <>
                  <KeyBox value={keyValue} />
                  <Steps status={status} keyValue={keyValue} />
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
