"use client";

/**
 * COS-01 — Devices tab → "Chief of staff": create an unattended assistant
 * from the core preset (src/core/device-presets.ts CHIEF_OF_STAFF_PRESET).
 *
 *   1. the owner names it; the server materializes the preset for that name
 *      (POST action "preset-settings": tool list, zone Agents/<name>/,
 *      budgets, preview lifetime, profiles) — nothing is created yet;
 *   2. the tool list can be edited (untick a tool) before creating;
 *   3. "Create" (action "create-preset") makes a managed `assist` device and
 *      shows its key once.
 * The server refuses it when the device keys also open the dashboard
 * (AGT-05); the message is shown as is.
 */
import { useState } from "react";
import { DeviceInstallSnippet } from "./device-install-snippet";
import { toMsg } from "@/core/error-utils";

interface PresetSettings {
  label: string;
  access: string;
  tools: string[];
  vaultWrite: string[];
  approvalTtlSeconds: number;
  budgets: Record<string, number>;
  profiles: string[];
}

const BTN =
  "px-3 py-1.5 text-[13px] font-medium rounded-lg border border-border bg-bg text-text-dim hover:bg-bg-muted hover:text-text disabled:opacity-50";
const PRIMARY =
  "px-3 py-1.5 text-[13px] font-medium rounded-lg bg-accent text-white hover:bg-accent/90 disabled:opacity-50";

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

export function DevicePresetModal({ baseUrl, onClose }: { baseUrl: string; onClose: () => void }) {
  const [name, setName] = useState("Chief of staff");
  const [settings, setSettings] = useState<PresetSettings | null>(null);
  const [tools, setTools] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ label: string; token: string } | null>(null);

  const prepare = async () => {
    setBusy(true);
    setError(null);
    try {
      const data = await post({ action: "preset-settings", label: name.trim() });
      const s = data.settings as PresetSettings;
      setSettings(s);
      setTools(new Set(s.tools));
    } catch (err) {
      setError(toMsg(err));
    } finally {
      setBusy(false);
    }
  };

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
      if (typeof data.token === "string") setCreated({ label: name.trim(), token: data.token });
    } catch (err) {
      setError(toMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <DeviceInstallSnippet
        label={created.label}
        token={created.token}
        baseUrl={baseUrl}
        onClose={onClose}
      />
    );
  }

  const toggle = (t: string) =>
    setTools((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="preset-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-2xl max-h-[90dvh] overflow-auto rounded-2xl border border-border bg-bg p-6">
        <h2 id="preset-title" className="text-lg font-semibold">
          New chief of staff
        </h2>
        <p className="text-sm text-text-dim mt-1">
          An assistant that runs without you: it reads your mail, calendar, chats and notes,
          prepares messages you approve in Approvals, and writes only in its own notes folder.
        </p>

        <label className="block mt-4 text-xs font-medium" htmlFor="preset-name">
          Name
        </label>
        <div className="flex gap-2 mt-1">
          <input
            id="preset-name"
            value={name}
            maxLength={40}
            onChange={(e) => {
              setName(e.target.value);
              setSettings(null);
            }}
            className="flex-1 px-2 py-1.5 bg-bg border border-border rounded-lg text-sm"
          />
          <button
            type="button"
            className={BTN}
            disabled={busy || !name.trim()}
            onClick={() => void prepare()}
          >
            Prepare
          </button>
        </div>

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-red/20 bg-red-bg text-red px-3 py-2 text-xs"
          >
            {error}
          </p>
        )}

        {settings && (
          <div className="mt-4 space-y-3 text-[13px]">
            <p>
              Level <strong>Unattended assistant</strong> · notes folder{" "}
              <code className="font-mono">{settings.vaultWrite.join(", ")}</code> · approvals valid{" "}
              {Math.round(settings.approvalTtlSeconds / 3600)} h · profiles{" "}
              {settings.profiles.join(" + ")}
            </p>
            <p className="text-text-muted">
              Daily limits: {settings.budgets.outbound} approvals asked,{" "}
              {settings.budgets.proposals} proposals, {settings.budgets.external} app changes,{" "}
              {settings.budgets.egress} web calls, {settings.budgets.vaultWrites} note writes.
            </p>
            <fieldset>
              <legend className="text-xs font-medium mb-1">
                Tools ({tools.size} of {settings.tools.length})
              </legend>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1 max-h-64 overflow-auto">
                {settings.tools.map((t) => (
                  <label key={t} className="flex items-center gap-1.5 text-[12px]">
                    <input type="checkbox" checked={tools.has(t)} onChange={() => toggle(t)} />
                    <code className="font-mono">{t}</code>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={PRIMARY}
            disabled={busy || !settings}
            onClick={() => void create()}
          >
            Create
          </button>
        </div>
      </div>
    </div>
  );
}
