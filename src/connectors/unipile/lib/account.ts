/**
 * Phase 69 / Plan 01 — shared D-20 LinkedIn account resolver.
 * Phase 72 — pinned-default extension (UNIPILE_<TYPE>_ACCOUNT_ID).
 *
 * Extracted from `tools/linkedin-send-connection.ts` (and its duplicate in
 * `linkedin-get-relationship-status.ts`) so the 4 phase-69 tools
 * (`linkedin_send_message`, `linkedin_send_inmail`, `linkedin_engage`,
 * `linkedin_list_pending`) + the retrofit of `linkedin_send_connection`
 * can all share one source of truth. PATTERNS.md flagged the looming
 * 4-way drift as the highest-leverage anti-drift extraction in phase 69;
 * shipping in Wave 1 unblocks Wave 2 plans to import this directly.
 *
 * D-20 behavior (LOCKED from phase 68):
 *   - explicit `args.account_id` → use silently (NO `account.getAll` call,
 *     no surprise side effects, no extra round-trip).
 *   - else `account.getAll()` → filter `type === "LINKEDIN"`:
 *     · 0 → `{ error: "error_no_linkedin_account" }`
 *     · 1 → `{ accountId }`                           (silent)
 *     · ≥2 → `{ error: "error_account_id_required",
 *               available_accounts: string[] }`
 *
 * D-72 (phase 72 — pinned default, inserted BETWEEN explicit-arg and the
 * count-based rules above): when no explicit `args.account_id` is given but
 * the operator pinned a default via `UNIPILE_<TYPE>_ACCOUNT_ID` env var
 * (e.g. `UNIPILE_LINKEDIN_ACCOUNT_ID`), the resolver uses it — but only
 * AFTER validating it still exists in the `account.getAll()` list for that
 * type. Rationale: a shared Unipile token (e.g. a team Brevo token wired to
 * 5 LinkedIn accounts) makes the ≥2 → `error_account_id_required` safety net
 * fire on every call; pinning the operator's own account fixes that without
 * forcing `account_id` on every tool invocation. The pinned value is a
 * VALIDATED default, NOT a silent override: if the account was removed or
 * the token swapped (pinned id no longer in the list) we fall through to the
 * normal count-based rules (1 → silent, ≥2 → `error_account_id_required`)
 * rather than firing an invite into the void. This costs the same single
 * `getAll()` the no-arg path already pays — no extra round-trip vs today.
 * Explicit `args.account_id` still wins first and still skips `getAll()`.
 *
 * The phase-68 tools (`linkedin-send-connection.ts`,
 * `linkedin-get-relationship-status.ts`) keep their LOCAL copies of this
 * function in THIS plan to avoid coupling Wave 1 with the existing tools'
 * test surface. Wave 2/3 plans (03/04/05/06) will switch them to import
 * from here — at that point the local copies are deleted.
 *
 * D-16 (transient handling): the `account.getAll()` call is wrapped in
 * `withRetry` so transient 429/5xx do not surface as `error_no_linkedin_account`.
 * A persistent failure throws the underlying `UnsuccessfulRequestError` to the
 * caller, which classifies it via `classifyUnipileError` as usual.
 *
 * D-89: env reads go through `getConfig()` (request-context aware,
 * tenant-scoped), NEVER `process.env`.
 */

import { getConfig } from "@/core/config-facade";
import { getCallerMeta } from "@/core/token-scope";
import { getMessagingProvider } from "../provider";

/** Connector id of the profile's account limit (`CallerMeta.accounts`). */
const CONNECTOR_ID = "unipile";

interface ResolveArgs {
  account_id?: string;
}

/**
 * Read the pinned-default account id for a Unipile account `type`.
 * Convention: `UNIPILE_LINKEDIN_ACCOUNT_ID`, `UNIPILE_WHATSAPP_ACCOUNT_ID`, …
 * Empty / unset → undefined (caller falls through to count-based rules).
 */
function pinnedAccountIdFor(type: string): string | undefined {
  // Reading config must never break account resolution. A pinned default is a
  // convenience, not a correctness requirement — if the config read throws for
  // any reason, behave as if nothing was pinned and fall through to the
  // count-based rules. (Also keeps the resolver decoupled from the request-
  // context wiring that some unit tests partially mock.)
  let raw: string | undefined;
  try {
    raw = getConfig(`UNIPILE_${type}_ACCOUNT_ID`);
  } catch {
    return undefined;
  }
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Shared resolver core. `errorNoAccount` is the type-specific "zero accounts"
 * enum literal so the LinkedIn surface can keep its locked
 * `error_no_linkedin_account` value while the provider-agnostic surface uses
 * `error_no_account`.
 */
type ForTypeResolution<E extends string> =
  | { accountId: string }
  | { error: E }
  | { error: "error_account_id_required"; available_accounts: string[] }
  | { error: "error_account_not_allowed"; available_accounts: string[] };

async function resolveForType<E extends string>(
  type: string,
  args: ResolveArgs,
  errorNoAccount: E
): Promise<ForTypeResolution<E>> {
  const allowed = getCallerMeta()?.accounts?.[CONNECTOR_ID] ?? null;
  if (allowed === null) return resolveUnrestricted(type, args, errorNoAccount);
  // Profiles v3 (spec §3): the caller's profile allows only some accounts
  // (Unipile account ids). An explicit account_id must be one of them;
  // without one, the resolved account (pinned default or the only one)
  // must be, else the first allowed account of this type.
  if (args.account_id) {
    return allowed.includes(args.account_id)
      ? { accountId: args.account_id }
      : { error: "error_account_not_allowed", available_accounts: [...allowed] };
  }
  const resolved = await resolveUnrestricted(type, args, errorNoAccount);
  if ("accountId" in resolved && allowed.includes(resolved.accountId)) return resolved;
  if ("error" in resolved && resolved.error === errorNoAccount) return resolved;
  const accounts = await getMessagingProvider().listAccounts();
  const ofType = new Set(accounts.filter((a) => a.type === type).map((a) => a.id));
  const permitted = allowed.filter((id) => ofType.has(id));
  if (permitted[0]) return { accountId: permitted[0] };
  return { error: "error_account_not_allowed", available_accounts: permitted };
}

/** The D-20 + D-72 resolution, before the profile's account limit. */
async function resolveUnrestricted<E extends string>(
  type: string,
  args: ResolveArgs,
  errorNoAccount: E
): Promise<ForTypeResolution<E>> {
  // Step 1 (LOCKED D-20): explicit account_id wins, no getAll round-trip.
  if (args.account_id) return { accountId: args.account_id };

  // ADR 0002: account enumeration goes through the provider (which applies
  // withRetry on transient 429/5xx — D-16 unchanged).
  const accounts = await getMessagingProvider().listAccounts();
  const matching = accounts.filter((a) => a.type === type).map((a) => a.id);

  if (matching.length === 0) return { error: errorNoAccount };

  // Step 2 (D-72): pinned default, validated against the live list.
  const pinned = pinnedAccountIdFor(type);
  if (pinned && matching.includes(pinned)) return { accountId: pinned };
  // pinned set but absent (account removed / token swapped) → fall through to
  // the count-based rules below rather than using a stale id.

  // Step 3 (LOCKED D-20): exactly one → silent.
  if (matching.length === 1) return { accountId: matching[0]! };

  // Step 4 (LOCKED D-20): ≥2 and nothing usable pinned → safety net.
  return { error: "error_account_id_required", available_accounts: matching };
}

export type AccountResolution =
  | { accountId: string }
  | { error: "error_no_linkedin_account" }
  | { error: "error_account_id_required"; available_accounts: string[] }
  /** Profiles v3: the caller's profile does not allow the account (allowed ids listed). */
  | { error: "error_account_not_allowed"; available_accounts: string[] };

export async function resolveAccountId(args: ResolveArgs): Promise<AccountResolution> {
  return resolveForType("LINKEDIN", args, "error_no_linkedin_account");
}

export type ProviderAccountResolution =
  | { accountId: string }
  | { error: "error_no_account" }
  | { error: "error_account_id_required"; available_accounts: string[] }
  /** Profiles v3: the caller's profile does not allow the account (allowed ids listed). */
  | { error: "error_account_not_allowed"; available_accounts: string[] };

/**
 * Provider-agnostic counterpart to `resolveAccountId`. Resolves the single
 * connected account of a given Unipile `type` (e.g. "WHATSAPP", "LINKEDIN").
 * Same D-20 + D-72 semantics — explicit account_id wins silently; otherwise a
 * validated `UNIPILE_<TYPE>_ACCOUNT_ID` pinned default; otherwise 0 →
 * error_no_account, 1 → silent, ≥2 → error_account_id_required. Kept separate
 * from `resolveAccountId` so the LinkedIn tools' locked
 * `error_no_linkedin_account` enum is untouched.
 */
export async function resolveAccountIdForType(
  type: string,
  args: ResolveArgs
): Promise<ProviderAccountResolution> {
  return resolveForType(type, args, "error_no_account");
}

/**
 * Profiles v3 (spec §3) — the Unipile accounts the caller's profile allows,
 * or null when it sets no limit.
 */
export function allowedUnipileAccounts(): readonly string[] | null {
  return getCallerMeta()?.accounts?.[CONNECTOR_ID] ?? null;
}

/** Why a chat cannot be used under the caller's account limit. */
export interface ChatAccountRefusal {
  error: "error_chat_not_found" | "error_account_not_allowed";
  detail: string;
  available_accounts?: string[];
}

/**
 * Profiles v3 (spec §3) — a tool that reads or acts by `chat_id` must not
 * reach a chat of an account the caller's profile does not allow: the chat
 * id alone names a conversation of ANY connected account. With a limit,
 * the chat is fetched and refused unless its owning account is allowed (a
 * chat whose account the vendor does not report is refused too — fail
 * closed). Without a limit: null, and no extra call.
 */
export async function chatAccountRefusal(chatId: string): Promise<ChatAccountRefusal | null> {
  const allowed = allowedUnipileAccounts();
  if (allowed === null) return null;
  const chat = await getMessagingProvider().getChat(chatId);
  if (!chat) return { error: "error_chat_not_found", detail: `No chat ${chatId}.` };
  if (chat.accountId !== null && allowed.includes(chat.accountId)) return null;
  return {
    error: "error_account_not_allowed",
    detail: `Chat ${chatId} belongs to an account this client's profile does not allow.`,
    available_accounts: [...allowed],
  };
}
