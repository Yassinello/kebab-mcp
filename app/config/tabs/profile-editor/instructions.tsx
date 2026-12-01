"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { BUTTON } from "../../../components/buttons";
import { ProfileHistory } from "../profile-history";
import { ABOUT_YOU_DOC, api, effectiveContextDocs, profileUrl, storedContextDocs } from "./api";

/** A context doc name for a profile's new instructions (store rules: lowercase, digits, dashes). */
export function docNameFor(profileId: string, taken: readonly string[]): string {
  let base =
    profileId
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 34) || "profile";
  if (base === ABOUT_YOU_DOC) base = "default-brief";
  let name = base;
  for (let i = 2; taken.includes(name); i++) name = `${base}-${i}`;
  return name;
}

interface DocSummary {
  name: string;
}

/**
 * The profile header's line on About you: whether this profile reads it
 * (every profile does unless the owner turns it off), with a link to it, and
 * how the profile's own instructions add on top.
 */
export function AboutYouLine({
  docs,
  onShowInstructions,
}: {
  /** The profile's contextDocs (staged). */
  docs: readonly string[];
  onShowInstructions: () => void;
}) {
  const served = effectiveContextDocs(docs);
  const included = served.includes(ABOUT_YOU_DOC);
  const own = served.filter((d) => d !== ABOUT_YOU_DOC).length;
  const ownText =
    own === 0
      ? "no instructions of its own yet"
      : `then ${own === 1 ? "its own instructions" : `its ${own} instruction documents`} on top`;
  return (
    <p
      className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-text-muted"
      data-testid="about-you-line"
    >
      {included ? (
        <>
          <span className="font-medium text-green" aria-hidden="true">
            ✓
          </span>
          <span>
            Includes{" "}
            <Link
              href="/config?tab=profile"
              className="text-accent-ink underline underline-offset-2 hover:no-underline"
            >
              About you
            </Link>
            , {ownText}.
          </span>
        </>
      ) : (
        <span>
          Does not read{" "}
          <Link
            href="/config?tab=profile"
            className="text-accent-ink underline underline-offset-2 hover:no-underline"
          >
            About you
          </Link>
          : only its own instructions.
        </span>
      )}
      <button type="button" className={BUTTON.link} onClick={onShowInstructions}>
        Edit instructions
      </button>
    </p>
  );
}

/**
 * Spec §6.2 "Instructions": the documents a profile serves, in order —
 * About you first (a checkbox, on by default: an empty list serves it),
 * then its own instructions, edited here with the same store and history as
 * About you (/api/config/profiles).
 */
export function InstructionsBlock({
  profileId,
  docs,
  missing,
  onChange,
}: {
  profileId: string;
  /** The profile's contextDocs (staged). */
  docs: string[];
  /** Doc names the server reported as not written yet. */
  missing: readonly string[];
  onChange: (docs: string[]) => void;
}) {
  const [available, setAvailable] = useState<string[]>([]);
  const [adding, setAdding] = useState("");
  const addId = useId();
  const served = effectiveContextDocs(docs);
  const includeAbout = served.includes(ABOUT_YOU_DOC);
  const own = served.filter((d) => d !== ABOUT_YOU_DOC);
  /** About you leads; About you alone is stored as the default ([]). */
  const emit = (next: string[]) => onChange(storedContextDocs(next));
  const [openDoc, setOpenDoc] = useState<string | null>(own.length === 1 ? own[0]! : null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/config/profiles", { credentials: "include" })
      .then((r) => (r.ok ? (r.json() as Promise<{ profiles?: DocSummary[] }>) : { profiles: [] }))
      .then((d) => {
        if (!cancelled) setAvailable((d.profiles ?? []).map((p) => p.name));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const setOwn = (next: string[]) =>
    emit(includeAbout || next.length === 0 ? [ABOUT_YOU_DOC, ...next] : next);
  const move = (i: number, by: number) => {
    const next = [...own];
    const [d] = next.splice(i, 1);
    next.splice(i + by, 0, d!);
    setOwn(next);
  };
  const addable = available.filter((n) => n !== ABOUT_YOU_DOC && !own.includes(n));

  const writeNew = () => {
    const name = docNameFor(profileId, [...available, ...own]);
    setOwn([...own, name]);
    setOpenDoc(name);
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-text-dim">
        What this profile reads at the start of each conversation, in this order.
      </p>

      <div className="rounded-lg border border-border bg-bg-card px-4 py-3">
        <label className="flex items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={includeAbout}
            // Without instructions of its own, a profile reads About you.
            disabled={includeAbout && own.length === 0}
            onChange={(e) => emit(e.target.checked ? [ABOUT_YOU_DOC, ...own] : own)}
            className="mt-0.5 accent-[var(--color-accent)]"
          />
          <span>
            <span className="font-medium text-text">Include About you</span>
            <span className="block text-xs text-text-dim">
              Who you are and how you like answers. Included by default; this profile&apos;s own
              instructions below add on top.
              {includeAbout && own.length === 0 && " To leave it out, add instructions first."}{" "}
              <Link
                href="/config?tab=profile"
                className="text-accent-ink underline underline-offset-2 hover:no-underline"
              >
                Edit About you
              </Link>
            </span>
          </span>
        </label>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-text mb-2">Instructions for this profile</h3>
        {own.length === 0 ? (
          <p className="text-sm text-text-muted mb-3">
            None yet. Write a few lines on the role it plays for you, or what it should focus on.
          </p>
        ) : (
          <ol className="space-y-2 mb-3" aria-label="Instructions for this profile">
            {own.map((name, i) => (
              <li key={name} className="rounded-lg border border-border bg-bg-card">
                <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="text-xs text-text-muted tabular-nums">{i + 1}.</span>
                  <code className="min-w-0 flex-1 truncate font-mono text-sm text-text">
                    {name}
                  </code>
                  {missing.includes(name) && (
                    <span className="text-xs text-text-muted">Not written yet</span>
                  )}
                  <button
                    type="button"
                    className={BUTTON.link}
                    aria-expanded={openDoc === name}
                    aria-label={`${openDoc === name ? "Close" : "Edit"} ${name}`}
                    onClick={() => setOpenDoc(openDoc === name ? null : name)}
                  >
                    {openDoc === name ? "Close" : "Edit"}
                  </button>
                  {own.length > 1 && (
                    <>
                      <button
                        type="button"
                        className={BUTTON.link}
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                        aria-label={`Move ${name} up`}
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        className={BUTTON.link}
                        disabled={i === own.length - 1}
                        onClick={() => move(i, 1)}
                        aria-label={`Move ${name} down`}
                      >
                        Down
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="rounded text-sm text-text-dim hover:text-red focus-visible:outline-3 focus-visible:outline-accent"
                    onClick={() => setOwn(own.filter((d) => d !== name))}
                    aria-label={`Remove ${name} from this profile`}
                  >
                    Remove
                  </button>
                </div>
                {openDoc === name && (
                  <div className="border-t border-border p-3">
                    <DocEditor name={name} />
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <button type="button" className={BUTTON.secondary} onClick={writeNew}>
            Write new instructions
          </button>
          {addable.length > 0 && (
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label htmlFor={addId} className="block text-xs text-text-dim">
                  Or use an existing document
                </label>
                <select
                  id={addId}
                  value={adding}
                  onChange={(e) => setAdding(e.target.value)}
                  className="mt-1 rounded-md border border-border bg-bg px-2 py-2 text-sm text-text focus-visible:outline-3 focus-visible:outline-accent"
                >
                  <option value="">Choose…</option>
                  {addable.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className={BUTTON.secondary}
                disabled={!adding}
                onClick={() => {
                  setOwn([...own, adding]);
                  setAdding("");
                }}
              >
                Add
              </button>
            </div>
          )}
        </div>
      </div>
      <SendsPreview profileId={profileId} />
    </div>
  );
}

/**
 * "Preview what this profile sends": the role line and the my_context output
 * of the SAVED profile (GET /api/admin/profiles/[id]/preview), loaded when
 * the owner opens it.
 */
function SendsPreview({ profileId }: { profileId: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ roleLine: string | null; context: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    api<{ roleLine: string | null; context: string }>(profileUrl(profileId, "/preview"))
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load the preview");
      });
    return () => {
      cancelled = true;
    };
  }, [open, profileId]);

  return (
    <details
      className="rounded-lg border border-border bg-bg-card px-4 py-3"
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="cursor-pointer text-sm font-medium">
        Preview what this profile sends
      </summary>
      <p className="mt-2 text-xs text-text-muted">
        What a client of this profile reads at the start of a conversation, as last saved.
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-red">
          {error}
        </p>
      ) : !data ? (
        <p className="mt-2 text-sm text-text-muted">Loading…</p>
      ) : (
        <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-bg-muted p-3 text-xs">
          {[data.roleLine, data.context].filter(Boolean).join("\n\n") || "(nothing yet)"}
        </pre>
      )}
    </details>
  );
}

/** The text of one context doc, saved on its own (it changes no permission). */
function DocEditor({ name }: { name: string }) {
  const [content, setContent] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [reload, setReload] = useState(0);
  const fieldId = useId();

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/config/profiles?name=${encodeURIComponent(name)}`, { credentials: "include" })
      .then(async (r) => (r.ok ? (((await r.json()) as { content?: string }).content ?? "") : ""))
      .then((text) => {
        if (cancelled) return;
        setContent(text);
        setSaved(text);
      })
      .catch(() => {
        if (!cancelled) setContent("");
      });
    return () => {
      cancelled = true;
    };
  }, [name, reload]);

  const save = async () => {
    if (content === null) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/config/profiles", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name, content }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) setMessage({ ok: false, text: data.message || "Save failed" });
      else {
        setSaved(content);
        setMessage({ ok: true, text: "Saved" });
      }
    } catch {
      setMessage({ ok: false, text: "Network error" });
    } finally {
      setBusy(false);
    }
  };

  if (content === null) return <p className="text-sm text-text-muted">Loading…</p>;
  return (
    <div className="space-y-2">
      <label htmlFor={fieldId} className="sr-only">
        Text of {name}
      </label>
      <textarea
        id={fieldId}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        rows={10}
        placeholder={"# Your role\n\nWhat you do for me, what to focus on, how to answer."}
        className="w-full bg-bg-muted border border-border rounded-md px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={BUTTON.secondary}
          disabled={busy || content === saved}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save text"}
        </button>
        {message && (
          <span role="status" className={`text-xs ${message.ok ? "text-green" : "text-red"}`}>
            {message.text}
          </span>
        )}
      </div>
      {saved !== "" && (
        <ProfileHistory name={name} refreshKey={saved} onRestored={() => setReload((k) => k + 1)} />
      )}
    </div>
  );
}
