"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatRelativeTime } from "@/core/relative-time";
import { BUTTON } from "../../components/buttons";
import {
  ABOUT_YOU_DOC,
  api,
  profileUrl,
  type ProfileDetail,
  type ProfilesList,
} from "./profile-editor/api";

interface DocSummary {
  name: string;
  bytes: number;
  updatedAt: string | null;
}

/** Doc names that some profile serves. */
async function usedDocs(): Promise<Set<string>> {
  const list = await api<ProfilesList>("/api/admin/profiles");
  const used = new Set<string>();
  const missing: string[] = [];
  for (const p of list.profiles) {
    if (Array.isArray(p.contextDocs)) p.contextDocs.forEach((d) => used.add(d));
    else missing.push(p.id);
  }
  // The list may not carry each profile's docs: read those profiles.
  const details = await Promise.all(missing.map((id) => api<ProfileDetail>(profileUrl(id))));
  for (const d of details) d.profile.contextDocs.forEach((n) => used.add(n));
  return used;
}

/**
 * Profiles v3 — named context docs are edited from the profile that uses
 * them. The ones no profile uses any more are listed here, read-only, so
 * nothing written before disappears from sight. Hidden when there are none,
 * or when the profiles cannot be read.
 */
export function UnusedInstructions() {
  const [docs, setDocs] = useState<DocSummary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [content, setContent] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [all, used] = await Promise.all([
          api<{ profiles?: DocSummary[] }>("/api/config/profiles"),
          usedDocs(),
        ]);
        if (cancelled) return;
        setDocs((all.profiles ?? []).filter((d) => d.name !== ABOUT_YOU_DOC && !used.has(d.name)));
      } catch {
        if (!cancelled) setDocs([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const view = async (name: string) => {
    if (open === name) return setOpen(null);
    setOpen(name);
    if (content[name] !== undefined) return;
    try {
      const d = await api<{ content?: string }>(
        `/api/config/profiles?name=${encodeURIComponent(name)}`
      );
      setContent((c) => ({ ...c, [name]: d.content ?? "" }));
    } catch {
      setContent((c) => ({ ...c, [name]: "Could not load this document." }));
    }
  };

  if (!docs || docs.length === 0) return null;
  return (
    <section aria-labelledby="unused-title" className="border-t border-border pt-6 mt-2">
      <h3 id="unused-title" className="text-sm font-semibold text-text">
        Unused instructions
      </h3>
      <p className="text-sm text-text-dim mt-1 mb-3">
        No profile uses these documents. To edit or use one, add it to a profile’s instructions.{" "}
        <Link
          href="/config?tab=profiles"
          className="text-accent-ink underline underline-offset-2 hover:no-underline"
        >
          Open Profiles
        </Link>
      </p>
      <ul
        className="divide-y divide-border border-y border-border"
        aria-label="Unused instructions"
      >
        {docs.map((d) => (
          <li key={d.name} className="py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <code className="min-w-0 flex-1 truncate font-mono text-text">{d.name}</code>
              <span className="text-xs text-text-muted">
                {(d.bytes / 1024).toFixed(1)} KB
                {d.updatedAt ? ` · updated ${formatRelativeTime(d.updatedAt)}` : ""}
              </span>
              <button
                type="button"
                className={BUTTON.link}
                aria-expanded={open === d.name}
                aria-label={`${open === d.name ? "Hide" : "Read"} ${d.name}`}
                onClick={() => void view(d.name)}
              >
                {open === d.name ? "Hide" : "Read"}
              </button>
            </div>
            {open === d.name && (
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-bg-muted p-3 font-mono text-xs text-text-dim">
                {content[d.name] ?? "Loading…"}
              </pre>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
