/**
 * Contract (UX 2026-12): every API route that resolves the vault
 * (`@/connectors/vault/lib/select`) runs the credentials step.
 *
 * The vault's storage is resolved from a GitHub repository saved in
 * Connectors → Memory Vault (the credential store) and from the storage
 * picked in Memory → Storage — both only loaded by `hydrateCredentialsStep`.
 * A route without it silently reads the empty KV default: Memory → Notes
 * said "Nothing saved yet" on a GitHub vault of 472 notes.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

function routes(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) routes(full, out);
    else if (entry === "route.ts") out.push(full);
  }
  return out;
}

describe("vault routes hydrate credentials", () => {
  it("every route importing the vault selector runs hydrateCredentialsStep", () => {
    const root = process.cwd();
    const offenders = routes(join(root, "app/api"))
      .filter((f) => {
        const src = readFileSync(f, "utf8");
        return (
          src.includes('from "@/connectors/vault/lib/select"') &&
          !src.includes("hydrateCredentialsStep")
        );
      })
      .map((f) => relative(root, f).split(sep).join("/"));
    expect(offenders).toEqual([]);
  });
});
