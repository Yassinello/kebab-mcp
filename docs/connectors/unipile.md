# Unipile Connector

LinkedIn networking & prospection (invites, DMs, InMail, replies, profiles, search, posts) and personal WhatsApp (find chats, read, search, send to people or groups) via the [Unipile](https://www.unipile.com) hosted API.

**Status:** Shipped v0.17 (2026-05-18); spec v2 (WhatsApp send/search + LinkedIn networking + provider interface) in v0.22.
**Decision:** Chosen over Browserbase/LinkedAPI per [ADR 0001](../adr/0001-unipile-as-linkedin-whatsapp-write-provider.md); kept behind a provider interface per [ADR 0002](../adr/0002-messaging-provider-interface.md) ([spec](../specs/unipile-messaging-v2.md)).
**Cost:** 49 €/mo (palier 1, up to 10 accounts, all channels).

## Quick Start (60 seconds)

```bash
# 1. Get your DSN + token from https://dashboard.unipile.com
export UNIPILE_DSN="https://api41.unipile.com:17153"
export UNIPILE_TOKEN="<your-token>"

# 2. Connect a LinkedIn account in the Unipile dashboard (hosted wizard)
#    https://dashboard.unipile.com/accounts → "Add account" → LinkedIn

# 3. Bootstrap webhook subscriptions (idempotent)
npx tsx scripts/setup-unipile-webhooks.ts

# 4. Send a test invite
npx tsx --env-file=.env scripts/smoke-unipile.ts \
  get "https://linkedin.com/in/<your-test-target>"
```

If `get_relationship_status` returns `{degree: 1, connection_status: "FIRST_DEGREE"}` you're live.

## Tools (23)

Write tools enforce: **kill-switch check → halt-flag check → dedup → rate-limit → SDK call → audit log**. Read tools have no quota or kill-switch gate. Every write tool first returns a **preview** and does nothing until the user approves it: with `KEBAB_APPROVAL_MODE=link` (default) through a signed approval link (`/approve/<id>`, admin auth, 15 min, single use) and a second call with `preview_id`, which executes the stored, approved payload; with `KEBAB_APPROVAL_MODE=confirm` the spec-v2 tools (✋) act on `confirm: true` and the four historical LinkedIn writes send directly, as before. See `docs/SECURITY.md` → Trust model.

| Tool | Type | Description |
|---|---|---|
| `linkedin_send_connection` | WRITE | Send a connection request. Verify-after-write via 3-poll @ 2s/5s/10s. Dedup on `{tool, profile_url, note}` SHA-256. Cap default 25/day, 100/week. |
| `linkedin_get_relationship_status` | READ | Returns `{degree: 1\|2\|3\|null, connection_status}` for a profile URL. No quota. |
| `linkedin_send_message` | WRITE | 1st-degree DM only (refuses with `error_not_connected` otherwise). Attachments up to 15MB. Cap default 50/day. |
| `linkedin_send_inmail` | WRITE | Explicit (`allow_inmail: true` required). Returns `credits_used + credits_remaining` via balance bracketing. Cap default 15/day. Refuses if no Premium/Sales Nav. |
| `linkedin_engage` | WRITE | Super-tool: routes to `send_message` (1st), `send_connection` (2nd/3rd), or `send_inmail` (OON + opt-in). `dry_run: true` previews without sending. |
| `linkedin_list_pending` | READ | Lists pending sent invitations with `{invitation_id, recipient_profile_url, sent_at, age_days, has_note}`. Cursor pagination. Default limit 100, max 500. |
| `linkedin_list_inbox` | READ | Lists LinkedIn conversations (chats) with last-message preview + unread state. Cursor pagination. No quota. |
| `linkedin_read_messages` | READ | Reads messages from a LinkedIn chat by `chat_id`. No quota. |
| `whatsapp_list_inbox` | READ | Lists WhatsApp conversations with `conversation_type` (single/group/channel) + last-message preview. Cursor pagination. No quota. |
| `whatsapp_read_messages` | READ | Reads messages from a WhatsApp chat by `chat_id`. No quota. |
| `whatsapp_find_chat` | READ | Find a group / 1:1 chat (and contacts) by name fragment or phone number → `chat_id`. Accent/case-insensitive. |
| `whatsapp_search_messages` | READ | Keyword search over the last `since_days` (default 30) in one chat or the whole account. Scans ≤1000 messages (Unipile has no server-side search). |
| `whatsapp_send_message` ✋ | WRITE | Send to a `chat_id` (person or group) or a `phone` (international format, starts/reuses the 1:1 chat). Attachments ≤5 × 15 MB. Cap 100/day. |
| `linkedin_search_messages` | READ | Same keyword search on the LinkedIn inbox. |
| `linkedin_reply` ✋ | WRITE | Reply into any existing LinkedIn conversation by `chat_id` (DM, InMail reply, group). Shares the 50/day DM cap. |
| `linkedin_get_profile` | READ | Person (headline, location, degree, summary, positions…) or company page (industry, size, website…). |
| `linkedin_list_connections` | READ | 1st-degree connections, optional `query` filter on name + headline. |
| `linkedin_search` | READ | People / companies search by keywords, or replay a LinkedIn / Sales Navigator search URL. |
| `linkedin_list_posts` | READ | Recent posts of a person or company (post_id, text, counters, url). |
| `linkedin_react_post` ✋ | WRITE | Like / celebrate / support / love / insightful / funny. Cap 40/day shared with comments. |
| `linkedin_comment_post` ✋ | WRITE | Comment (≤1250 chars). |
| `linkedin_create_post` ✋ | WRITE | Publish a public text post. Cap 3/day. |
| `linkedin_cancel_invitation` ✋ | WRITE | Withdraw a pending invitation (`invitation_id` from `linkedin_list_pending`). Cap 30/day. |

Spec-v2 write envelope:

```json
{ "executed": false, "confirm_required": true,
  "preview": { "account_id": "…", "channel": "whatsapp",
               "to": { "chat_id": "…", "name": "Borderland 2027", "conversation_type": "group" },
               "text": "…" },
  "provider_ok": false, "verified": false, "dedup_hit": false,
  "next_step": "Show this preview to the user…" }
```

In `link` mode the preview has no `confirm_required`; it adds `approval_required: true`, `preview_id`, `approval_url` and `expires_at`. Approval errors: `error_approval_required` (confirm:true alone), `error_approval_pending` (with the link again), `error_approval_not_found` (unknown, rejected or expired), `error_approval_already_used`, `error_approval_tool_mismatch`, `error_attachments_mismatch`, `error_approval_unavailable` (no durable KV / signing secret). An executed approval adds `approval: {preview_id, executed_payload, ignored_arguments?}`.

After execution (`preview_id` approved, or `confirm: true` in `confirm` mode): `{executed: true, provider_ok, verified, audit_id, chat_id, message_id, …}`. Identical `(tool, target, text)` within 10 minutes returns `dedup_hit: true` without re-sending. Spec-v2 error codes: `error_chat_not_found`, `error_wrong_channel`, `error_chat_account_mismatch`, `error_read_only_chat`, `error_invalid_phone`, `error_no_account`, plus the shared ones below.

Tool envelope (write tools):

```json
{
  "provider_ok": true,
  "verified": true,
  "crm_sync": "pending",
  "dedup_hit": false,
  "audit_id": "550e8400-e29b-41d4-a716-446655440000",
  "invitation_id": "7424027849352978432"
}
```

**`verified` is strictly boolean** (no `"pending"` literal — see [ADR 0001](../adr/0001-unipile-as-linkedin-whatsapp-write-provider.md) Antoine Vercken incident). A 3-poll timeout returns `verified: false` + `error: "unverified_timeout"`.

## Environment Variables

### Required

| Var | Description |
|---|---|
| `UNIPILE_DSN` | Tenant API URL (e.g. `https://api41.unipile.com:17153`). Accepts both protocol-included and bare host:port. |
| `UNIPILE_TOKEN` | X-API-KEY header for all SDK requests. Rotate via dashboard. |

### Default account selection (multi-account tokens)

| Var | Description |
|---|---|
| `UNIPILE_LINKEDIN_ACCOUNT_ID` | Optional. The connected LinkedIn account that write/read tools act as **by default** when no explicit `account_id` is passed. Only needed when the token has ≥2 LinkedIn accounts. |
| `UNIPILE_WHATSAPP_ACCOUNT_ID` | Optional. Same idea for the WhatsApp inbox-read tools. |

Set these via the **/config → Connectors → Unipile → Default account** dropdown (which shows account *names*, not opaque ids) rather than by hand.

#### Account resolution precedence (D-72)

Every LinkedIn/WhatsApp tool resolves which account to act as in this order:

1. **Explicit `account_id` in the tool call** — always wins, skips the account-list lookup entirely. Use this to act from a *different* account ad-hoc (e.g. a colleague's account on a shared token).
2. **`UNIPILE_<TYPE>_ACCOUNT_ID` pinned default** — used **only after validating it still exists** in the live `account.getAll()` list. If the pinned account was removed or the token was swapped, the resolver falls through rather than firing into the void.
3. **Exactly one account of that type** — auto-selected silently.
4. **≥2 accounts and nothing usable pinned** — refuses with `error_account_id_required` + the list of available ids (safety net).

This is what makes a **shared token** (e.g. a team Brevo token wired to 5 LinkedIn accounts) safe: pin *your* account once and every call defaults to it, while colleagues' accounts are only ever reached by an explicit per-call `account_id`. The pinned default costs the same single `getAll()` the no-arg path already pays — no extra round-trip.

### Webhook ingress

| Var | Description |
|---|---|
| `UNIPILE_WEBHOOK_SECRET` | Shared secret for the `Unipile-Auth` static header check on inbound webhooks. Single global secret (Unipile sends one signature per webhook URL). |

### Rate-limit caps (env-overridable, generous defaults)

| Var | Default | Tool |
|---|---|---|
| `KEBAB_UNIPILE_LINKEDIN_DAILY_CONNECT_CAP` | 25 | linkedin_send_connection (daily) |
| `KEBAB_UNIPILE_LINKEDIN_WEEKLY_CONNECT_CAP` | 100 | linkedin_send_connection (weekly) |
| `KEBAB_UNIPILE_LINKEDIN_DAILY_DM_CAP` | 50 | linkedin_send_message |
| `KEBAB_UNIPILE_LINKEDIN_DAILY_INMAIL_CAP` | 15 | linkedin_send_inmail |
| `KEBAB_UNIPILE_WHATSAPP_DAILY_SEND_CAP` | 100 | whatsapp_send_message |
| `KEBAB_UNIPILE_LINKEDIN_DAILY_ENGAGEMENT_CAP` | 40 | linkedin_react_post + linkedin_comment_post |
| `KEBAB_UNIPILE_LINKEDIN_DAILY_POST_CAP` | 3 | linkedin_create_post |
| `KEBAB_UNIPILE_LINKEDIN_DAILY_WITHDRAW_CAP` | 30 | linkedin_cancel_invitation |

`linkedin_reply` counts against `KEBAB_UNIPILE_LINKEDIN_DAILY_DM_CAP`.

### Kill switches

| Var | Description |
|---|---|
| `KEBAB_UNIPILE_WRITES_DISABLED=true` | Halts ALL Unipile write tools (LinkedIn + WhatsApp). READS still allowed. |
| `KEBAB_UNIPILE_LINKEDIN_WRITES_DISABLED=true` | Halts all LinkedIn write tools. READS still allowed. Tools refuse with `error_writes_disabled`. |
| `LINKEDIN_TOOLS_DISABLED=true` | Legacy alias (same effect). |
| `KEBAB_UNIPILE_WHATSAPP_WRITES_DISABLED=true` | Halts `whatsapp_send_message`. |
| `KEBAB_MESSAGING_PROVIDER` | Provider adapter for the spec-v2 tools (default `unipile`; see ADR 0002 to add one). |
| `KEBAB_UNIPILE_RATELIMIT_FAIL_MODE=open` | Optional. Flips rate-limiter from fail-closed (default, safer) to fail-open. Only use if you're OK with silent over-sending when KV is down. |

## Rate Limits

**Defaults are deliberately conservative** vs LinkedIn's published limits (80-100 connects/day on paid accounts). Stay below the LinkedIn red-flag threshold.

- Daily windows reset at UTC midnight
- Weekly windows reset Monday 00:00 UTC
- Counters are per-account, per-tool — independent across LinkedIn accounts in the same tenant
- **Fail-closed by default**: if KV is unreachable, writes are blocked. Override with `KEBAB_UNIPILE_RATELIMIT_FAIL_MODE=open` (NOT recommended).
- When blocked, the tool returns `{blocked_by_rate_limit: true, daily_used, daily_limit, retry_after: "<ISO>"}` (never throws).

### WhatsApp webhook events

`message_received` events from WhatsApp accounts are acknowledged and dropped before any KV work: a personal WhatsApp with busy groups would otherwise write one idempotency key + one audit row per inbound message. Reply correlation (`last_replied_at`) is LinkedIn-only.

## Halt Flag (auto-suspend on account issues)

When the inbound `account.status` webhook reports an error state (`credentials_expired`, `restricted`, `disconnected`), the connector sets a halt flag in KV. All subsequent write tool calls refuse immediately with `error_account_halted` until the issue is resolved (status returns to `OK` → flag cleared automatically).

This is **per-account** (one tenant can have multiple Unipile accounts, only the halted ones are blocked).

The halt flag is **separate from the global kill switch**. The kill switch is operator-controlled (env var); the halt flag is webhook-driven (Unipile-reported).

## Webhook Setup

Phase 70 ships:
- `/api/unipile/webhook` route with dual-mode auth (HMAC + static header fallback per [70-CONTEXT D-52](../../.planning/phases/70-webhooks-whatsapp/70-CONTEXT.md))
- 24h KV idempotency via `event_id` to drop duplicates
- 3 INGRESS handlers updating internal connector state only (account.status → halt flag; new_relation → audit enrichment; new_message → last_replied_at). **No outbound CRM push** — that's the caller's job.

To subscribe Unipile to your endpoint:

```bash
# Local dev (use ngrok or similar tunnel)
npx tsx scripts/setup-unipile-webhooks.ts \
  --webhook-url "https://your-tunnel.ngrok.io/api/unipile/webhook"

# Production
npx tsx scripts/setup-unipile-webhooks.ts \
  --webhook-url "https://your-domain.com/api/unipile/webhook"
```

The script is idempotent — running twice is safe.

## Admin REST API (operator dashboards)

All routes require admin auth (`readAdminCookie()`).

### Cache invalidation

```http
DELETE /api/admin/unipile/cache/urn?profile_url=<url>
```
Manually evicts a URN cache entry (e.g., after a profile slug rename).

### Quota metrics

```http
GET /api/admin/metrics/unipile-quotas?account_id=<id>&tool=<send_connection|send_message|send_inmail>
```
Returns `{daily_used, daily_limit, weekly_used?, weekly_limit?, reset_at, percent_used}`.

```http
GET /api/admin/metrics/unipile-quotas/summary
```
Returns the matrix `[{account_id, tool, daily_used, daily_limit, percent_used}]` for all accounts × tools.

### Audit query

```http
GET /api/admin/audit/unipile?account_id=&since=&tool=&result=&limit=&cursor=
```
Paginated audit log query. All filters optional, ANDed. Default limit 50, max 200. Cursor format: base64 of last `audit_id` from previous page.

Example: find all rate-limit-blocked sends in the last day:
```
GET /api/admin/audit/unipile?result=error_rate_limit_kebab&since=2026-05-18T00:00:00Z
```

## Troubleshooting

### `error_unipile_5xx`
Unipile API returned a 5xx error. Check [Unipile status page](https://status.unipile.com) and retry after a few minutes. If persistent, escalate to Unipile support with the `audit_id` from the response.

### `error_not_connected`
You tried `linkedin_send_message` on a 2nd/3rd-degree profile. LinkedIn DMs require 1st-degree. Send a connection request first via `linkedin_send_connection`, or use `linkedin_engage` which routes automatically based on degree.

### `error_rate_limit_kebab`
You hit the Doggybrain-side rate limit (configured via `KEBAB_UNIPILE_*_CAP` env vars). Wait until `retry_after` (ISO timestamp). To increase the cap, set the appropriate env var and redeploy.

### `error_account_halted`
The Unipile webhook reported your LinkedIn account is in error state. Check your account in the Unipile dashboard. Once you reconnect, the next `account.status: OK` webhook will clear the halt flag automatically. To manually verify: `GET /api/admin/audit/unipile?result=error_account_halted&limit=5`.

### `error_writes_disabled`
The global kill switch is set. Unset `KEBAB_UNIPILE_LINKEDIN_WRITES_DISABLED` env var to re-enable writes.

### `error_inmail_requires_premium`
The connected LinkedIn account doesn't have Premium / Sales Navigator. InMail requires one of those tiers.

### `error_account_id_required`
Multiple LinkedIn accounts are connected to your Unipile token and no default is pinned. Two fixes:
- **Pin a default** (recommended): /config → Connectors → Unipile → **Default account** dropdown, or set `UNIPILE_LINKEDIN_ACCOUNT_ID`. Every call then defaults to that account. See [Account resolution precedence](#account-resolution-precedence-d-72).
- **Override per call**: pass `account_id` explicitly in the tool call (wins over any pinned default).

If you *did* pin a default and still see this error, the pinned id is no longer in the token's account list (account removed or token swapped) — re-pick from the dropdown.

### `error_no_linkedin_account`
No LinkedIn account is connected to your Unipile tenant. Add one in the Unipile dashboard.

### URL with query string returns `error_invalid_request` (UNI-25 fixed v0.17)
URLs like `linkedin.com/in/foo?originalSubdomain=fr` are now correctly normalized. If you see this error on a clean URL, file an issue.

### Dedup blocks a legitimate retry
The dedup hash is `SHA-256({tool, profile_url, note})`. Change 1 character in the note to bypass intentionally — there is no `dedup_key` override by design (D-06 — prevents silent re-spam).

### Webhook events not arriving
1. Verify the webhook is configured in Unipile: `GET https://api<n>.unipile.com:<port>/api/v1/webhooks` (with `X-API-KEY`)
2. Re-run `npx tsx scripts/setup-unipile-webhooks.ts`
3. Check route logs: `[CONNECTOR:unipile] webhook auth mode: static` should appear on each inbound POST
4. Note: `new_relation` events have **up to 8h delay** from accept (LinkedIn API quirk, not a bug)

## Multi-tenant Verification (Manual Smoke Test)

This procedure validates that 2 distinct tenants share the same Unipile account-key but maintain isolated counters, audit logs, and dedup state.

### Setup
- 2 admin sessions (`tenant_a`, `tenant_b`) authenticated against the same Doggybrain deployment
- 1 Unipile tenant key (`UNIPILE_DSN` + `UNIPILE_TOKEN`) shared
- 1 test target LinkedIn profile (someone you can spam-test, e.g. yourself or a sandbox account)

### Procedure
1. From `tenant_a`, call `linkedin_send_connection` on the test target. Expect `dedup_hit: false`, audit_id returned.
2. From `tenant_b`, call same target with same note. Expect `dedup_hit: false` (separate audit log per D-18).
3. From `tenant_a`: `GET /api/admin/metrics/unipile-quotas?account_id=<acc>&tool=send_connection`. Expect `daily_used: 1`.
4. From `tenant_b`: same request. Expect `daily_used: 1` (independent counter per D-18).
5. Set `KEBAB_UNIPILE_LINKEDIN_WRITES_DISABLED=true`. Both tenants get `error_writes_disabled` on next call (kill switch is global per D-86).
6. Unset the env var. Both tenants recover.

### Expected
- Counters: separate per tenant
- Audit logs: separate per tenant (tenant A cannot read tenant B's audit via `GET /api/admin/audit/unipile`)
- Kill switch: global (single env var affects all tenants)
- Halt flag: per-account (set by webhook for a specific Unipile `account_id`, not per-tenant)

## References

- [ADR 0001 — Unipile chosen over alternatives](../adr/0001-unipile-as-linkedin-whatsapp-write-provider.md)
- [Unipile pricing](https://www.unipile.com/pricing-api/)
- [Unipile API docs](https://developer.unipile.com/docs)
- [Unipile webhooks](https://developer.unipile.com/docs/webhooks-2)
- [Unipile provider limits](https://developer.unipile.com/docs/provider-limits-and-restrictions)
- [Unipile Node SDK source](https://github.com/unipile/unipile-node-sdk)
