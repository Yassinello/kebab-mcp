# Security Policy

## Supported Versions

Only the latest minor release of Doggybrain receives security updates.

| Version             | Supported          |
| ------------------- | ------------------ |
| 0.x (latest)        | :white_check_mark: |
| < 0.x (older minor) | :x:                |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Report security vulnerabilities by emailing the maintainer at the address listed on the [GitHub profile](https://github.com/Yassinello). You can also open a [GitHub Security Advisory](https://github.com/Yassinello/doggybrain/security/advisories/new) directly.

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

When self-hosting Doggybrain, follow these guidelines:

### Admin key vs device tokens

- **Admin key** (`ADMIN_AUTH_TOKEN`, or the token minted by `/welcome` on a zero-config deploy): it **opens the dashboard** and approves outgoing messages. Keep it like a password. **Do not paste it into an AI client.** In production `MCP_AUTH_TOKEN` is not an admin credential unless `KEBAB_ADMIN_TOKEN_FALLBACK=1` is set, and then only its main key (the first token that is not a `kbm_` key) opens the dashboard; the other tokens of the list are device keys (Docker: set `ADMIN_AUTH_TOKEN`, see `.env.example`). When an AI client calls the MCP endpoint with the admin key, Overview shows a warning.
- **Device tokens**: one per AI client that cannot sign in (Codex, Windsurf, n8n…), created in **AI clients → Connect an AI client**. Each can be renamed, rotated or revoked on its own; a revoked token is refused at once. A rotation never writes `MCP_AUTH_TOKEN` (the new key is held in KV), and a device token never opens the dashboard.
- **Sign-in (OAuth)**: Claude, ChatGPT, Cursor and Claude Code sign in through your instance's consent page instead of holding a token you copied. They appear in Devices and are revoked the same way.
- Store all secrets in environment variables or the dashboard — never hard-code them in source files.

<a id="access-levels"></a>

### Profiles, modes and tool rules

Each AI client uses a **profile** (profiles v3), and each profile starts from one of four modes, the four leash lengths of the dashboard: **Acts directly** (Lead dog), **Asks first** (Short leash), **Notes only** (Retriever) and **Read only** (Watchdog). The API and the code call them `full`, `assist`, `memory` and `read`. A client that signs in gets the profile you pick on the consent page; a key created in _AI clients → Connect a client_ gets the profile you pick there. A client that is not on a profile yet keeps its own settings (_Custom settings_).

| Mode                       | What the client can do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Read only**              | Read tools only: profile, skills, notes, and the reads of your connectors. Nothing that writes or sends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Notes only** (`memory`)  | Read, plus writing **your own** profile, notes and skills (`my_context_update`, `skill_template_install`, `vault_write`, `vault_append`, `vault_move`, `save_article`). No deletes, no sends, no writes to other services.                                                                                                                                                                                                                                                                                                                                                                        |
| **Asks first** (`assist`)  | For an agent that runs without you watching (a "chief of staff"). Reads; every message to someone else (mail, chat, calendar invitations, GitHub and Linear issues) **only after your approval** in the browser; notes only in its own folder (`Agents/<name>/`); profile and skills only as **proposals** you accept; tools that load a URL or change another app only when you put them on its tool list; never anything that deletes or acts without limits. Daily budgets, a per-request rate limit and an audit trail apply. See [3d](#3d-asks-first-clients-approval-budgets-audit-lot-a3). |
| **Acts directly** (`full`) | Every tool, including sends (which still wait for your approval, below), deletes, writes to other services and the admin tools.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

**Effects.** Every tool that changes something declares one effect, and the access gate (`src/core/tool-access.ts`) decides from it: `memory` (writes part of your brain: profile, notes, skills), `outbound` (reaches another person, or changes what others see), `external` (changes a third-party workspace without notifying anyone: drafts, Notion pages, Airtable rows), `open` (unbounded or irreversible: deletes, browser actions, Composio, Apify actors, API connections that are not `GET`). Separately, `egress` marks a tool that loads a URL chosen by the model or spends a paid quota. A destructive tool without a declared effect is treated as `open`, and a contract test fails the build.

**Tool rules.** The mode sets every tool at once; the profile can then give each tool (or each group of tools of an app) one of three rules: **Always allow** (it runs when the AI calls it), **Needs approval** (nothing runs: the exact request waits in your **Inbox**, and only what you approved runs, once) or **Blocked** (the AI does not even see the tool). A lock marks the rules a mode does not allow (see the hard limits in [3e](#3e-profiles-profiles-v3)). Every call shows in **Activity**.

An admin key (one that opens the dashboard) can never use an Asks first profile, and the Doggybrain settings tool (`kebab_config`) can never propose that mode: only you set it, in Profiles, AI clients or on the consent page.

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

| Area              | Default                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Opt-out                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| MCP backup tools  | `mcp_backup_export` / `mcp_backup_import` are not exposed over MCP; even when enabled they never export or import `cred:*`, first-run material, API connection auth or `devices:*`                                                                                                                                                                                                                                                                                                                          | `KEBAB_MCP_BACKUP_TOOLS=1` (still redacted)                                                         |
| Scoped tokens     | `admin` is only reachable when listed in the token's scope; scopes apply whatever tenant header is sent; corrupt scope entries fail closed; rotated/revoked tokens are refused immediately (tombstone)                                                                                                                                                                                                                                                                                                      | —                                                                                                   |
| Custom Tools      | Every step re-checks the caller's connector scope, the per-tool toggles and the target tool's schema                                                                                                                                                                                                                                                                                                                                                                                                        | —                                                                                                   |
| First run         | Claiming needs a setup proof (`KEBAB_SETUP_TOKEN` of 12 characters or more, else a setup code printed to the runtime log), sent in the `x-kebab-setup-token` header only; the claim is rate limited per IP whatever `MYMCP_RATE_LIMIT_ENABLED` says, and 20 wrong proofs in 15 minutes lock every proof instance-wide for the rest of the window; claims are persisted atomically in KV; a claimer never gets admin on an instance that holds data; `/api/health` shows only `{ ok, version }` without auth | `KEBAB_SETUP_OPEN=1` (local dev only)                                                               |
| Outbound fetches  | Redirects re-validated hop by hop (SSRF guard incl. IPv6 embeddings); credentials dropped on origin change; templated paths/bodies encoded                                                                                                                                                                                                                                                                                                                                                                  | `KEBAB_API_CONN_ALLOW_LOCAL=1` (dev only)                                                           |
| Webhooks          | Signature required; each signed delivery is accepted once (replays acknowledged, not stored); with `X-Webhook-Timestamp` the signature covers `<timestamp>.<body>` and the timestamp must be within 5 minutes                                                                                                                                                                                                                                                                                               | `KEBAB_WEBHOOK_ALLOW_UNSIGNED=1`; `KEBAB_WEBHOOK_REQUIRE_TIMESTAMP=1` makes the timestamp mandatory |
| MCP endpoint key  | `/api/mcp` takes the key from the `Authorization: Bearer` header only: `?token=` in the URL and the dashboard cookie are refused (401)                                                                                                                                                                                                                                                                                                                                                                      | —                                                                                                   |
| Remote skills     | A changed remote skill becomes a proposal in the Inbox; the skill keeps serving the reviewed version until the owner accepts it (the owner's own **Refresh** applies at once)                                                                                                                                                                                                                                                                                                                               | —                                                                                                   |
| Dashboard         | In production `MCP_AUTH_TOKEN` is not an admin credential; with the fallback only its main key (first token that is not `kbm_`) is, never a device key; a revoked main key stops at once                                                                                                                                                                                                                                                                                                                    | `KEBAB_ADMIN_TOKEN_FALLBACK=1`                                                                      |
| Browser           | `web_act` / `web_agent` refuse the logged-in `linkedin` context                                                                                                                                                                                                                                                                                                                                                                                                                                             | `KEBAB_BROWSER_LINKEDIN_WRITE=1`                                                                    |
| Vault             | No writes under `.github/` or `.git*`; GitHub search qualifiers stripped                                                                                                                                                                                                                                                                                                                                                                                                                                    | —                                                                                                   |
| Outgoing messages | Gmail sends and replies, Slack and Google Chat messages, and Unipile sends, posts, comments, reactions, invitations and withdrawals need the user's approval on a signed `/approve/<id>` page; the model's `confirm: true` alone is refused                                                                                                                                                                                                                                                                 | `KEBAB_APPROVAL_MODE=confirm`                                                                       |
| New OAuth clients | Choose a profile on the consent page (default: your main profile)                                                                                                                                                                                                                                                                                                                                                                                                                                           | —                                                                                                   |

Known accepted risks: DNS rebinding between the SSRF check and the socket connect (no IP pinning). What the model may and may not be trusted with is described in [Trust model](#trust-model). See `docs/audits/2026-11-cdc-remediation.md`.

## Trust model

Doggybrain gives a language model tools that **read content written by strangers** (web pages, e-mails, Slack, LinkedIn and WhatsApp messages, webhook payloads, Apify datasets), **remember** it (vault) and **act in your name** (send messages, publish, write notes). A model can be steered by instructions hidden in what it reads (prompt injection). Doggybrain cannot make the model immune; it limits what a steered model can do without you. Background: `docs/audits/2026-11-audit-technique.md` §2.8 and `docs/specs/kebab-house-phase-1.md` §3.

### 1. Untrusted content is labelled (TRU-02)

Tool results that carry third-party content (web reads, paywall readers, Gmail and Slack reads, Unipile and WhatsApp reads, Apify results, Notion reads, vault notes of `external` provenance) are wrapped in an `<untrusted_content source="…">…</untrusted_content>` block preceded by a line telling the model not to follow instructions inside it. The closing tag is escaped if it appears in the content; `structuredContent` is untouched. Opt-out: `KEBAB_UNTRUSTED_FRAMING=off`. This is a **hint to the model**, not a security boundary: a model can still be fooled by framed content.

### 2. Outgoing actions need your approval outside the conversation (TRU-04)

`confirm: true` used to be the only gate before a message left your account, and the model can set it by itself. With `KEBAB_APPROVAL_MODE=link` (the default):

1. The first call of a write tool returns a preview, a `preview_id` and an `approval_url`. Nothing is sent. The **exact payload** (tool, account, recipient, text, every argument that matters) is stored server-side, scoped to the tenant, for 15 minutes. Attachments are not stored; they are pinned by SHA-256 and must be resent byte-identical.
2. You open the link. `/approve/<id>` is behind the same admin auth as `/config` (same sign-in and cookie; a link opened from your AI client gets one same-origin hop so the `SameSite=Strict` cookie is sent). The link is HMAC-signed over the preview id and tenant with the instance signing secret, domain-separated (`kebab-approval-link:v1`). You see the tool, account, recipient and exact text and choose **Approve** or **Reject** (`POST /api/approvals/<id>`, admin auth + Origin check + signature).
3. The model calls the tool again with `preview_id`. Doggybrain executes **the stored payload**, not the arguments of that call (differences are reported back as ignored), and only once. Pending, rejected, expired, already used or cross-tool ids are refused; `confirm: true` without an approved `preview_id` is refused.

Kill switches, halt flags, the 10-minute duplicate guard, rate limits, hash-only audit and verify-after-send still run at execution time. The pending payload is the one place where message text sits in KV: until it is executed (then only a tombstone without text remains), rejected (deleted) or expired (15 minutes).

Covered — every message that leaves your account through Doggybrain:

- **E-mail**: `gmail_send`, `gmail_reply`.
- **Chat**: `slack_send`, `slack_send_dm`, `google_chat_send_message`.
- **LinkedIn and WhatsApp**: every Unipile tool that runs through `runGuardedWrite` (`whatsapp_send_message`, `linkedin_reply`, `linkedin_react_post`, `linkedin_comment_post`, `linkedin_create_post`, `linkedin_cancel_invitation`) and the historical LinkedIn writes (`linkedin_send_connection`, `linkedin_send_message`, `linkedin_send_inmail`, `linkedin_engage` — `dry_run: true` stays a preview without approval).

Not sends, so no approval: `gmail_draft` (a draft waits in your mailbox) and `calendar_create`.

`KEBAB_APPROVAL_MODE=confirm` restores the previous behaviour: spec-v2 tools act on `confirm: true` and the historical LinkedIn tools send directly. Approval links need durable KV (Upstash) and the signing secret; set `KEBAB_PUBLIC_URL` when the instance is not on Vercel so the link points to the right host.

### 2b. Approving in the AI client (MCP elicitation)

A held call (a "Needs approval" rule, a send under "Review before sending", any call the transport gate puts under approval) can be approved in the AI client's own UI instead of the Inbox, when the client supports it. Specification: `docs/specs/profiles-cdc.md` §2.4. Code: `src/core/in-client-approval.ts`, `resolveInClientRetry` in `src/core/approval-gate.ts`.

**How it works.** The MCP endpoint is stateless (one server per HTTP request), so a 2025-era server→client `elicitation/create` cannot get its answer back. Doggybrain therefore uses the 2026-07-28 multi round-trip requests: the first `tools/call` stores the exact preview **as for the Inbox** (same store, same `requesterDeviceId`, same lifetime, same trace) and answers `input_required` with one `elicitation/create` (form mode: a summary with the tool, sending account, target, every detail and the exact text, invisible characters shown as `[U+XXXX]`, plus a required `approve` boolean) and a `requestState`. The client shows it to you and retries the same `tools/call` with your answer:

- `accept` with `approve: true` → the preview is approved (audited with `channel: "in client"`, index entry `decidedVia`) and executed through `executeApproved`: the **stored** arguments, **once** (SETNX consumption marker), for the requesting client only, within the preview's lifetime; a replayed answer is refused as already used;
- `decline`, `cancel`, or `accept` without `approve: true` → the preview is rejected (audited "in client") and the model is told nothing was done;
- no answer, an answer after 10 minutes, or a profile switched to the Inbox meanwhile → the usual "waiting for approval" envelope: you decide in the Inbox.

The `requestState` round-trips through the client, so it is HMAC-signed with the instance signing secret (domain `doggybrain-in-client-approval:v1`) over the tenant, the requesting client's stable id, the preview id, the SHA-256 of the arguments shown to you and the time. A retry from another client, with an altered state, or with arguments that hash differently is refused and nothing runs. Only clients that send the 2026-07-28 `_meta` envelope **and** declare form elicitation in it are asked; every other client (2025-era, no elicitation, a bot) gets the Inbox flow unchanged.

**Trust assumption — read this before choosing "In the AI client".** In-client approval trusts the AI client application's UI. The answer is meant to be produced by that UI (you clicking Approve), not by the model, but Doggybrain cannot verify who or what answered. Headless clients and agent frameworks (SDK scripts, automation runners, scheduled agents) may answer elicitations automatically, or be configured to accept everything; a malicious or compromised client can approve on its own too — the same power as a client that holds a key which also opens the dashboard. **Any profile used by unattended software must be Asks first, or set to "In the Inbox".** The profile page says so under the "In the AI client" option. Hence:

- **Per profile**: `approvalChannel` (`"client"` by default, `"inbox"`), set under **Permissions → Where do I approve?**. Choose the Inbox for a profile whose clients you do not fully trust.
- **Asks first is always the Inbox.** That mode exists for clients nobody watches (bots, scheduled agents); an in-client approval there would be answered by the same unattended software that asked. The store refuses `approvalChannel: "client"` on an Asks first profile (400), drops it when a profile switches to Asks first, and the gate treats every `assist` caller as Inbox-only whatever is stored.
- **Owner-only decisions stay in the browser.** Settings changes proposed by an agent (`kebab_config`, applied from `/approve/<id>` with a browser session) are never asked in the client; brain proposals (About you, facts, skills) are not approval previews and stay in the Inbox. Profile and permission changes remain browser-session-only (§3e).
- **What you read cannot be forged by the request.** In the elicitation message, the recipient, sending account, every detail and the client and profile names are each one line of JSON (newlines and control characters escaped, as in the Inbox's argument view), so a value cannot fake another field line; `<!--` is escaped and marked so nothing is hidden when a client renders Markdown; the exact text is shown as a quote (every line starts with `> `).
- **An Inbox reject always wins.** Approving is a compare-and-set on the stored preview: it fails if the record changed (e.g. you rejected it in the Inbox while the client was asking), and a rejected preview leaves a short-lived marker that both approval and execution refuse — a rejected call cannot be brought back by a late in-client answer.
- **Asks first never gets a link.** If an Asks first caller ever falls back from an in-client request, the answer names the Inbox and omits the approval link, as for its first call.
- **One approval per call.** A tool held twice (a profile "Needs approval" rule on a send tool that also has its own "Review before sending" gate) is approved once: the approved execution tells the inner gate of the same tool, for the same arguments, that this call is approved. Other tools or other arguments still go through their own gate.
- Everything else is unchanged: `KEBAB_APPROVAL_MODE=confirm`, the Inbox, the signed approval page, attachment pinning, budgets and the audit (which never holds the arguments).

### 3. Vault notes carry a provenance (TRU-03)

`save_article` writes `provenance: external` and `source: <url>` in the note's frontmatter. `vault_write` and `vault_append` add `provenance: assistant` when the note declares none. Notes without the field count as `user`. An existing value is never overwritten, so an article you annotate stays `external`. `vault_search` reports each result's provenance; `vault_list` does not (it would cost one read per file), `vault_read` returns the frontmatter.

Provenance is a **label**, not a signature: anyone who can write the note — you in Obsidian, or the model through `vault_write` — can write the field.

### 3b. Vault zones and agent notes (AGT-08, lot A2)

A client's profile may carry vault folders (`vaultWrite`, `vaultRead`; folders with a trailing slash, e.g. `Agents/cos/`, set in _Profiles → Accounts & data_; the entry keeps a mirrored copy, also settable with `POST /api/admin/devices` `set-vault-zones`). Every vault tool and `vault://` resource goes through a backend wrapped for the calling token (`src/connectors/vault/lib/scoped.ts`):

- **Writes, moves (both ends) and deletes** need a path inside `vaultWrite` when its profile has one — and always for a client whose profile is _Asks first_ (`assist`): without a folder it writes nothing (the vault write tools are not even listed). **Reads and listings** only see `vaultRead` (plus the write folders) when it is set.
- Paths are compared after normalisation (Unicode NFC, repeated and leading slashes collapsed); `.` and `..` segments, backslashes, NUL bytes and `%`-escapes are refused, never resolved. Zone folders are case-sensitive.
- An Asks first client can **never** write `Memory/` or the profile note (`KEBAB_CONTEXT_PATH`, default `System/context.md`), compared case-insensitively: refused when the folders are set, when its profile is switched to Asks first, and again at each write.
- Every note an Asks first client writes gets `agent: <client name>` in its frontmatter and `provenance: assistant` — or `external` when the note or the new content already says so (never downgraded). A frontmatter it cannot parse is refused. A note that carries `agent:` is framed as untrusted when read back (`vault_read`, `vault_batch_read`, `vault://`), and so is a `vault_search` with a result under `Agents/`.
- Notes under `Agents/` are left out of the search, recent notes, notes to resurface, backlink candidates and the `vault://` listing of **every other token** (any token whose own folders do not contain them). They stay readable by explicit path (framed) and listable folder by folder.
- Each `assist` write counts against its daily `vaultWrites` budget (default 500 per UTC day, counter `budget:<deviceId>:<day>:vaultWrites` in the root namespace). A storage error refuses the write.
- `my_context` keeps reading the profile note for the owner, whatever the client's read folders.

Not covered: `vault_move` of a note inside the zone does not add `agent:` to it (the note is not rewritten).

### 3b-bis. Search by meaning: what leaves the instance (MSR-03)

The keywords search index (`vsearch:*` keys in the instance KV) never leaves the instance. Search by meaning is **off by default**; the admin turns it on in Memory → Search — built in, one switch next to a short notice that names the services (Upstash, OpenAI); advanced providers, after a notice that names the services, when they receive text and what they keep (owner decision, `docs/specs/memoire-cdc.md` §9.1). When it is on:

| Provider                                                                                                                                          | Receives                                                                                                                                  | When                                          | Keeps (per the provider's published policy, see `docs/research/2026-11-embeddings-benchmark.md`)                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Built in (default when the KV is Upstash Redis): Upstash Redis Search `HYBRID` field, embeddings by OpenAI `text-embedding-3` computed by Upstash | Each passage of each note (title, section heading, ≤ ~400 words; all folders, `Raw/` included) and the text of every `vault_search` query | Indexing (once per note version), each search | Upstash stores the passage text, note path, section heading and provenance flags as JSON documents (`vsem:*`) in **the instance's own** Upstash Redis until deleted, and forwards the text to OpenAI to embed it — OpenAI does not train on API data and keeps it up to 30 days for abuse monitoring. No extra credential: the KV's own |
| Upstash Vector, hosted `openai/text-embedding-3-small` (advanced)                                                                                 | Each passage of each note (title, section heading, ≤ ~400 words; all folders, `Raw/` included) and the text of every `vault_search` query | Indexing (once per note version), each search | Upstash stores the vectors, the passage text (`data` field of the hosted-model API), the note path, section heading and provenance flags in **your** index until you delete them; it forwards the text to OpenAI to embed it — OpenAI does not train on API data and keeps it up to 30 days for abuse monitoring                        |
| Cloudflare Workers AI `@cf/baai/bge-m3` + Upstash Vector without model (advanced)                                                                 | Same text to Cloudflare; Upstash only gets vectors, path, heading, flags                                                                  | Same                                          | Cloudflare: no retention, no training (Workers AI data usage); Upstash: vectors and metadata until deleted                                                                                                                                                                                                                              |

- Credentials (`UPSTASH_VECTOR_REST_URL` / `_TOKEN`, `WORKERS_AI_ACCOUNT_ID` / `WORKERS_AI_API_TOKEN`) come from the environment or the credential store (`cred:*`): never shown again in the dashboard. The tokens leave the instance only inside a `.dbrain` file whose owner chose "Include secrets", encrypted with their passphrase; the URL is never imported from a `.dbrain` file (B-04). Only admin browser-session writes change them or the switch.
- One namespace per tenant (`doggybrain-<tenant>`). Built in, every tenant shares one search index (`vsem-doggybrain`): each document carries its tenant, every query filters on it, and each hit is checked again (key prefix `vsem:<tenant hash>:` and the stored tenant) before the read-folder checks below. A profile's read folders are applied twice to vector results: as a metadata filter on the path in the query, then again on every hit before ranking and counting; notes under `Agents/` stay hidden from other tokens. External and agent notes keep their framing.
- Turning it off stops every call to the providers; _Also delete the data stored_ deletes the namespace (built in: this tenant's `vsem:<tenant hash>:*` documents) and the local bookkeeping (`vsearch:vec:*`).
- If a provider fails, `vault_search` answers from keywords only and says so; writes never wait for the vector index (it is updated after the response and caught up by the progressive indexing).

### 3b-ter. Where notes are stored: GitHub and Google Drive (MST-01..03)

The notes live in one of three storages, chosen in **Memory → Storage** (admin, browser session) unless the host's environment decides (`KEBAB_VAULT_BACKEND`, or `GITHUB_PAT` + `GITHUB_REPO`, which win and are shown as such):

| Storage                  | What Doggybrain holds                                                                                                                                                                                                                                         | What it can touch                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Doggybrain database (KV) | The notes themselves (`vault:note:*`)                                                                                                                                                                                                                         | Only its own keys                                                                                                                                                                                                                                                          |
| GitHub repository        | A fine-grained token (`KEBAB_VAULT_GITHUB_TOKEN`, credential store, never shown again; exported only in a `.dbrain` file with "Include secrets", encrypted with the owner's passphrase); repository, branch and folder in the setting `settings:vaultStorage` | What the token allows. Give it **one repository** and **Contents: Read and write** only. Writes stay under the chosen folder; `.git*` and `.github/` are refused (SEC-14)                                                                                                  |
| Google Drive             | Nothing new: the refresh token of the Google Workspace connector account (credential store); the folder id and name in the setting                                                                                                                            | Technically, what the Google token allows (below); in practice Doggybrain only lists, reads, writes, renames and trashes files **inside the chosen folder** — every request names that folder or a file found under it. Deletes go to the Drive trash (restorable 30 days) |

**Drive scope.** The Google connector asks for `drive.readonly` by default, which cannot store notes. Connecting Google from Memory → Storage asks for one of:

- `https://www.googleapis.com/auth/drive` (full access, `/api/auth/google?storage=full`) — needed when Obsidian (Google Drive for desktop) also writes to the folder, since Doggybrain must be able to edit files it did not create. This scope lets the token read, change and delete **any** file of the Google account: the restriction to one folder is Doggybrain's code, not Google's. Anyone holding the admin token, or the refresh token, can reach the whole Drive.
- `drive.readonly` + `https://www.googleapis.com/auth/drive.file` (`?storage=file`) — Google itself limits writes to the files Doggybrain created; notes added by another app stay read-only for Doggybrain. Prefer it when Obsidian is not used on that folder.

The Drive scope applies to the Google account as a whole, so the Drive tools of the Google connector (`drive_search`, `drive_read`) can then read what the token allows, as before; they write nothing.

**Copying between storages (MST-03)** never deletes or changes anything in the source; in the destination, a note that differs is never overwritten without keeping the other version under `Conflicts/<date>/`. The copy job (`vstore:*` keys) is agent state: never exported, never restored. Conflict copies are ordinary notes: delete them once checked.

**Shared files with Obsidian.** Doggybrain and Obsidian then write the same files. Writes that carry a version (`expectedVersion`) are refused when the note changed since it was read (GitHub: server-side 409; Drive: the file's `md5Checksum` is compared just before the upload — a window of milliseconds, Drive v3 has no conditional update; KV: compared under the index lock).

### 3c. URLs at the `assist` level (AGT-14, AGT-15)

- A tool that loads a URL or spends a paid quota is only available to an Asks first client when its profile allows it. Each call counts against its daily `egress` budget (default 200), and the **hostname** of each URL the instance validates for it (first URL and every redirect hop the SSRF guard sees) is logged as `[Doggybrain] egress <deviceId> <hostname>` and recorded as an `egress` event of the client's audit (3d) — never the path or the query.
- Browser tools refuse `context_name` (the owner's persistent browser contexts), and `linkedin_feed` (which always runs in the owner's LinkedIn context) is refused.
- `gmail_label` cannot add `TRASH` or `SPAM`; `notion_update` cannot use `replace_content` or `archive`. Other modes are unchanged.

**Redirects and the instance's own origins (AGT-05).** Fetches made by the instance itself (API connections, paywall readers, LinkedIn post resolution) re-validate each redirect hop. Two tools fetch through a third party, where we cannot see the hops:

- **Browser tools (Browserbase).** The remote browser follows HTTP redirects, meta refreshes and script navigations on its side. Doggybrain checks the first URL and the page each navigation **landed on** (`page.url()`, and for `web_act` / `web_agent` every page they report) and returns nothing from a page of this instance; but an intermediate hop has already been loaded by the remote browser.
- **`save_article` (Jina reader).** Jina follows redirects itself. Doggybrain checks the URL it hands over and the final URL Jina reports (`URL Source:`) and saves nothing when it is this instance; a redirect Jina does not report cannot be checked.

Only the origins known at run time are recognised (request origin, `KEBAB_PUBLIC_URL`, Vercel URLs, localhost on the current port); an alias or custom domain that is not configured is not.

### 3d. Asks first clients: approval, budgets, audit (lot A3)

**Approval applied by the transport (AGT-02).** The tools that carry their own approval step declare it (`approval: "own"`: Gmail, Slack, Google Chat, Unipile). For every other `outbound` tool — `calendar_create`, `calendar_update`, `calendar_delete`, `calendar_rsvp`, `github_create_issue`, `github_update_issue`, `github_add_comment`, `linear_create_issue`, `linear_update_issue` — called by an Asks first client, the MCP transport applies a generic gate:

1. the first call stores the arguments exactly as given and returns a `preview_id`, **without** the approval link: the agent is told to ask you to open **Doggybrain → Inbox** (the link the agent relays could imitate your instance; the tab, opened from your own bookmark, cannot);
2. you open the preview from the Inbox (signed `/approve/<id>` page: tool, connector, every argument) and approve or reject it;
3. the agent calls again with `preview_id`: the **stored** arguments run once; arguments passed on that call are ignored and reported back.

`preview_id` is added to these tools' schema in the `tools/list` of an Asks first client only (the manifests and the contract snapshot are unchanged). In the other modes these tools execute directly, as before. In `KEBAB_APPROVAL_MODE=confirm` an Asks first client gets no sending tool at all. A contract test checks that every `outbound` tool is either `approval: "own"` or covered by this gate.

**Bound to its client.** A preview records the stable id of the AI client that asked for it (`deviceId`, kept across key rotation); only that client can consume it — for the self-gated tools too. Its lifetime is how long its profile's requests wait (`approvalTtlSeconds`, 900 to 86 400 s; the chief-of-staff set-up uses 4 hours), 15 minutes otherwise.

**Budgets (AGT-06b).** Per client and per UTC day, in the root namespace (`budget:<deviceId>:<day>:<kind>`, 48 h): `outbound` (previews created, default 30), `proposals` (100), `external` (calls of an `external` tool, 100), `egress` (200), `vaultWrites` (500). The budgets of its profile replace the defaults; other modes have none. Over the ceiling the call is refused with a message saying which budget and when it resets. An unreadable or unavailable counter refuses the call (fail closed). Neither a tenant header nor a token rotation resets them. An Asks first client is also rate limited per request (`KEBAB_RATE_LIMIT_RPM`, default 60/min) even when instance rate limiting is off, once its level is known (fail closed on a storage error).

**Audit (AGT-07).** One KV key per event, `audit:<deviceId>:<timestamp>-<random>`, in the root namespace:

- every tool call of an Asks first client: tool, effect, outcome (`started`, `executed`, `failed`, `refused`, `approval_requested`) and a target **without content** — a note path, a hostname, a preview or proposal id. Never the arguments, never a message text. For any tool that is not a plain read the event is written and **awaited before** the tool runs: if it cannot be written, the tool is not executed;
- every preview created, approved, rejected, consumed or expired; every brain proposal created, decided or refused; every hostname reached.

Retention: writes, approvals and refusals 90 days; plain reads 14 days. The approval index (`approvals:index:<id>`: tool, device, tenant, dates, status — never the text) is kept 30 days after the preview's expiry; rejecting a preview deletes its text but keeps this trace. Audit and index are excluded from `kebab-house.json` exports and from backups (they are neither exported nor restored nor erased by an import). The **Inbox** shows the pending requests (_Needs your OK_) with their decision link; **Activity** shows what each AI client did, approvals and refusals included; **AI clients** shows, per client, its profile, last call, today's budget usage, Suspend / Resume and expiry. Admin read routes: `GET /api/admin/approvals`, `GET /api/admin/audit/devices` (docs/API.md).

**Threat model.** The attacker is content the agent reads (a trapped e-mail, web page, Slack or WhatsApp message, note) that steers it. What it can still do with an `assist` token: read what the token can read; prepare messages you then see before approving; write notes in its own folder (tagged `agent:` and framed as untrusted when read back); file proposals you see as a diff; use the third-party tools you listed, within their daily budget. What it cannot do: send anything without you, delete, drive a browser, run an unlisted URL tool, change its own settings or tools (AGT-10), approve its own previews (an admin key is never `assist`, AGT-05), or erase its trail.

**Residual risks (spec §7.8), said plainly.**

- **Exfiltration through reads.** As soon as an `egress` tool is on an Asks first client's list, trapped content can make it send out anything that client can read (in a URL or a query string). Nothing here prevents it. Reduce it by keeping those tools off the list, restricting `vaultRead`, and watching the hostnames in the audit.
- **The link relayed by the agent.** For the self-gated tools the agent still receives an approval link to give you; a compromised agent can send you a link that imitates your instance. The safe path is the Inbox, opened from your own bookmark.
- **Archiving.** `gmail_label`, when listed, can remove an e-mail from the inbox (not trash or spam). Reversible, but it can hide an alert.
- **Redirects.** Refusing the instance's own origins (AGT-05) covers the origins known at run time; it cannot enumerate every alias or custom domain.
- **A call to a tool that is not listed** is rejected by the MCP SDK before Doggybrain's code runs: it shows in the request log, not in the client's audit.
- **Approved means approved.** The preview shows the stored arguments; a mistaken approval executes them.

### 3e. Profiles (Profiles v3)

A **profile** carries what an AI client gets and may do (mode, one rule per tool, rules per group, apps and accounts, skills, folders, limits); a client only carries `profileId`, its identity and its life cycle. Spec: [`docs/specs/profiles-cdc.md`](specs/profiles-cdc.md). The invariants of spec §4, and the test that proves each:

| #   | Invariant                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Proven by                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Binding a client to a profile, and creating / editing / deleting a profile, need the owner's **browser session** (`browserSessionStep`: admin cookie, same origin). An admin key in an `Authorization` header gets `403 browser_session_required`.                                                                                                                                                                                                                                                                          | `tests/api/admin-profiles-routes.test.ts` (writes and `set-profile-id` with a bearer key), `tests/api/oauth-authorize-route.test.ts`                                                                                           |
| 2   | No MCP tool changes a client's profile or a profile's content: `kebab_config` never proposes it, and `brainprofile:` is an authorization prefix (`AUTHZ_KEY_PREFIXES`, `src/core/backup.ts`): neither `mcp_backup_import` nor the readable-copy import writes or deletes a profile. One owner-driven exception: "Bring your brain" (§3f) adds or, if the owner chose "replace", updates profiles from a `.dbrain` file — browser session only, never from MCP, never binding a client, never re-creating a deleted profile. | `tests/core/kebab-config.test.ts` (PRF-07), `tests/core/brain-profiles.test.ts` ("backups never write nor delete profiles")                                                                                                    |
| 3   | A missing or malformed profile is a **401**, never `default`. A profile used by a client (not revoked, suspended included) cannot be deleted. When the entry or its profile cannot be **read** (a KV error), the request is refused with **503** — by the auth step and by the transport / projections (`CallerMetaUnavailableError`): never a partial answer without the profile's rules, folders or account limits.                                                                                                       | `tests/core/token-scope-profiles.test.ts`, `tests/core/brain-profiles.test.ts` (§4.3), `tests/core/token-scope-assist.test.ts`, `tests/api/transport-profile-rules.test.ts` ("settings that cannot be read are refused (503)") |
| 4   | **A key that opens the dashboard never asks first** (AGT-05): it is never bound to an Asks first profile (binding, OAuth consent, migration), and a profile used by such a key — for `default`, the unbound main key the migration would bind to it included — cannot be switched to Asks first (`409 admin_token_assist`, with what to do). See the main-key caveat below.                                                                                                                                                 | `tests/core/brain-profiles.test.ts` (AGT-05), `tests/core/brain-profiles-migration.test.ts` (AGT-05), `tests/ui/profiles-page.test.tsx` (the main-key notice)                                                                  |
| 5   | **Mirror**: every write of a profile or of a binding rewrites each bound client's legacy fields from the profile, folded to the safe side, so a previous version reading only them never gets more than the profile — except where it cannot be represented (rollback limits below).                                                                                                                                                                                                                                        | `tests/core/brain-profiles.test.ts` (§4.5), `tests/core/brain-profiles-migration.test.ts` ("rollback then update again")                                                                                                       |
| 6   | Every rule written is validated server-side against the hard limits (spec §1.5); a stored rule that breaks one (the approval mode changed since) is ignored at read time.                                                                                                                                                                                                                                                                                                                                                   | `tests/core/tool-rules.test.ts`, `tests/core/brain-profiles.test.ts` (§1.5), `tests/api/transport-profile-rules.test.ts`                                                                                                       |

The migration (§5) widens nothing: equality test in `tests/core/brain-profiles-migration.test.ts`. Its write only adds `profileId` onto the entry as it is right before the write — a compare-and-set (`KVStore.compareAndSet`: one Lua script on Upstash, the write queue on the filesystem store) — so a revoke or a suspension that lands meanwhile is never undone; the entry is handled again from its fresh value. A store without compare-and-set falls back to a re-read immediately before the write (a one-round-trip window).

**Main-key caveat.** The main key (the bootstrap token, or the first `MCP_AUTH_TOKEN` key when it also opens the dashboard) is bound to `default`. A client that holds it can **sign in to the dashboard** with it: approve its own previews and proposals in the Inbox, edit or widen its own profile, rebind itself. Profile limits on that client are therefore advisory. Give every client its **own connection** (AI clients → "Give it its own connection": OAuth for Claude and ChatGPT, a dedicated key otherwise), and set a separate `ADMIN_AUTH_TOKEN` in production. Doggybrain refuses the one combination where this is a direct self-approval loop — an Asks first profile on a dashboard key (invariant 4) — but cannot stop a dashboard key from editing its profile.

**The Runner never uses the Doggybrain connector of claude.ai** ([ADR 0007](adr/0007-runner-native-connectors-cloud.md), rule 5). A Claude Code session signed in with `/login` inherits the connectors of the claude.ai account, Doggybrain's included, with the profile that claude.ai connection uses (often Acts directly). An assistant that runs without you must not reach your brain that way: it reaches Doggybrain only with its own key, bound to an Asks first profile, so the limits above and its audit apply. The Runner is to refuse that connector at start-up, recognised by its URL (not yet in the R0 prototype); a kit you run yourself (Claude Code with `/login`, Hermes) must deny it in its own permission settings.

**Group rules.** A profile may set one rule for the "Read-only tools" (`"<connectorId>:read"`, tools that change nothing) or the "Write tools" (`"<connectorId>:write"`, `destructive` tools) of a connector (`groupRules`), so a tool the connector gains later gets it too. Precedence in the one gate (`decideToolAccess`): the tool's own rule > its group's rule > the mode's default. The hard limits apply to a group rule exactly as to a tool rule, tool by tool: where a group "allow" or "approval" would break a limit for a tool (an Asks first profile and an `open` tool, an owner tool outside Acts directly…), the mode's default applies to that tool, and in `KEBAB_APPROVAL_MODE=confirm` a group "approval" refuses the tool. A group rule is not refused on save for the tools it cannot apply to (a group mixes tools); the grid shows each tool's resulting state. The tools of "Your brain" follow the group of their own connector (`context:write`, `memory:write`, `vault:write`…). Proven by `tests/core/tool-group-rules.test.ts`, `tests/api/transport-profile-rules.test.ts` and `tests/core/brain-profiles.test.ts`.

**Rollback limits (going back to a version without profiles).** An older version ignores `profileId` and reads only the mirrored legacy fields. What it then gets:

- **Not more, for every tool of a normal connector**: a rule or group rule that is not "allow" removes the tool from the legacy `tools` list (computed from the registry when the profile has none, so it never widens Asks first). A tool the connector gains after the rollback is not on that list either.
- **Less, sometimes**: an "allow" that widens the mode (for instance an `egress` tool allowed in Asks first) is not mirrored; the older version applies the mode's default and refuses it.
- **More, in two cases that cannot be represented**:
  1. **Scope-exempt core connectors** (`context`, `memory`, `house`, `skills` — every core connector but `admin`): a legacy tool list never hides their tools, so **Blocked** or **Needs approval** on `my_context`, `my_context_update`, `skill_propose`, `memory_remember`, `memory_forget`, `skill_template_install`… (tool or group rule) is lost: the older version applies the mode's default (a Needs approval `my_context_update` in Acts directly writes directly again instead of proposing, a Blocked `memory_remember` is callable again in Notes only, a Blocked `my_context` is listed again). Lowering the legacy access level would represent some of these, but it would cut every other right of the client and misstate its level in AI clients, so it is not done. Before a rollback, check the profiles that block or gate these tools, or move their clients to a lower mode.
  2. **Account limits** (`accounts`): the legacy entry has no such field; the older version reaches every connected account.
- Group rules are folded per tool at the time of the write; tools added afterwards are not on the legacy list (safe side).

**Every channel follows the same gate (A-04, 2026-11 audit).** A connector reaches a client through its tools and through other channels: MCP resources, prompts, protocol extensions, its part of the server instructions, and HTTP endpoints that serve the same content. Each channel is gated by tools (`ConnectorManifest.channelGates`, `src/core/channel-access.ts`): the channel is open only when the gate lets the client call **every** gating tool **directly** — a tool that is Blocked, not on the client's list, above its mode, under Needs approval (a resource read has no approval step) or turned off on the instance closes it.

| Channel                                     | Open only when the client may call                          |
| ------------------------------------------- | ----------------------------------------------------------- |
| `vault://` resources                        | `vault_list` and `vault_read`                               |
| Skills catalogue in the server instructions | `skills_list`                                               |
| Skill prompts (slash commands)              | `skill_load`                                                |
| `skill://` resources, skills extension      | `skills_list` and `skill_load`                              |
| `GET /api/skills/bundle`                    | `skills_list`, `skill_load`, `skill_read_file` (else `403`) |
| The "setup" prompt                          | `kebab_setup`                                               |
| `GET /api/projections/*`                    | `my_context` (else `403`)                                   |

Inside an open channel the client's vault folders still apply (`vault://` reads through the scoped backend). Proven by `tests/api/transport-channel-gates.test.ts`, `tests/api/projections-route.test.ts` and `tests/api/transport-assist.test.ts` (A-04).

**`Memory/` and the profile note follow the brain tools (B-01).** `vault_write`, `vault_append`, `vault_move`, `vault_delete` and `save_article` may write under `Memory/` only when `memory_remember` is Always allow for the client (its own rule, its group's, or its mode's default), and the profile note (vault mode) only when `my_context_update` is. Otherwise — Needs approval, Blocked, or Asks first — those paths are refused to the generic tools: the change goes through `memory_remember` / `my_context_update`, hence through the same approval or proposal. The memory tools themselves are not affected. Proven by `tests/core/vault-scope.test.ts` (B-01).

### 3f. Moving your brain: the `.dbrain` file ("Take your brain to go")

Settings → Your data moves a whole Doggybrain to another instance (`src/core/brain-file.ts`, `src/core/brain-import.ts`, routes `/api/admin/brain/export` and `/api/admin/brain/import`).

**What the file contains.** A zip: `manifest.json` (format `doggybrain-brain`, version, a random file id, options, counts and the SHA-256 of every other file), About you and the instruction docs with their history, skills with their files and versions, custom tools, API connections **without their keys** (the same redaction as the readable copy: auth, credentials in the URL and non-standard headers removed), connectors' non-secret settings (repository names, actor lists…), instance settings (name, time zone, storage choice, search by meaning, tool switches), profiles (rules, group rules, limits), the list of AI clients (label, profile, kind — never a token), the notes (or, for a GitHub / Drive storage when the owner chooses so, only where they are), and — only when the owner ticks "Include secrets" — `secrets.json`.

**Never in the file**, whatever the options: the instance's own keys (`MCP_AUTH_TOKEN`, `ADMIN_AUTH_TOKEN`, the KV / Redis, Vercel and update credentials, the first-run claim, bootstrap and signing secret), OAuth clients, codes, access and refresh tokens of AI clients, `devices:*` entries and their tokens, the audit trail, approvals, proposals, budgets, usage and rate-limit counters, short-lived Google access tokens, and derived data (the search index, rebuilt after the import). The KV is sorted by an allow-list (`kvCategory`): a key no category claims is not exported. Proven by `tests/core/brain-move.test.ts` ("never carries…").

**Secrets.** Connector keys and tokens (credential store and the host's environment), the GitHub token of Memory → Storage, search-by-meaning keys, multi-account token sets and API connection keys travel only with "Include secrets", encrypted: key = scrypt(passphrase, random 16-byte salt, N = 2^15, r = 8, p = 1), cipher AES-256-GCM with a random 12-byte IV, the file id as additional data (a secrets block cannot be moved into another file). The passphrase (10 characters at least; the page shows a strength hint) is sent once over the browser session, never stored or logged; without it the secrets cannot be read — by anyone, Doggybrain included. A wrong passphrase and a modified ciphertext fail the same way. `tests/core/brain-crypto.test.ts`.

**Integrity.** Every data file is checked against its SHA-256 before it is previewed or written: a changed or damaged file is refused (`checksum`). The checksums detect damage and edits; they are not a signature (whoever can write the file can rewrite the manifest) — the import is the owner's own action on the owner's own file, and the checks below hold whatever the file says. A file of a newer format version is refused with "update this instance first".

**What an import may write.** Only from the owner's browser session (`browserSessionStep`: an admin key in an `Authorization` header gets 403, so an AI client cannot push a brain), one file per request, in a fixed order, with a lock and a resumable job (`brainmove:*`, agent state: never exported or restored). Each KV key of a data file must belong to that file's category, so a crafted file cannot slip in a `devices:`, `brainprofile:`, `cred:` or `oauth:` key (the whole entry is refused). Secrets are written through the credential store; the instance's own key names are refused even inside the encrypted block. **The main key is never replaced; no AI client token is created**: AI clients come back as a list "to connect again" (labels only). **Profiles** keep their rules (`importBrainProfile`): no client is bound to them by the import, so a new profile widens nobody's access; an existing profile is kept unless the owner chose "replace", and is then updated through the same validation, AGT-05 / AGT-08 checks and mirror as a dashboard edit; a profile deleted here is never re-created. **A file may come from someone else (B-04).** Settings come from closed lists: connector settings (`brain/connectors.json`) are only `GITHUB_REPO`, `GITHUB_BRANCH`, `GITHUB_DEFAULT_REPO`, `BROWSERBASE_PROJECT_ID`, `APIFY_ACTORS`, `WORKERS_AI_ACCOUNT_ID` and the `KEBAB_DISABLE_*` / `BROWSERBASE_CONTEXT_*` switches; instance settings are the name, time zone, language, profile path, storage choice and turned-off tools — search by meaning is never switched on by an import (it sends note text out; only the owner turns it on, after its notice). Secrets (`secrets.json`) come from an allow-list: the credential names the connectors declare (`requiredEnvVars` + `credentialEnvVars` in `src/core/registry.ts`), minus the instance's own keys and the security settings of `src/core/credential-names.ts` (webhook secrets and switches, approval mode, enabled connectors, trusted proxies, setup token, `CRON_SECRET`, admin and KV settings), which never come from a file nor from the credential store. An infrastructure endpoint (`UNIPILE_DSN`, `UPSTASH_VECTOR_REST_URL`, any `*_URL`, `*_DSN`, `*_HOST`, `*_ENDPOINT`… name) is never imported, not even from the encrypted secrets. **Storage:** the settings that decide where the notes are stored or sent (`settings:vaultStorage`, `GITHUB_REPO`, `GITHUB_BRANCH`, `GITHUB_PAT`, `KEBAB_VAULT_*`, the search-by-meaning account `WORKERS_AI_*` / `UPSTASH_VECTOR_REST_TOKEN`) are listed in the preview and written only when the owner ticked "Also apply these storage settings" (`start` with `confirmStorage`); by default they are left out with a warning. A file can therefore send this instance's notes to another repository or account only with that explicit confirmation. The preview lists what is left out. **Rights:** the preview lists every existing profile the file would give more rights (mode, a looser rule, a removed restriction, a longer tool / app / account / skill list, wider folders, higher limits), and the import writes such a profile only when the owner ticked "I confirm these profiles get these rights" (`start` with `confirmRights`); without it the profile is skipped with a warning. This covers "replace" and the untouched default profile (written in both strategies). Proven by `tests/core/brain-move.test.ts` (B-04). Residual: an API connection of the file replaces one of the same id in "replace" mode, base URL included.

This is the one intentional exception to `AUTHZ_KEY_PREFIXES` (`src/core/backup.ts`): `mcp_backup_import` and every MCP tool still never write a profile, and there is no MCP tool that exports secrets. Nothing is ever deleted by an import ("keep" adds what is missing; "replace" lets the file win on conflicts).

### 3g. Saved secrets: encrypted at rest, write-only (lot S1)

Connector keys and tokens saved from the dashboard live in the instance's storage under `cred:*` (Upstash, or `data/kv.json`), multi-account token sets under `cred:acct:*`. With a **master key** they are encrypted at rest (`src/core/secret-box.ts`, `src/core/credential-store.ts`):

- **Envelope encryption.** A random 256-bit **data key** per instance (per tenant on a multi-tenant deploy) encrypts every saved value with AES-256-GCM; the secret's name, the tenant id and the data key id are the additional data, so a sealed value cannot be moved to another name, tenant or instance. The data key itself is stored only wrapped (AES-256-GCM) by the **master key**, `DOGGYBRAIN_MASTER_KEY` — 32 random bytes, base64 (`openssl rand -base64 32`), held by the host (Vercel environment variables, `.env` of Docker), **never in the storage**. Stored values are versioned: `dbs1.<key id>.<iv>.<tag>.<ciphertext>`. A leak of the storage, of a storage backup, of `data/kv.json` or of a full CLI backup gives only ciphertext.
- **Decrypted at use.** Each request loads the saved values as stored (sealed); `getCredential()` / `getConfig()` decrypts one value at the moment a connector reads it. Nothing decrypted is written to `process.env`, and the master key cannot be saved from the dashboard nor shadowed by a saved value.
- **Write-only.** `GET /api/config/env` answers a fixed placeholder for every secret ("connected") — `?reveal=1` is gone — and lists in `locked` the values that need reconnecting; Settings → Backup exports a `.env` of settings with the secret **names** only. The one way to take secrets out is the `.dbrain` file with "Include secrets" (decrypted, then encrypted with the owner's passphrase; on import they are sealed with the destination's own key).
- **Without a master key** the behaviour is unchanged (plaintext), flagged in **Settings → Health → Protect your secrets**, which generates a key in the browser (shown once) and gives the exact steps: Vercel environment variable + redeploy (or "Set it up on Vercel for me" when `VERCEL_TOKEN` / `VERCEL_PROJECT_ID` are set), `.env` + `docker compose up -d` on Docker.
- **Migration.** Once the key is set, the first request encrypts the values still in clear in place — compare-and-set per key, idempotent, resumable (a key changed meanwhile is retried at a later request); reads accept both formats meanwhile. From then on, nothing is written in clear.
- **Missing, wrong or malformed key** after encryption: the store is **locked** — sealed values read as absent, the connectors that need them say "reconnect needed", every save of a secret is refused (409 `secrets_locked`), nothing is rewritten or deleted. Putting the right key back restores everything. If the key is lost for good: set a new one, then **Start over** in Settings → Health (it removes the values nobody can open and creates a new data key) and reconnect those connectors.

Proven by `tests/core/secrets-at-rest.test.ts` (seeds a test instance through the normal save paths with `ghp_`, `xoxb-`, `ya29.`, `1//`, `sk-`, `GOCSPX-`, `ntn_`, `lin_api_` tokens, dumps the raw storage and fails if one appears in clear), `tests/core/secret-box.test.ts`, `tests/api/secrets-write-only.test.ts`.

**What S1 does not protect:** code running inside the instance decrypts like the instance does (the master key is in its environment); whoever can read the host's environment variables (the Vercel project, the `.env`) holds the master key; API connection keys (`api:connections`) and the instance's own keys are outside `cred:*` and not covered by this lot; secrets set directly as host environment variables are the host's business.

### 4. What is NOT protected

- **Other write tools** act on the model's call alone in the _Read only_, _Notes only_ and _Acts directly_ modes: Gmail drafts, Calendar events, Notion, Linear, GitHub issues, Airtable, vault writes and deletes, Custom Tools, browser actions, API connections. Give a client a profile in _Read only_, _Notes only_ or _Asks first_ (above), or set those tools to _Needs approval_ or _Blocked_ on its profile, if it should not have them.
- **Native connectors of your AI client are outside Doggybrain.** When an assistant uses the Gmail or Calendar connector of claude.ai (the Runner's default, [ADR 0007](adr/0007-runner-native-connectors-cloud.md)), Doggybrain does not see the call: no tool rule, no _Needs approval_, no account limit, no Activity line. The only guard is the assistant's own configuration (the Runner allows drafts and refuses sending, deleting and publishing) and the instructions of its profile. To have a send wait for your OK in the Inbox, use the Doggybrain connector for it.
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

The procedure depends on where Doggybrain is hosted.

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
