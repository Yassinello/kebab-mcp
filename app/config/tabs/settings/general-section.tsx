"use client";

import { useState, type ReactNode } from "react";
import type { InstanceConfig } from "@/core/types";
import { BUTTON } from "../../../components/buttons";
import { OutlineIcon } from "../../../components/outline-icon";
import { McpInstallPanel } from "./mcp-install-panel";
import { AdvancedSection } from "./advanced-section";

/**
 * Plain labels for end users (C1.5); the environment variable behind each
 * field stays available as a hover hint for self-hosters.
 */
const USER_FIELDS: {
  key: string;
  label: string;
  placeholder: string;
  help: string;
}[] = [
  {
    key: "MYMCP_DISPLAY_NAME",
    label: "Your name",
    placeholder: "Your name",
    help: "Shown in the dashboard and in greetings from your AI clients.",
  },
  {
    key: "MYMCP_TIMEZONE",
    label: "Time zone",
    placeholder: "Europe/Paris",
    help: "Used to show dates and times in your time zone (for example Europe/Paris).",
  },
  {
    key: "MYMCP_LOCALE",
    label: "Language and region",
    placeholder: "fr-FR",
    help: "Used to format numbers and currencies (for example fr-FR or en-US).",
  },
];

/** Folded block inside a Settings section (button + region). */
export function Disclosure({
  id,
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  id: string;
  title: string;
  summary: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-t border-border pt-2" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="m-0">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={id}
          className="w-full flex items-center gap-3 py-3 text-left rounded-md hover:bg-bg-muted/60 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span className="flex-1 min-w-0">
            <span className="block text-[15px] font-medium text-text">{title}</span>
            <span className="block text-[13px] text-text-dim mt-0.5">{summary}</span>
          </span>
          <span
            aria-hidden="true"
            className={`text-text-muted inline-flex transition-transform ${open ? "rotate-90" : ""}`}
          >
            <OutlineIcon name="chevron" size={16} />
          </span>
        </button>
      </h3>
      <div id={id} hidden={!open} className="pt-2 pb-4">
        {open && children}
      </div>
    </section>
  );
}

/**
 * Settings → General: your details (name, time zone, language), then two
 * folded blocks — connecting a client by hand (address and token) and
 * backup, updates and diagnostics. `?sub=mcp` and `?sub=advanced` (the
 * former sub-tabs) open the matching block.
 */
export function GeneralSection({
  config,
  baseUrl,
  hasAuthToken,
  scopeBadge,
  openBlock,
}: {
  config: InstanceConfig;
  baseUrl: string;
  hasAuthToken: boolean;
  scopeBadge?: { mode: "global" | "tenant"; tenantId?: string } | null | undefined;
  /** Block opened on arrival (old ?sub=mcp / ?sub=advanced links). */
  openBlock?: "mcp" | "advanced" | null | undefined;
}) {
  const [values, setValues] = useState<Record<string, string>>({
    MYMCP_DISPLAY_NAME: config.displayName,
    MYMCP_TIMEZONE: config.timezone,
    MYMCP_LOCALE: config.locale,
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/config/env", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ vars: values }),
      });
      const data = await res.json();
      if (data.ok) {
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      } else {
        setError(data.error || "Save failed");
      }
    } catch {
      setError("Network error");
    }
    setSaving(false);
  };

  return (
    <div className="space-y-8">
      <div>
        {/* Only a tenant override is worth a mention; the global scope is the norm. */}
        {scopeBadge && scopeBadge.mode !== "global" && (
          <div className="mb-3 flex items-center gap-2 text-xs">
            <span className="text-text-dim">Scope:</span>
            <span className="font-mono bg-bg-muted border border-border rounded px-2 py-0.5">
              {`Tenant ${scopeBadge.tenantId ?? "?"} (override)`}
            </span>
          </div>
        )}
        <div className="border border-border rounded-lg p-5 space-y-5">
          {USER_FIELDS.map((f) => (
            <div key={f.key}>
              <label
                htmlFor={`setting-${f.key}`}
                className="text-sm font-medium block mb-1.5"
                title={`Environment variable: ${f.key}`}
              >
                {f.label}
              </label>
              <input
                id={`setting-${f.key}`}
                type="text"
                placeholder={f.placeholder}
                value={values[f.key] || ""}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                className="w-full bg-bg-muted border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
              />
              <p className="text-xs text-text-muted mt-1">{f.help}</p>
            </div>
          ))}
          <p className="text-xs text-text-muted border-t border-border pt-4">
            About you and the notes your AI clients keep live on the{" "}
            <a
              href="/config?tab=profile"
              className="text-accent-ink underline underline-offset-2 hover:no-underline"
            >
              About you
            </a>{" "}
            and{" "}
            <a
              href="/config?tab=memory"
              className="text-accent-ink underline underline-offset-2 hover:no-underline"
            >
              Memory
            </a>{" "}
            pages; backups and moving to another instance in{" "}
            <a
              href="/config?tab=settings&section=data"
              className="text-accent-ink underline underline-offset-2 hover:no-underline"
            >
              Your data
            </a>
            .
          </p>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button type="button" onClick={save} disabled={saving} className={BUTTON.primary}>
            {saving ? "Saving..." : "Save settings"}
          </button>
          {saved && (
            <span role="status" className="text-xs text-green">
              Saved
            </span>
          )}
          {error && (
            <span role="alert" className="text-xs text-red">
              {error}
            </span>
          )}
        </div>
      </div>

      <div>
        <Disclosure
          id="settings-mcp"
          title="Connect a client by hand"
          summary="Your server address, your token and ready-made snippets for each MCP client."
          defaultOpen={openBlock === "mcp"}
        >
          <p className="text-sm text-text-dim mb-4">
            The quickest way is{" "}
            <a
              href="/config?tab=devices&connect=1"
              className="text-accent-ink underline underline-offset-2 hover:no-underline"
            >
              AI clients → Connect
            </a>
            . Use the details below for a client it does not cover.
          </p>
          <McpInstallPanel baseUrl={baseUrl} hasToken={hasAuthToken} />
        </Disclosure>
        <Disclosure
          id="settings-advanced"
          title="Backup, updates and diagnostics"
          summary="Export or restore every setting, set up one-click updates, clear caches."
          defaultOpen={openBlock === "advanced"}
        >
          <AdvancedSection />
        </Disclosure>
      </div>
    </div>
  );
}
