"use client";

/**
 * PRP-06 — pick and order the profiles a device is served (composed
 * profiles, max 5). my_context renders each one, in this order, under a
 * heading naming it. Empty list = the single "Profile served by my_context"
 * applies.
 */
const DEVICE_PROFILES_MAX = 5;

const MINI_BTN =
  "px-1.5 py-0.5 text-[11px] rounded border border-border hover:bg-bg-muted disabled:opacity-40";

export function DeviceProfilesPicker({
  id,
  value,
  available,
  onChange,
}: {
  id: string;
  value: string[];
  /** Every profile name that exists, `default` included. */
  available: string[];
  onChange: (next: string[]) => void;
}) {
  const addable = available.filter((n) => !value.includes(n));
  const move = (i: number, d: -1 | 1) => {
    const next = [...value];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium" id={`${id}-label`}>
        Composed profiles (in order)
      </span>
      {value.length === 0 ? (
        <p className="text-[11px] text-text-muted">
          None: the single profile above is served. Add up to {DEVICE_PROFILES_MAX} to serve
          several, each under its own heading.
        </p>
      ) : (
        <ol aria-labelledby={`${id}-label`} className="flex flex-col gap-1">
          {value.map((name, i) => (
            <li key={name} className="flex items-center gap-1.5 text-xs">
              <span className="w-4 text-text-muted">{i + 1}.</span>
              <span className="min-w-24">
                {name}
                {!available.includes(name) ? " (missing, skipped)" : ""}
              </span>
              <button
                type="button"
                className={MINI_BTN}
                aria-label={`Move ${name} up`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className={MINI_BTN}
                aria-label={`Move ${name} down`}
                disabled={i === value.length - 1}
                onClick={() => move(i, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className={MINI_BTN}
                aria-label={`Remove ${name}`}
                onClick={() => onChange(value.filter((n) => n !== name))}
              >
                ×
              </button>
            </li>
          ))}
        </ol>
      )}
      {value.length < DEVICE_PROFILES_MAX && addable.length > 0 && (
        <select
          aria-label="Add a profile"
          value=""
          onChange={(e) => {
            if (e.target.value) onChange([...value, e.target.value]);
          }}
          className="px-2 py-1 bg-bg border border-border rounded text-xs max-w-sm"
        >
          <option value="">Add a profile…</option>
          {addable.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
