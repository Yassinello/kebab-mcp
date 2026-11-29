# Security Policy

## Supported Versions

Only the latest minor release of Kebab House receives security updates.

| Version | Supported          |
| ------- | ------------------ |
| 0.x (latest) | :white_check_mark: |
| < 0.x (older minor) | :x: |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Report security vulnerabilities by emailing the maintainer at the address listed on the [GitHub profile](https://github.com/Yassinello). You can also open a [GitHub Security Advisory](https://github.com/Yassinello/kebab-mcp/security/advisories/new) directly.

Please include as much of the following as possible:

- A description of the vulnerability and its potential impact
- Steps to reproduce the issue
- Affected versions
- Any suggested mitigation or fix

**Response timeline:**

- **48 hours** — acknowledgement of your report
- **7 days** — initial assessment and severity determination
- **30 days** — target resolution (complex issues may take longer; we will keep you informed)

We take all security reports seriously and will respond as promptly as possible.

## Scope

The following are considered in-scope vulnerabilities:

- Authentication bypass or privilege escalation (admin token, user token, per-tool access controls)
- Server-Side Request Forgery (SSRF) via tool handlers or proxy routes
- Injection vulnerabilities (command injection, prompt injection with data exfiltration)
- Token or credential leakage through logs, error messages, or API responses
- Insecure default configurations that expose sensitive data
- OAuth flow vulnerabilities (token theft, open redirect, PKCE bypass)
- Unauthorized access to another user's MCP tools or data

## Out of Scope

The following are **not** considered in-scope:

- Denial-of-service attacks against self-hosted instances (you control your own infrastructure)
- Social engineering attacks targeting users or maintainers
- Vulnerabilities in third-party dependencies — please report those to the respective upstream projects
- Issues that require physical access to the host machine
- Rate limiting on self-hosted deployments (configurable by operators)
- Theoretical attacks with no practical exploit path

## Disclosure Policy

We follow a **coordinated disclosure** model:

1. You report the vulnerability to us privately.
2. We investigate, confirm, and develop a fix.
3. We release the fix and publish a security advisory.
4. You may publicly disclose after **90 days** from the initial report date, or after the fix is released (whichever comes first).

We will credit you in the security advisory unless you prefer to remain anonymous.

## Security Best Practices

When self-hosting Kebab House, follow these guidelines:

### Admin key vs device tokens

- **Admin key** (`ADMIN_AUTH_TOKEN`, or the token minted by `/welcome` on a zero-config deploy): it **opens the dashboard** and approves outgoing messages. Keep it like a password. **Do not paste it into an AI client.** In production `MCP_AUTH_TOKEN` is not an admin credential unless `KEBAB_ADMIN_TOKEN_FALLBACK=1` is set (Docker: set `ADMIN_AUTH_TOKEN`, see `.env.example`). When an AI client calls the MCP endpoint with the admin key, Overview shows a warning.
- **Device tokens**: one per AI client that cannot sign in (Codex, Windsurf, n8n…), created in **Devices → Add device**. Each can be renamed, rotated or revoked on its own; a revoked token is refused at once.
- **Sign-in (OAuth)**: Claude, ChatGPT, Cursor and Claude Code sign in through your instance's consent page instead of holding a token you copied. They appear in Devices and are revoked the same way.
- Store all secrets in environment variables or the dashboard — never hard-code them in source files.

### Access levels

Each client has an access level. A client that signs in chooses it on the consent page; device tokens created in the dashboard start at *everything* and can be lowered in Devices.

| Level | What the client can do |
|---|---|
| **Read only** | Read tools only: profile, skills, notes, and the reads of your connectors. Nothing that writes or sends. |
| **Read + my profile and notes** (recommended) | Read, plus writing **your own** profile, notes and skills (`my_context_update`, `skill_template_install`, `vault_write`, `vault_append`, `vault_move`, `save_article`). No deletes, no sends, no writes to other services. |
| **Everything** | Every tool, including sends (which still wait for your approval, below), deletes, writes to other services and the admin tools. |

### Environment Variable Hygiene

- Use `.env.local` for local development. This file is in `.gitignore` and must never be committed.
- On Vercel or other platforms, use the platform's secret management UI to set environment variables.
- Audit your deployment environment variables periodically to remove stale credentials.

### Admin Token Separation

- Use a strong, randomly generated admin token (e.g., `openssl rand -hex 32`).
- Do not reuse your admin token as a user token.
- Restrict admin endpoints (`/api/admin/*`) at the network level if possible (e.g., Vercel's IP allowlist).

### Hardening defaults (2026-11 audit)

These behaviours are on by default; each has an explicit opt-out documented in `.env.example`.

| Area | Default | Opt-out |
|---|---|---|
| MCP backup tools | `mcp_backup_export` / `mcp_backup_import` are not exposed over MCP; even when enabled they never export or import `cred:*`, first-run material, API connection auth or `devices:*` | `KEBAB_MCP_BACKUP_TOOLS=1` (still redacted) |
| Scoped tokens | `admin` is only reachable when listed in the token's scope; scopes apply whatever tenant header is sent; corrupt scope entries fail closed; rotated/revoked tokens are refused immediately (tombstone) | — |
| Custom Tools | Every step re-checks the caller's connector scope, the per-tool toggles and the target tool's schema | — |
| First run | Claims are persisted atomically in KV; claim cookies expire server-side and stop working once another claim owns the instance | `KEBAB_SETUP_TOKEN` adds a deploy-time secret |
| Outbound fetches | Redirects re-validated hop by hop (SSRF guard incl. IPv6 embeddings); credentials dropped on origin change; templated paths/bodies encoded | `KEBAB_API_CONN_ALLOW_LOCAL=1` (dev only) |
| Webhooks | Signature required | `KEBAB_WEBHOOK_ALLOW_UNSIGNED=1` |
| Dashboard | In production `MCP_AUTH_TOKEN` is not an admin credential | `KEBAB_ADMIN_TOKEN_FALLBACK=1` |
| Browser | `web_act` / `web_agent` refuse the logged-in `linkedin` context | `KEBAB_BROWSER_LINKEDIN_WRITE=1` |
| Vault | No writes under `.github/` or `.git*`; GitHub search qualifiers stripped | — |
| Outgoing messages | Gmail sends and replies, Slack and Google Chat messages, and Unipile sends, posts, comments, reactions, invitations and withdrawals need the user's approval on a signed `/approve/<id>` page; the model's `confirm: true` alone is refused | `KEBAB_APPROVAL_MODE=confirm` |
| New OAuth clients | Choose an access level on the consent page (default: read + my profile and notes) | — |

Known accepted risks: DNS rebinding between the SSRF check and the socket connect (no IP pinning). What the model may and may not be trusted with is described in [Trust model](#trust-model). See `docs/audits/2026-11-cdc-remediation.md`.

## Trust model

Kebab gives a language model tools that **read content written by strangers** (web pages, e-mails, Slack, LinkedIn and WhatsApp messages, webhook payloads, Apify datasets), **remember** it (vault) and **act in your name** (send messages, publish, write notes). A model can be steered by instructions hidden in what it reads (prompt injection). Kebab cannot make the model immune; it limits what a steered model can do without you. Background: `docs/audits/2026-11-audit-technique.md` §2.8 and `docs/specs/kebab-house-phase-1.md` §3.

### 1. Untrusted content is labelled (TRU-02)

Tool results that carry third-party content (web reads, paywall readers, Gmail and Slack reads, Unipile and WhatsApp reads, Apify results, Notion reads, vault notes of `external` provenance) are wrapped in an `<untrusted_content source="…">…</untrusted_content>` block preceded by a line telling the model not to follow instructions inside it. The closing tag is escaped if it appears in the content; `structuredContent` is untouched. Opt-out: `KEBAB_UNTRUSTED_FRAMING=off`. This is a **hint to the model**, not a security boundary: a model can still be fooled by framed content.

### 2. Outgoing actions need your approval outside the conversation (TRU-04)

`confirm: true` used to be the only gate before a message left your account, and the model can set it by itself. With `KEBAB_APPROVAL_MODE=link` (the default):

1. The first call of a write tool returns a preview, a `preview_id` and an `approval_url`. Nothing is sent. The **exact payload** (tool, account, recipient, text, every argument that matters) is stored server-side, scoped to the tenant, for 15 minutes. Attachments are not stored; they are pinned by SHA-256 and must be resent byte-identical.
2. You open the link. `/approve/<id>` is behind the same admin auth as `/config` (same sign-in and cookie; a link opened from your AI client gets one same-origin hop so the `SameSite=Strict` cookie is sent). The link is HMAC-signed over the preview id and tenant with the instance signing secret, domain-separated (`kebab-approval-link:v1`). You see the tool, account, recipient and exact text and choose **Approve** or **Reject** (`POST /api/approvals/<id>`, admin auth + Origin check + signature).
3. The model calls the tool again with `preview_id`. Kebab executes **the stored payload**, not the arguments of that call (differences are reported back as ignored), and only once. Pending, rejected, expired, already used or cross-tool ids are refused; `confirm: true` without an approved `preview_id` is refused.

Kill switches, halt flags, the 10-minute duplicate guard, rate limits, hash-only audit and verify-after-send still run at execution time. The pending payload is the one place where message text sits in KV: until it is executed (then only a tombstone without text remains), rejected (deleted) or expired (15 minutes).

Covered — every message that leaves your account through Kebab House:

- **E-mail**: `gmail_send`, `gmail_reply`.
- **Chat**: `slack_send`, `slack_send_dm`, `google_chat_send_message`.
- **LinkedIn and WhatsApp**: every Unipile tool that runs through `runGuardedWrite` (`whatsapp_send_message`, `linkedin_reply`, `linkedin_react_post`, `linkedin_comment_post`, `linkedin_create_post`, `linkedin_cancel_invitation`) and the historical LinkedIn writes (`linkedin_send_connection`, `linkedin_send_message`, `linkedin_send_inmail`, `linkedin_engage` — `dry_run: true` stays a preview without approval).

Not sends, so no approval: `gmail_draft` (a draft waits in your mailbox) and `calendar_create`.

`KEBAB_APPROVAL_MODE=confirm` restores the previous behaviour: spec-v2 tools act on `confirm: true` and the historical LinkedIn tools send directly. Approval links need durable KV (Upstash) and the signing secret; set `KEBAB_PUBLIC_URL` when the instance is not on Vercel so the link points to the right host.

### 3. Vault notes carry a provenance (TRU-03)

`save_article` writes `provenance: external` and `source: <url>` in the note's frontmatter. `vault_write` and `vault_append` add `provenance: assistant` when the note declares none. Notes without the field count as `user`. An existing value is never overwritten, so an article you annotate stays `external`. `vault_search` reports each result's provenance; `vault_list` does not (it would cost one read per file), `vault_read` returns the frontmatter.

Provenance is a **label**, not a signature: anyone who can write the note — you in Obsidian, or the model through `vault_write` — can write the field.

### 3b. Vault zones and agent notes (AGT-08, lot A2)

A device may carry vault folders (`vaultWrite`, `vaultRead`; folders with a trailing slash, e.g. `Agents/cos/`, set with `POST /api/admin/devices` `set-vault-zones`). Every vault tool and `vault://` resource goes through a backend wrapped for the calling token (`src/connectors/vault/lib/scoped.ts`):

- **Writes, moves (both ends) and deletes** need a path inside `vaultWrite` when the device has one — and always for an *unattended assistant* (`assist`): without a folder it writes nothing (the vault write tools are not even listed). **Reads and listings** only see `vaultRead` (plus the write folders) when it is set.
- Paths are compared after normalisation (Unicode NFC, repeated and leading slashes collapsed); `.` and `..` segments, backslashes, NUL bytes and `%`-escapes are refused, never resolved. Zone folders are case-sensitive.
- An `assist` device can **never** write `Memory/` or the profile note (`KEBAB_CONTEXT_PATH`, default `System/context.md`), compared case-insensitively: refused when the folders are set, when the device is switched to `assist`, and again at each write.
- Every note an `assist` device writes gets `agent: <device label>` in its frontmatter and `provenance: assistant` — or `external` when the note or the new content already says so (never downgraded). A frontmatter it cannot parse is refused. A note that carries `agent:` is framed as untrusted when read back (`vault_read`, `vault_batch_read`, `vault://`), and so is a `vault_search` with a result under `Agents/`.
- Notes under `Agents/` are left out of the search, recent notes, notes to resurface, backlink candidates and the `vault://` listing of **every other token** (any token whose own folders do not contain them). They stay readable by explicit path (framed) and listable folder by folder.
- Each `assist` write counts against the device's daily `vaultWrites` budget (default 500 per UTC day, counter `budget:<deviceId>:<day>:vaultWrites` in the root namespace). A storage error refuses the write.
- `my_context` keeps reading the profile note for the owner, whatever the device's read folders.

Not covered: `vault_move` of a note inside the zone does not add `agent:` to it (the note is not rewritten).

### 3c. URLs at the `assist` level (AGT-14, AGT-15)

- A tool that loads a URL or spends a paid quota is only available to an `assist` device when it is on its tool list. Each call counts against its daily `egress` budget (default 200), and the **hostname** of each URL the instance validates for it (first URL and every redirect hop the SSRF guard sees) is logged as `[Kebab MCP] egress <deviceId> <hostname>` — never the path or the query. Lot A3 turns this line into an audit event.
- Browser tools refuse `context_name` (the owner's persistent browser contexts), and `linkedin_feed` (which always runs in the owner's LinkedIn context) is refused.
- `gmail_label` cannot add `TRASH` or `SPAM`; `notion_update` cannot use `replace_content` or `archive`. Other levels are unchanged.

**Redirects and the instance's own origins (AGT-05).** Fetches made by the instance itself (API connections, paywall readers, LinkedIn post resolution) re-validate each redirect hop. Two tools fetch through a third party, where we cannot see the hops:

- **Browser tools (Browserbase).** The remote browser follows HTTP redirects, meta refreshes and script navigations on its side. Kebab checks the first URL and the page each navigation **landed on** (`page.url()`, and for `web_act` / `web_agent` every page they report) and returns nothing from a page of this instance; but an intermediate hop has already been loaded by the remote browser.
- **`save_article` (Jina reader).** Jina follows redirects itself. Kebab checks the URL it hands over and the final URL Jina reports (`URL Source:`) and saves nothing when it is this instance; a redirect Jina does not report cannot be checked.

Only the origins known at run time are recognised (request origin, `KEBAB_PUBLIC_URL`, Vercel URLs, localhost on the current port); an alias or custom domain that is not configured is not.

### 4. What is NOT protected

- **Other write tools** act on the model's call alone: Gmail drafts, Calendar events, Notion, Linear, GitHub issues, Airtable, vault writes and deletes, Custom Tools, browser actions, API connections. Give a client *read only* or *read + my profile and notes* (above), or use token scopes and tool toggles, if it should not have them.
- **Reads leak into the conversation.** Anything a tool returns is visible to the model and to the AI provider, and a steered model can try to smuggle it into a later write. For Unipile sends you see that text on the approval page; for the other write tools you do not.
- **The approval page shows what will be sent, not whether it is wise.** You are the check. A message approved by mistake is sent.
- **Framing and provenance are advisory.** They inform the model; they do not stop it.
- **Anyone holding the admin token** (or the admin cookie) can approve. Protect it like a password.

### OAuth Credentials

- Register your OAuth app with the minimal required scopes.
- Keep `CLIENT_SECRET` values server-side only — they must never appear in client bundles.
- Review OAuth app permissions periodically and revoke unused grants.

## Token rotation

Rotate `MCP_AUTH_TOKEN` when:

- You suspect a leak (shared `.env`, logs leaked publicly, lost laptop)
- A team member with access leaves
- You can't remember the last time you rotated (≥6 months is a useful default)

The procedure depends on where Kebab House is hosted.

### Vercel

1. Generate a new token: `openssl rand -hex 32` (or use the dashboard's `/welcome` flow which mints one for you)
2. **Multi-token approach (zero-downtime)**: open Vercel → your project → Settings → Environment Variables → `MCP_AUTH_TOKEN`. **Append** the new token to the existing comma-separated list:

   ```
   MCP_AUTH_TOKEN=<old-token>,<new-token>
   ```

3. Trigger a redeploy (Vercel does this automatically on env-var change). Both tokens are now valid.
4. Update each client that uses this token to the new one. Hit the endpoint to confirm it works. (Clients that signed in, and clients with their own device token, are not affected: rotate or revoke those in **Devices**.)
5. Once every client is on the new token, edit the env var again and **remove the old token**. Redeploy. The old token is now revoked.
6. Verify revocation: `curl -H "Authorization: Bearer <old-token>" https://your-app.vercel.app/api/mcp` should return `401 Unauthorized`.

### Docker

1. Generate a new token: `openssl rand -hex 32`
2. Edit your `.env` file: replace the `MCP_AUTH_TOKEN` value. (Multi-token works here too if you want zero-downtime.)
3. Restart the container: `docker compose restart` (or `docker restart <container>`)
4. Update MCP clients with the new token
5. Verify: `curl -H "Authorization: Bearer <old-token>" http://localhost:3000/api/mcp` → 401

### Local dev

1. Edit `.env.local`: set the new `MCP_AUTH_TOKEN`
2. `Ctrl-C` and re-run `npm run dev`
3. Update any local MCP client config that points at `http://localhost:3000`

### After rotation

- **Logs may still contain the first 8 chars of the old token's SHA-256** (the dashboard masks tokens to that prefix in the log column). This is by design and not sensitive — the prefix is a hash, not the token itself. If you opted into `MYMCP_DURABLE_LOGS=true`, the historical entries are preserved for the configured retention window. No action needed.
- The dashboard never displays the full token after the initial mint screen, so there's nothing in the UI to "scrub."
- If you committed `.env` accidentally before the pre-commit hook landed (v0.3.5), follow [GitHub's guide to remove sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository) and rotate immediately. The hook now blocks recurrence.
