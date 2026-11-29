"use client";

/**
 * COS-01 — "Chief of staff": create an unattended assistant from the core
 * preset (src/core/device-presets.ts CHIEF_OF_STAFF_PRESET).
 *
 * UX audit 2026-11 (U11): a three-step flow.
 *   1. Name and tools: the server materializes the preset for that name
 *      (POST action "preset-settings": tool list, zone Agents/<name>/,
 *      budgets, approvals lifetime, profiles — nothing is created yet). The
 *      tools are grouped by connector with what each one does
 *      (GET /api/admin/connector-status); the owner can untick any.
 *   2. Its token, shown once, with a copy button ("Create" = action
 *      "create-preset": a managed `assist` device).
 *   3. Next steps: the kit recipe (docs/CHIEF-OF-STAFF.md) and the URLs the
 *      kit reads (MCP endpoint, CLAUDE.md projection).
 * The server refuses it when the device keys also open the dashboard
 * (AGT-05); the message is shown as is. A button that cannot be used says
 * why next to it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { toMsg } from "@/core/error-utils";
import type { AssistToolClass } from "@/core/connector-status";
import { BUTTON } from "../../components/buttons";
import { LINKS } from "./overview/hub-state";
import {
  ACCESS_LEVELS_GLOSSARY,
  ASSIST_TOOL_GLOSSARY,
  EFFECTS_GLOSSARY,
  budgetLabel,
  type EffectKey,
} from "../../components/glossary";

interface PresetSettings {
  label: string;
  access: string;
  tools: string[];
  vaultWrite: string[];
  approvalTtlSeconds: number;
  budgets: Record<string, number>;
  profiles: string[];
}

interface ToolInfo {
  connector: string;
  effect: EffectKey;
  assist: AssistToolClass;
}

const STEPS = ["Name and tools", "Its token", "Next steps"] as const;

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch("/api/admin/devices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.message ?? data.error ?? `HTTP ${res.status}`));
  }
  return data;
}

/** tool name → connector + effect, from GET /api/admin/connector-status. */
async function loadCatalog(): Promise<Map<string, ToolInfo>> {
  const res = await fetch("/api/admin/connector-status", { credentials: "include" });
  if (!res.ok) return new Map();
  const d = (await res.json()) as {
    connectors?: {
      label: string;
      tools: { name: string; effect: string; egress: boolean; assist: AssistToolClass }[];
    }[];
  };
  const out = new Map<string, ToolInfo>();
  for (const c of d.connectors ?? []) {
    for (const t of c.tools ?? []) {
      const effect = (t.egress && t.effect === "read" ? "egress" : t.effect) as EffectKey;
      out.set(t.name, { connector: c.label, effect, assist: t.assist });
    }
  }
  return out;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={BUTTON.secondary}
      onClick={() => {
        // fire-and-forget OK: clipboard copy in a click handler; failure leaves the text selectable
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(value))
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => {
            // Clipboard unavailable: the value is on screen to select.
          });
      }}
    >
      {copied ? "Copied ✓" : label}
    </button>
  );
}

export function DevicePresetModal({ baseUrl, onClose }: { baseUrl: string; onClose: () => void }) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [name, setName] = useState("Chief of staff");
  const [settings, setSettings] = useState<PresetSettings | null>(null);
  const [catalog, setCatalog] = useState<Map<string, ToolInfo>>(new Map());
  const [tools, setTools] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const firstTools = useRef(true);

  // Step 1: the preset for this name (debounced while typing).
  useEffect(() => {
    const label = name.trim();
    if (!label) return undefined;
    let cancelled = false;
    const t = setTimeout(
      () => {
        setLoading(true);
        post({ action: "preset-settings", label })
          .then((data) => {
            if (cancelled) return;
            const s = data.settings as PresetSettings;
            setSettings(s);
            // Keep the owner's unticks when only the name changed.
            if (firstTools.current) {
              firstTools.current = false;
              setTools(new Set(s.tools));
            }
            setError(null);
          })
          .catch((err: unknown) => {
            if (!cancelled) setError(toMsg(err));
          })
          .finally(() => {
            if (!cancelled) setLoading(false);
          });
      },
      firstTools.current ? 0 : 400
    );
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [name]);

  useEffect(() => {
    // fire-and-forget OK: without the catalog the tools are listed ungrouped
    void loadCatalog()
      .then(setCatalog)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const groups = useMemo(() => {
    const by = new Map<string, string[]>();
    for (const t of settings?.tools ?? []) {
      const key = catalog.get(t)?.connector ?? "Other tools";
      by.set(key, [...(by.get(key) ?? []), t]);
    }
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [settings, catalog]);

  const toggle = (t: string) =>
    setTools((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });

  const create = async () => {
    if (!settings) return;
    setBusy(true);
    setError(null);
    try {
      const data = await post({
        action: "create-preset",
        label: name.trim(),
        tools: settings.tools.filter((t) => tools.has(t)),
      });
      if (typeof data.token === "string") {
        setToken(data.token);
        setStep(1);
      } else {
        setError("The server did not return a token. Nothing to copy; try again.");
      }
    } catch (err) {
      setError(toMsg(err));
    } finally {
      setBusy(false);
    }
  };

  // Why "Create" cannot be used right now — always said next to it.
  const blocker = !name.trim()
    ? "Give it a name first."
    : loading || !settings
      ? "Preparing the tool list…"
      : tools.size === 0
        ? "Tick at least one tool."
        : null;

  const mcpUrl = `${baseUrl}/api/mcp`;
  const projectionUrl = `${baseUrl}/api/projections/claude-md`;
  const assist = ACCESS_LEVELS_GLOSSARY.assist;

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
              className="rounded-md px-2 text-xl leading-none text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-accent"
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
              <strong className="font-medium text-text">{assist.label}.</strong>{" "}
              {assist.description}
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
                className="mt-1 w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus-visible:outline-2 focus-visible:outline-accent"
              />
            </div>

            {settings && (
              <>
                <dl className="grid grid-cols-1 sm:grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-text-muted">Its notes folder</dt>
                  <dd className="font-mono text-text">{settings.vaultWrite.join(", ")}</dd>
                  <dt className="text-text-muted">Approvals valid</dt>
                  <dd className="text-text">{Math.round(settings.approvalTtlSeconds / 3600)} h</dd>
                  <dt className="text-text-muted">Profiles</dt>
                  <dd className="text-text">{settings.profiles.join(" + ") || "default"}</dd>
                  <dt className="text-text-muted">Daily limits</dt>
                  <dd className="text-text tabular-nums">
                    {Object.entries(settings.budgets)
                      .map(([k, v]) => `${budgetLabel(k)} ${v}`)
                      .join(" · ")}
                  </dd>
                </dl>

                <fieldset>
                  <legend className="text-sm font-medium text-text mb-2">
                    Tools it may use ({tools.size} of {settings.tools.length})
                  </legend>
                  <div className="max-h-72 overflow-auto rounded-lg border border-border divide-y divide-border">
                    {groups.map(([connector, list]) => (
                      <div key={connector} className="px-3 py-2" data-connector={connector}>
                        <p className="text-xs font-semibold text-text-dim mb-1">{connector}</p>
                        <ul className="space-y-1">
                          {list.map((t) => {
                            const info = catalog.get(t);
                            const effect = info ? EFFECTS_GLOSSARY[info.effect] : null;
                            const cls = info ? ASSIST_TOOL_GLOSSARY[info.assist] : null;
                            return (
                              <li key={t}>
                                <label className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
                                  <input
                                    type="checkbox"
                                    checked={tools.has(t)}
                                    onChange={() => toggle(t)}
                                  />
                                  <code className="font-mono text-text">{t}</code>
                                  {effect && (
                                    <span className="text-text-muted" title={effect.description}>
                                      · {effect.label}
                                    </span>
                                  )}
                                  {cls && info?.assist !== "read" && (
                                    <span
                                      className="rounded-full bg-bg-muted px-2 py-px text-[11px] text-text-dim"
                                      title={cls.description}
                                    >
                                      {cls.label}
                                    </span>
                                  )}
                                </label>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ))}
                  </div>
                </fieldset>
              </>
            )}
            {!settings && loading && <p className="text-sm text-text-muted">Loading…</p>}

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
              <strong>{name.trim()}</strong> is created. This is its token: the assistant uses it to
              reach your Kebab House.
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
              You won&apos;t see it again. Save it now in the kit&apos;s settings or a password
              manager. Lost it? Rotate the key in Devices.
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
            <p className="text-sm text-text">
              Run the chief-of-staff kit with this token. The recipe walks you through deploying it
              and checking that it works.
            </p>
            <a
              href={LINKS.chiefOfStaffKit}
              target="_blank"
              rel="noopener noreferrer"
              className={BUTTON.link}
            >
              Open the kit recipe (docs/CHIEF-OF-STAFF.md) ↗
            </a>
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-text-muted">MCP endpoint</dt>
                <dd className="mt-1 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 break-all rounded bg-bg-muted px-2 py-1 font-mono text-xs text-text">
                    {mcpUrl}
                  </code>
                  <CopyButton value={mcpUrl} label="Copy" />
                </dd>
              </div>
              <div>
                <dt className="text-text-muted">
                  Its <code className="font-mono">CLAUDE.md</code>, rebuilt at every start
                </dt>
                <dd className="mt-1">
                  <code className="block break-all rounded bg-bg-muted px-2 py-1 font-mono text-xs text-text">
                    curl -fsS -H &quot;Authorization: Bearer $KEBAB_TOKEN&quot; {projectionUrl} -o
                    CLAUDE.md
                  </code>
                </dd>
              </div>
            </dl>
            <p className="text-sm text-text-dim">
              Once it makes its first call, its card on the Overview turns active. What it sends
              waits for your approval; what it proposes waits in Proposals.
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
