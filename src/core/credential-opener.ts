/**
 * S1 (secrets encrypted at rest): the hook through which `getCredential()`
 * (request-context.ts) decrypts a saved credential at the moment it is read.
 * credential-store.ts, which owns the data keys, registers it. A module of
 * its own, with no import, so neither side depends on the other.
 *
 * The opener returns the value unchanged when it is not sealed, and
 * `undefined` when it cannot be opened (locked store: "reconnect needed").
 */
export type CredentialOpener = (
  tenantId: string | null,
  envKey: string,
  value: string
) => string | undefined;

let opener: CredentialOpener | null = null;

export function registerCredentialOpener(fn: CredentialOpener): void {
  opener = fn;
}

export function openCredential(tenantId: string | null, envKey: string, value: string) {
  return opener ? opener(tenantId, envKey, value) : value;
}
