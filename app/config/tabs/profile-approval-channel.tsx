"use client";

/**
 * Profile editor → "Where do I approve?" (in-client approval,
 * docs/specs/profiles-cdc.md §2.4).
 *
 * Self-contained: it reads the profile's `approvalChannel` and saves a
 * change at once with its own PATCH (the field is not part of the editor's
 * draft), so the editor only mounts it.
 *
 *   - "In the AI client (recommended)": a held call is shown to you in the
 *     conversation when the client can ask you (MCP elicitation); the Inbox
 *     otherwise.
 *   - "In the Inbox": always the Inbox (or the approval link).
 *
 * An Asks first profile is meant for clients nobody watches: it is always
 * approved in the Inbox, and the choice is shown locked.
 */
import { useEffect, useId, useState } from "react";
import { api, profileUrl, type ProfileMode } from "./profile-editor/api";

type Channel = "client" | "inbox";

interface Loaded {
  profile: { approvalChannel?: Channel | undefined; mode: ProfileMode };
}

const OPTIONS: { value: Channel; label: string; hint: string; caution?: string }[] = [
  {
    value: "client",
    label: "In the AI client (recommended)",
    hint: "Claude and other clients that can ask you show the request in the conversation: you approve or decline there. Clients that cannot ask you fall back to the Inbox.",
    caution:
      "This trusts the AI app's screen: software that runs unattended may answer by itself, so give it Asks first or In the Inbox.",
  },
  {
    value: "inbox",
    label: "In the Inbox",
    hint: "Every request waits in Doggybrain → Inbox (or at its approval link), whatever the client.",
  },
];

export function ProfileApprovalChannel({
  profileId,
  mode,
}: {
  profileId: string;
  mode: ProfileMode;
}) {
  const name = useId();
  const [value, setValue] = useState<Channel | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const locked = mode === "assist";

  useEffect(() => {
    let live = true;
    api<Loaded>(profileUrl(profileId))
      .then((d) => {
        if (live) setValue(d.profile.approvalChannel === "inbox" ? "inbox" : "client");
      })
      .catch(() => {
        if (live) setValue("client");
      });
    return () => {
      live = false;
    };
  }, [profileId, mode]);

  const shown: Channel = locked ? "inbox" : (value ?? "client");

  async function choose(next: Channel) {
    if (locked || saving || next === shown) return;
    const before = value;
    setValue(next);
    setSaving(true);
    setStatus(null);
    try {
      await api(profileUrl(profileId), {
        method: "PATCH",
        body: { approvalChannel: next },
      });
      setStatus({ ok: true, text: "Saved." });
    } catch (err) {
      setValue(before);
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby={`${name}-title`} data-testid="approval-channel">
      <h2 id={`${name}-title`} className="text-[19px] font-bold tracking-[-0.02em] text-text">
        Where do I approve?
      </h2>
      <p className="text-sm text-text-dim mt-1 mb-3">
        When a tool needs your approval, where this profile asks you.
      </p>
      {locked ? (
        <p className="rounded-lg border border-border bg-bg-muted px-3 py-2 text-sm text-text">
          In the Inbox. An Asks first profile is for clients nobody watches, so its requests always
          wait for you in Doggybrain → Inbox.
        </p>
      ) : (
        <fieldset className="min-w-0" disabled={value === null || saving}>
          <legend className="sr-only">Where do I approve?</legend>
          <div className="space-y-2">
            {OPTIONS.map((o) => (
              <label key={o.value} className="flex min-w-0 items-start gap-2 text-sm text-text">
                <input
                  type="radio"
                  name={name}
                  value={o.value}
                  checked={shown === o.value}
                  onChange={() => void choose(o.value)}
                  className="mt-1 accent-[var(--color-accent)]"
                />
                <span className="min-w-0">
                  <span className="font-medium">{o.label}</span>
                  <span className="block text-text-dim">{o.hint}</span>
                  {o.caution && (
                    <span
                      className="mt-1 block text-text-dim"
                      data-testid="approval-channel-caution"
                    >
                      {o.caution}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {status && (
        <p
          role={status.ok ? "status" : "alert"}
          className={`mt-2 text-sm ${status.ok ? "text-green" : "text-red"}`}
        >
          {status.text}
        </p>
      )}
    </section>
  );
}
