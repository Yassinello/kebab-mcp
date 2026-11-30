"use client";

import { useId, useState, type ReactNode } from "react";
import { BUDGETS_GLOSSARY, WORK_FOLDER_GLOSSARY } from "../../../components/glossary";
import {
  APPROVAL_TTLS,
  modeLabel,
  type Budgets,
  type PermissionConnector,
  type ProfileMode,
  type ProfilePatch,
} from "./api";

const INPUT =
  "w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus-visible:outline-3 focus-visible:outline-accent";

/** One block of the "Accounts & data" view. */
function Block({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="border-t border-border pt-5 first:border-t-0 first:pt-0"
    >
      <h2 id={id} className="text-[19px] font-bold tracking-[-0.02em] text-text">
        {title}
      </h2>
      <p className="text-sm text-text-dim mt-1 mb-3">{description}</p>
      {children}
    </section>
  );
}

/** Two radios: "everything" or "only these", with the list under the second. */
function AllOrSome({
  legend,
  allLabel,
  someLabel,
  some,
  onAll,
  onSome,
  children,
}: {
  legend: string;
  allLabel: string;
  someLabel: string;
  some: boolean;
  onAll: () => void;
  onSome: () => void;
  children: ReactNode;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{legend}</legend>
      <div className="space-y-1.5">
        <label className="flex items-center gap-2 text-sm text-text">
          <input
            type="radio"
            name={name}
            checked={!some}
            onChange={onAll}
            className="accent-[var(--color-accent)]"
          />
          {allLabel}
        </label>
        <label className="flex items-center gap-2 text-sm text-text">
          <input
            type="radio"
            name={name}
            checked={some}
            onChange={onSome}
            className="accent-[var(--color-accent)]"
          />
          {someLabel}
        </label>
      </div>
      {some && <div className="mt-2 pl-6">{children}</div>}
    </fieldset>
  );
}

/** A comma- or line-separated list typed in a field. */
function ListInput({
  label,
  hint,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  hint: string;
  value: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
}) {
  const id = useId();
  const hintId = useId();
  // Keep what the owner types (commas, spaces) until it is parsed again.
  const [text, setText] = useState(value.join(", "));
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-text">
        {label}
      </label>
      <input
        id={id}
        type="text"
        value={text}
        aria-describedby={hintId}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          onChange(
            e.target.value
              .split(/[,\n]/)
              .map((s) => s.trim())
              .filter(Boolean)
          );
        }}
        className={`mt-1 ${INPUT}`}
      />
      <p id={hintId} className="mt-1 text-xs text-text-muted">
        {hint}
      </p>
    </div>
  );
}

export function AccountsBlock({
  groups,
  accounts,
  isEnabled,
  onPatch,
}: {
  groups: PermissionConnector[];
  accounts: Record<string, string[]>;
  isEnabled: (g: PermissionConnector) => boolean;
  onPatch: (p: ProfilePatch) => void;
}) {
  const used = groups.filter((g) => g.id !== "brain" && g.configured && isEnabled(g));
  const withAccounts = used.filter((g) => g.accountsSupported);
  const without = used.filter((g) => !g.accountsSupported);
  const set = (id: string, list: string[] | null) => {
    const next = { ...accounts };
    if (list === null) delete next[id];
    else next[id] = list;
    onPatch({ accounts: next });
  };
  return (
    <Block
      title="Accounts"
      description="When an app has several accounts connected, choose which ones this profile may use."
    >
      {withAccounts.length === 0 && (
        <p className="text-sm text-text-muted">
          None of the apps this profile uses has several accounts.
        </p>
      )}
      <div className="space-y-4">
        {withAccounts.map((g) => {
          const chosen = accounts[g.id];
          return (
            <div key={g.id}>
              <p className="text-sm font-medium text-text mb-1.5">{g.label}</p>
              <AllOrSome
                legend={`Accounts of ${g.label}`}
                allLabel="All accounts"
                someLabel="Only…"
                some={chosen !== undefined}
                onAll={() => set(g.id, null)}
                onSome={() => set(g.id, chosen ?? [])}
              >
                {g.accounts.length === 0 ? (
                  <p className="text-xs text-text-muted">No account is connected yet.</p>
                ) : (
                  <fieldset>
                    <legend className="sr-only">Accounts of {g.label} this profile may use</legend>
                    <ul className="space-y-1">
                      {g.accounts.map((a) => (
                        <li key={a.id}>
                          <label className="flex items-center gap-2 text-sm text-text break-all">
                            <input
                              type="checkbox"
                              checked={chosen?.includes(a.id) ?? false}
                              onChange={(e) => {
                                const cur = chosen ?? [];
                                set(
                                  g.id,
                                  e.target.checked ? [...cur, a.id] : cur.filter((x) => x !== a.id)
                                );
                              }}
                              className="accent-[var(--color-accent)]"
                            />
                            {a.label}
                          </label>
                        </li>
                      ))}
                    </ul>
                  </fieldset>
                )}
              </AllOrSome>
            </div>
          );
        })}
      </div>
      {without.length > 0 && (
        <p className="mt-3 text-xs text-text-muted">
          {without.map((g) => g.label).join(", ")}: account limits are not available for{" "}
          {without.length === 1 ? "this app" : "these apps"}.
        </p>
      )}
    </Block>
  );
}

/** What a mode lets a client write in the notes, when no folder is set. */
const WRITE_BY_MODE: Record<ProfileMode, string> = {
  full: "it can write anywhere in your notes",
  memory: "it can write anywhere in your notes",
  assist: "it writes only in its work folder",
  read: "it cannot write notes",
};

export function NotesBlock({
  mode,
  vaultRead,
  vaultWrite,
  onPatch,
}: {
  mode: ProfileMode;
  vaultRead: string[] | null;
  vaultWrite: string[] | null;
  onPatch: (p: ProfilePatch) => void;
}) {
  const folderId = useId();
  const folderHint = useId();
  return (
    <Block title="Notes" description="Which folders of your notes this profile reads and writes.">
      <p className="text-sm font-medium text-text mb-1.5">Reads</p>
      <AllOrSome
        legend="Notes this profile reads"
        allLabel="All notes"
        someLabel="Only these folders"
        some={vaultRead !== null}
        onAll={() => onPatch({ vaultRead: null })}
        onSome={() => onPatch({ vaultRead: vaultRead ?? [] })}
      >
        <ListInput
          label="Folders"
          hint="Separate folders with commas, for example Projects/, Clients/Acme/"
          placeholder="Projects/, Clients/"
          value={vaultRead ?? []}
          onChange={(list) => onPatch({ vaultRead: list })}
        />
      </AllOrSome>

      <p className="text-sm font-medium text-text mt-4 mb-1.5">Writes</p>
      {mode === "assist" ? (
        <div>
          <label htmlFor={folderId} className="block text-sm text-text">
            {WORK_FOLDER_GLOSSARY.label}
          </label>
          <input
            id={folderId}
            type="text"
            value={vaultWrite?.[0] ?? ""}
            aria-describedby={folderHint}
            placeholder="Agents/Captain/"
            onChange={(e) => {
              const v = e.target.value.trim();
              onPatch({ vaultWrite: v ? [v] : [] });
            }}
            className={`mt-1 font-mono ${INPUT}`}
          />
          <p id={folderHint} className="mt-1 text-xs text-text-muted">
            {WORK_FOLDER_GLOSSARY.description} Leave it empty and it cannot write notes.
          </p>
        </div>
      ) : (
        <p className="text-sm text-text-dim">
          Same as the mode ({modeLabel(mode)}): {WRITE_BY_MODE[mode]}.
        </p>
      )}
    </Block>
  );
}

export function SkillsBlock({
  skillTags,
  onPatch,
}: {
  skillTags: string[] | null;
  onPatch: (p: ProfilePatch) => void;
}) {
  return (
    <Block title="Skills" description="Which of your skills this profile loads.">
      <AllOrSome
        legend="Skills this profile loads"
        allLabel="All skills"
        someLabel="Only skills with these tags"
        some={skillTags !== null}
        onAll={() => onPatch({ skillTags: null })}
        onSome={() => onPatch({ skillTags: skillTags ?? [] })}
      >
        <ListInput
          label="Tags"
          hint="Separate tags with commas. A skill with any of these tags is loaded."
          placeholder="work, writing"
          value={skillTags ?? []}
          onChange={(list) => onPatch({ skillTags: list })}
        />
      </AllOrSome>
    </Block>
  );
}

const BUDGET_KEYS = ["outbound", "external", "proposals", "egress", "vaultWrites"] as const;

export function LimitsBlock({
  budgets,
  approvalTtlSeconds,
  onPatch,
}: {
  budgets: Budgets | null;
  approvalTtlSeconds: number | null;
  onPatch: (p: ProfilePatch) => void;
}) {
  const ttlId = useId();
  const setBudget = (key: (typeof BUDGET_KEYS)[number], raw: string) => {
    const next: Budgets = { ...(budgets ?? {}) };
    const n = Number.parseInt(raw, 10);
    if (raw.trim() === "" || !Number.isFinite(n) || n < 0) delete next[key];
    else next[key] = n;
    onPatch({ budgets: Object.keys(next).length ? next : null });
  };
  const ttl = approvalTtlSeconds ?? 3600;
  const ttlKnown = APPROVAL_TTLS.some((t) => t.seconds === ttl);
  return (
    <Block
      title="Limits"
      description="How much it may do in a day, and how long an approval you give stays valid."
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {BUDGET_KEYS.map((key) => {
          const g = BUDGETS_GLOSSARY[key]!;
          return (
            <BudgetField
              key={key}
              label={g.label}
              hint={g.description}
              value={budgets?.[key]}
              onChange={(v) => setBudget(key, v)}
            />
          );
        })}
      </div>
      <div className="mt-4 max-w-xs">
        <label htmlFor={ttlId} className="block text-sm font-medium text-text">
          An approval stays valid for
        </label>
        <select
          id={ttlId}
          value={ttl}
          onChange={(e) => onPatch({ approvalTtlSeconds: Number(e.target.value) })}
          className={`mt-1 ${INPUT}`}
        >
          {!ttlKnown && <option value={ttl}>{Math.round(ttl / 60)} minutes</option>}
          {APPROVAL_TTLS.map((t) => (
            <option key={t.seconds} value={t.seconds}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
    </Block>
  );
}

function BudgetField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: number | undefined;
  onChange: (raw: string) => void;
}) {
  const id = useId();
  const hintId = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-text">
        {label} per day
      </label>
      <input
        id={id}
        type="number"
        min={0}
        inputMode="numeric"
        value={value ?? ""}
        placeholder="Default"
        aria-describedby={hintId}
        onChange={(e) => onChange(e.target.value)}
        className={`mt-1 tabular-nums ${INPUT}`}
      />
      <p id={hintId} className="mt-1 text-xs text-text-muted">
        {hint}
      </p>
    </div>
  );
}
