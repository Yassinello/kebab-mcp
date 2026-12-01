/**
 * REL-01 (2026-11 audit): process-wide caches of tenant-owned data must be
 * keyed by tenant. A single global slot served tenant A's skills / API
 * tools / custom tools to tenant B on a warm lambda.
 */
import { createHash } from "node:crypto";
import { getCurrentTenantId } from "./request-context";

const ROOT = "__root__";

export class TenantCache<T> {
  private readonly slots = new Map<string, T>();

  private key(): string {
    return getCurrentTenantId() ?? ROOT;
  }

  get(): T | undefined {
    return this.slots.get(this.key());
  }

  set(value: T): void {
    this.slots.set(this.key(), value);
  }

  delete(): void {
    this.slots.delete(this.key());
  }

  clear(): void {
    this.slots.clear();
  }
}

// ── Keyed caches (F-2 / priority 9, 2026-11 audit) ─────────────────────
//
// A module-level cache keyed by an account name ("default") or holding one
// client object hands tenant A's token, SDK client or storage backend to
// tenant B on a warm instance. Such a cache keys its entries by the current
// tenant AND the account, plus a fingerprint of the credentials it was
// built from, so a changed key never serves an object built with the old
// one.

const SEP = "\u0000";

/** The current tenant ("" for the root namespace). */
function tenantPart(): string {
  return getCurrentTenantId() ?? "";
}

/** A cache key for the current tenant and these parts (account, folder…). */
export function tenantCacheKey(...parts: string[]): string {
  return [tenantPart(), ...parts].join(SEP);
}

/** A short, non-reversible fingerprint of credentials (never the values). */
export function credentialFingerprint(...values: (string | null | undefined)[]): string {
  return createHash("sha256")
    .update(values.map((v) => v ?? "").join(SEP))
    .digest("hex")
    .slice(0, 16);
}

/**
 * A bounded map keyed by tenant + parts. When full, it is emptied (entries
 * are cheap to rebuild; no eviction order to get wrong).
 */
export class TenantKeyedCache<T> {
  private readonly map = new Map<string, T>();
  constructor(private readonly max = 64) {}

  get(parts: string[]): T | undefined {
    return this.map.get(tenantCacheKey(...parts));
  }

  set(parts: string[], value: T): void {
    const key = tenantCacheKey(...parts);
    if (!this.map.has(key) && this.map.size >= this.max) this.map.clear();
    this.map.set(key, value);
  }

  getOrCreate(parts: string[], make: () => T): T {
    const hit = this.get(parts);
    if (hit !== undefined) return hit;
    const value = make();
    this.set(parts, value);
    return value;
  }

  /** Drop the current tenant's entries whose parts start with `prefix`. */
  deleteWhere(prefix: string[]): void {
    const head = tenantCacheKey(...prefix);
    for (const key of [...this.map.keys()]) {
      if (key === head || key.startsWith(head + SEP)) this.map.delete(key);
    }
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}
