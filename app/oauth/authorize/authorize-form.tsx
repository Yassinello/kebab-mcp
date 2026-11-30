"use client";

import { useId, useState } from "react";
import {
  ACCESS_LEVEL_LABELS,
  ACCESS_LEVEL_SUBTITLES,
  type AccessLevel,
} from "@/core/access-levels";

export interface ConsentProfileOption {
  id: string;
  name: string;
  mode: AccessLevel;
  /** A Custom profile: its grid differs from the mode's. */
  custom?: boolean;
  /** One line on what it may do (else the mode's subtitle). */
  summary?: string;
}

/**
 * Kebab House phase 1 (OAU-06, TRU-05) — consent form. The decision is
 * POSTed with fetch and the browser then navigates to the returned URL:
 * this keeps the CSP `form-action 'self'` intact (a form POST answered by
 * a cross-site 302 would be blocked).
 *
 * Profiles v3 (docs/specs/profiles-cdc.md §6.2): one choice, the profile —
 * "Claude will connect to your brain with the profile [Captain ▾] — Acts
 * directly". No name, tags or level here any more: the name is the one the
 * client gives, the rest is the profile's. The POST carries `profileId`.
 */
export function AuthorizeForm(props: {
  query: string;
  clientName: string;
  clientId: string;
  clientKind: string;
  /** Host for web callbacks; the whole URI for an app's own scheme. */
  redirectTarget: string;
  redirectIsApp: boolean;
  /** `default` first; never empty (the page falls back to `default`). */
  profiles: ConsentProfileOption[];
  /** This client's existing device (re-authorization), if any. */
  existing?: { label: string; profileId: string | null } | null;
}) {
  const existing = props.existing ?? null;
  const known = (id: string | null | undefined) =>
    id && props.profiles.some((p) => p.id === id) ? id : null;
  const [profileId, setProfileId] = useState(
    known(existing?.profileId) ?? known("default") ?? props.profiles[0]?.id ?? "default"
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectId = useId();
  const subtitleId = useId();
  const profile = props.profiles.find((p) => p.id === profileId) ?? null;

  const decide = async (decision: "approve" | "deny") => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/oauth/authorize", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: props.query, decision, profileId }),
      });
      const data = (await res.json().catch(() => ({}))) as { redirect?: string; message?: string };
      if (!res.ok || !data.redirect) {
        setError(data.message || "Something went wrong. Reload the page and try again.");
        setBusy(false);
        return;
      }
      window.location.assign(data.redirect);
    } catch {
      setError("Network error. Try again.");
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold tracking-[-0.03em]">Connect {props.clientName}?</h1>
        {props.redirectIsApp ? (
          <p className="text-sm text-text-dim mt-2">
            You will then be sent to this app on your computer:{" "}
            <span className="font-mono break-all">{props.redirectTarget}</span>. Only continue if
            you just started this connection from that app.
          </p>
        ) : (
          <p className="text-sm text-text-dim mt-2">
            You will then be sent back to <span className="font-mono">{props.redirectTarget}</span>.
          </p>
        )}
        {existing && (
          <p className="text-[11px] text-text-muted mt-1">
            This client is already in your AI clients as “{existing.label}”.
          </p>
        )}
        {props.clientKind === "cimd" && (
          <p className="text-[11px] text-text-muted mt-1 break-all">
            Client identity: <span className="font-mono">{props.clientId}</span>
          </p>
        )}
      </div>

      <div className="rounded-lg border border-border px-3 py-3" data-testid="consent-profile">
        <p className="text-sm text-text leading-relaxed">
          <strong className="font-semibold">{props.clientName}</strong> will connect to your brain
          with the profile{" "}
          <label htmlFor={selectId} className="sr-only">
            Profile
          </label>
          <select
            id={selectId}
            value={profileId}
            aria-describedby={subtitleId}
            onChange={(e) => setProfileId(e.target.value)}
            className="max-w-full bg-bg-muted border border-border rounded-md px-2 py-1 text-sm font-semibold"
          >
            {props.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {profile && (
            <>
              {" "}
              —{" "}
              <span data-testid="consent-mode">
                {profile.custom
                  ? `Custom · based on ${ACCESS_LEVEL_LABELS[profile.mode]}`
                  : ACCESS_LEVEL_LABELS[profile.mode]}
              </span>
            </>
          )}
        </p>
        <p id={subtitleId} className="mt-1 text-xs text-text-dim">
          {profile
            ? profile.custom
              ? profile.summary || "Some tools differ from the mode."
              : ACCESS_LEVEL_SUBTITLES[profile.mode]
            : ""}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red">
          {error}
        </p>
      )}

      <div className="flex gap-2 pt-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide("approve")}
          className="sig-button flex-1 bg-accent text-on-accent font-display text-sm font-bold px-4 py-2 rounded-md hover:bg-[#ff7d45] disabled:opacity-60"
        >
          {busy ? "Connecting…" : "Allow"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide("deny")}
          className="flex-1 border border-control bg-bg text-sm font-semibold px-4 py-2 rounded-md hover:bg-bg-soft disabled:opacity-60"
        >
          Deny
        </button>
      </div>
      <p className="text-[11px] text-text-muted">
        You can change its profile, or what a profile may do, later in your dashboard.
      </p>
    </div>
  );
}
