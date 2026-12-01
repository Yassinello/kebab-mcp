# Doggybrain — API Reference

Reference for the HTTP routes under `app/api/**`, grouped by concern. The sections below describe the routes an operator meets; the [route index](#route-index) at the end lists every route handler with its methods, generated from the code (`npm run test:doc-counts` fails when it drifts). This document is the operator-facing counterpart to [CONNECTORS.md](CONNECTORS.md) (tools) and [HOSTING.md](HOSTING.md) (deployment).

## Conventions

- **Auth gates:** three scopes — `MCP_AUTH_TOKEN` for `/api/[transport]`, the admin cookie (`kebab_admin_token` or the legacy `mymcp_admin_token`) for `/api/admin/*` + `/api/config/*`, per-route tokens for the rest.
- **Pipeline:** every request-handling route (except `PIPELINE_EXEMPT` ones) composes through `src/core/pipeline.ts` (see [CONNECTORS.md § Pipeline](CONNECTORS.md)). Rate-limit + auth + CSRF + first-run gate + body parse run in one ordered chain.
- **Rate limits:** `KEBAB_RATE_LIMIT_RPM` (default 60). Per-tenant bucket keying was added in Phase 41. Every `KEBAB_*` variable also accepts its older `MYMCP_*` spelling ([legacy names](LEGACY-NAMES.md)).
- **Error shape:** 4xx/5xx bodies are plain text unless noted otherwise; the MCP endpoint returns Streamable HTTP. Sanitization strips token values from error messages.
- **Conditional auth** means the route inspects headers before gating: `/api/config/*` allows unauthenticated GET when `INSTANCE_MODE=showcase` but not when personal.

Routes below are grouped by concern.

---

## /api/[transport] — MCP endpoint

### POST /api/[transport]

- **Auth:** Bearer `MCP_AUTH_TOKEN` (required unless loopback dev)
- **Body:** MCP Streamable HTTP envelope (JSON-RPC 2.0)
- **Pipeline:** rehydrate → auth → rateLimit → firstRunGate → bodyParse → csrf → handler
- **Rate limit:** `KEBAB_RATE_LIMIT_RPM` (default 60 per token, per-tenant bucket)
- **Tenant header:** `x-kebab-tenant: <id>` optional (the older `x-mymcp-tenant` is still accepted)
- **Response:** Streamable HTTP response forwarded from `mcp-handler` 2.x — JSON or a one-event SSE stream
- **Protocol generations:** 2026-07-28 clients (`server/discover`, per-request `_meta` envelope + `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` headers) and 2025-era clients (`initialize`, served statelessly) on the same URL — see [ADR 0005](adr/0005-mcp-protocol-generation.md)
- **Example methods:** `tools/list`, `tools/call`, `resources/list`, `resources/read` (Phase 50), `prompts/list`, `prompts/get`
- **Skills extension (2026-07-28 generation only):** `io.modelcontextprotocol/skills` is declared in `server/discover`, with `skills/list`, `skills/get` and `resources/directory/read`. A 2025 `initialize` result does not carry it. See [Connect your clients](CLIENTS.md#native-skills-mcp-skills-extension)
- **503:** when the caller's device entry or its profile cannot be read (a storage error), the request is refused with `503` — never served with partial settings (Profiles v3, `docs/SECURITY.md` §3e)
- **Path:** only `/api/mcp` is served; any other `[transport]` value (including the retired HTTP+SSE paths `/api/sse` and `/api/message`) answers `404 Not found` after auth

### GET / DELETE /api/[transport]

- **Auth:** Bearer `MCP_AUTH_TOKEN`
- **Response:** `405 Method not allowed` — serving is stateless, so there is no 2025 session stream to open (GET) or terminate (DELETE)

---

## /api/health — Public liveness

### GET /api/health

- **Auth:** PUBLIC (no gate)
- **Body:** none
- **Response shape:**
  ```json
  { "ok": true, "version": "0.12.0", "uptime": 12345 }
  ```
- **Hard cap:** 1.5s (Phase 38 — never hangs on slow Upstash; returns `kv.reachable: false` if KV probe exceeds budget)
- **Use case:** load-balancer + uptime monitor probe

### GET /api/config/health

- **Auth:** admin cookie
- **Purpose:** deeper health probe (backend-by-backend breakdown — KV, env store, connector registry) for the dashboard.

---

## /api/admin/\* — Admin surface

All routes in this group: admin cookie required (HttpOnly `kebab_admin_token` or legacy `mymcp_admin_token`). Non-GET requests additionally pass the Origin-header CSRF check (`src/core/auth.ts#checkCsrf`).

### GET /api/admin/status

- **Auth:** admin
- **Body:** none
- **Response:** diagnostics JSON — connector enable/disable reasons, env-var presence flags, uptime, KV reachability.
- **Use case:** dashboard `/config` overview tab.

### GET /api/admin/metrics

- **Auth:** admin
- **Response:** Phase 38 metrics — tool-call counts, p95 latency, error rate (per-tool + per-token aggregates from `src/core/logging.ts` ring buffer).

### GET /api/admin/health-history

- **Auth:** admin
- **Query:** `?hours=6` (optional window)
- **Response:** rolling health samples (persisted by the `/api/cron/health` job).

### GET|POST /api/admin/rate-limits

- **Auth:** admin
- **Query:** `?scope=all` for root operator (Phase 42 cross-tenant visibility)
- **GET:** current buckets (per-token, per-tenant)
- **POST:** reset a bucket (body: `{ token: string }`)

### GET|POST /api/admin/secrets

- **Auth:** admin
- **GET:** state of the secret store (S1): `{ state: "off" | "on" | "missing-key" | "wrong-key" | "bad-key", plaintext, sealed, unreadable[], message?, host }`. Never a value nor the master key.
- **POST:** `{ action: "migrate" }` encrypts the values still in clear; `{ action: "install-vercel" }` sets a new `DOGGYBRAIN_MASTER_KEY` through the Vercel API and redeploys (needs `VERCEL_TOKEN` + `VERCEL_PROJECT_ID`; the key is returned once); `{ action: "reset", confirm: "start over" }` drops the values a lost key sealed and creates a new data key (only when locked by another key).

### GET /api/admin/stats

- **Auth:** admin
- **Response:** aggregate request stats over 24h.

### POST /api/admin/call

- **Auth:** admin
- **Body:** `{ tool: string, params: Record<string, unknown> }`
- **Pipeline:** same as `[transport]` but bypasses the MCP wrapping — the dashboard uses this to invoke tools on behalf of the logged-in admin.
- **Tenant:** `x-kebab-tenant` header for per-tenant scoping.

### GET /api/admin/verify

- **Auth:** admin
- **Response:** admin-token-presence confirmation (used by dashboard pre-flight).

### GET|POST|DELETE /api/admin/devices

- **Auth:** admin, root scope only (`403 root_only` with a tenant).
- **GET:** `{ devices: DeviceRow[] }`. Each row carries the spec §7.4 fields (`access`, `deviceId`, `managed`, `tools`, `vaultWrite`, `vaultRead`, `profiles`, `suspendedAt`, `expiresAt`, `approvalTtlSeconds`, `budgets`) and, since lot A3, `activity` — for an `assist` device `{ lastCallAt, budget: [{ kind, used, limit }] }` (today's UTC usage of `outbound`, `proposals`, `external`, `egress`, `vaultWrites`), `null` at the other levels (AGT-11).
- **POST** `{ action, … }`: `rotate`, `rename`, `set-connectors`, `set-skill-tags`, `set-profile`, `set-profiles`, `set-write-allowed`, `set-access` (`read` | `memory` | `assist` | `full`; `assist` → `409 admin_token_assist` for a key that opens the dashboard), `set-tools`, `suspend`, `resume`, `set-expiry`, `set-vault-zones`, `invite` (the invite may carry `assist`), and (COS-01):
  - `preset-settings` `{ label, workFolder? }` → `{ preset, settings, existingFolder }`: what a "Chief of staff" device would get — level `assist`, the materialized tool list, `vaultWrite: ["Agents/<slug>/"]` (or `workFolder`, normalised), `approvalTtlSeconds`, `budgets`, `profiles: ["default", "cos-rules"]`. `existingFolder` is a top-level vault folder named like the label (any case), or `null`. Nothing is created.
  - `create-preset` `{ label, tools?, workFolder? }` → `{ token, tokenId, deviceId }`: creates that managed device (with `tools` when the owner edited the list, and `workFolder` as its write folder when given), and the empty `cos-rules` profile when missing. `409 admin_token_assist` when the device keys also open the dashboard. For both actions, a `workFolder` that is not a valid folder → `400 invalid_work_folder`; one holding `Memory/` or the profile note → `409 reserved_vault_zone`.
  - Profiles v3: `create-key` `{ label, profileId? }` → `{ token, tokenId, profileId }`, `create-preset` `{ label, tools?, workFolder?, profileId? }` → `{ token, tokenId, deviceId, profileId }` and `invite` `{ label, access?, profileId? }` → `{ url, nonce, expiresAt, access, profileId }`. With `profileId`: the profile must exist (else `400 invalid_profile`), the key is created at the profile's mode and bound to it (`tools`, `workFolder` and `access` are then ignored: the profile carries the settings), a failed bind revokes the new key and returns the error, and the action needs the browser session (`403` with a key in a header). `POST /api/welcome/device-claim` binds the redeemed device to the invite's profile and returns `profileId`; `422 profile_unavailable` when that profile is gone or refuses the device (the device is revoked).
  - `set-profile-id` `{ id (or tokenId), profileId: string | null }` → `{ ok: true }` (Profiles v3, PRF-02): binds the client to a profile and mirrors the profile's settings on its legacy fields (spec §4.5); `null` unbinds ("Custom settings"). **Browser session only** (`browserSessionStep`: `403 browser_session_required` with a key in an `Authorization` header). Unknown client or profile → `404 not_found`; an Asks first profile for a key that opens the dashboard → `409 admin_token_assist`.
  - On a client bound to a profile, `set-access`, `set-write-allowed`, `set-tools`, `set-vault-zones`, `set-profile`, `set-profiles`, `set-skill-tags` and `set-connectors` answer `409 { error: "uses_profile", profileId, message }`: change the profile instead.
- **GET** runs the profiles migration first (PRF-08); each row carries `profileId` (`null` = custom settings).
- **DELETE** `?tokenId=` revokes a device.

### /api/admin/profiles — Profiles v3

Root scope only (`403 root_only` with a tenant). Reads: admin (`withAdminAuth`). **Writes (POST, PATCH, DELETE): dashboard cookie of a same-origin browser session only** (`browserSessionStep`): a key in an `Authorization` header or `?token=` gets `403 browser_session_required`, so a client holding the admin key cannot widen its own profile (spec §4.1). Errors are always `{ error, message }` (plus `field` for a refused field). Every route runs the migration first (PRF-08). Spec: `docs/specs/profiles-cdc.md`.

- `GET /api/admin/profiles` → `{ profiles: ProfileSummary[], approvalMode: "link" | "confirm", defaultProfileId: "default" }`; `ProfileSummary = { id, name, role: string | null, mode: "full" | "assist" | "memory" | "read", custom: boolean, summary: string, origin: "builtin" | "owner" | "migration", connectors: string[] | null, clients: ClientRef[] }`; `ClientRef = { id, label, clientName, kind: "token" | "oauth", lastSeenAt, suspended, mainKey }`.
  - `custom`: the grid differs from the mode's starting point — a tool list, a group rule, or rules other than the ones the mode starts with (a new Asks first profile's preset rules do not count).
  - `summary`: one line for the profile's card, counted from the rules (minus the mode's starting ones), the group rules, the app list and the tool list, e.g. `"Asks before 1 tool · 1 blocked"`, `"Asks before 2 tools, 1 group · Only 3 apps"`; `"As its mode"` when nothing changes.
  - `ClientRef.label` is `"Main key"` for the main key when it has no label of its own (none, or the `unnamed` placeholder).
- `POST /api/admin/profiles` `{ name, mode, role?, …settings }` → `201 { profile: BrainProfile }`. Asks first (`assist`) starts from the chief-of-staff preset as the mode plus rules: **no tool list** (`tools: null`, so tools added later follow the mode), the rules where the preset differs from the mode's default (today `{ gmail_draft: "allow", notion_create: "allow", save_article: "blocked" }`), its budgets and preview lifetime, the work folder `Agents/<slug>/`, and — unless `contextDocs` is given — `contextDocs: ["default", "cos-rules"]` (the `cos-rules` instructions are created empty when missing). Sending `mode: "assist"` on a PATCH sets the same starting rules. At most 20 profiles (`409 too_many_profiles`); a deleted id is never reused.
- `GET /api/admin/profiles/:id` → `{ profile, clients: ClientRef[], contextDocs: [{ name, exists }] }`.
- `PATCH /api/admin/profiles/:id` partial `BrainProfile` (minus `id`, `origin`, dates; `rules` and `groupRules` each replace their whole map; sending `mode` resets the rules, the group rules and the mode's defaults) → `{ profile }` | `400 { error: "invalid_profile", message, field? }` | `409 { error: "admin_token_assist", message }` (Asks first on a profile used by a key that opens the dashboard — for `default`, the not-yet-bound main key counts). `approvalChannel: "client" | "inbox" | null` (in-client approval, spec §2.4: where held calls are approved; `null` / absent = `"client"`) is refused as `"client"` on an Asks first profile (`400`, `field: "approvalChannel"`) and dropped when a profile switches to Asks first. Rules are checked against the hard limits (spec §1.5). Every bound client's legacy fields are rewritten from the profile, rules and group rules that are not `allow` folded to the safe side (spec §4.5).
  - `groupRules?: { ["<connectorId>:read" | "<connectorId>:write"]: "allow" | "approval" | "blocked" }` (optional; absent = none; `null` or `{}` clears it): one rule for a connector's read-only tools (`:read`, tools that change nothing) or write tools (`:write`, `destructive` tools), including tools the connector gains later. Applied by the gate to a tool **without a rule of its own**: tool rule > group rule > mode default. The hard limits apply per tool as for a tool rule (a group rule that would break one for a tool is ignored for it; in confirm mode a group `approval` refuses the tool); they are not checked on save, since a group mixes tools. Unknown connector, malformed key or value → `400` with `field: "groupRules"`. The tools of "Your brain" follow the group of their own connector (e.g. `context:write`, `vault:write`).
- `DELETE /api/admin/profiles/:id` → `204` | `409 { error: "profile_in_use", message, clients }` (a non-revoked client uses it, suspended included) | `409 { error: "default_profile" }` | `404`.
- `GET /api/admin/profiles/:id/permissions` → `{ approvalMode, groups: PermissionConnector[] }`; `PermissionConnector = { id, label, enabled, configured, accountsSupported, accounts: [{ id, label }], read: ToolRow[], write: ToolRow[], readRule, writeRule }`, first the synthetic group `brain` ("Your brain": `my_context_update`, `memory_remember`, `memory_forget`, `skill_propose`, `skill_template_install`, `vault_write`, `vault_append`, `vault_move`, `save_article`), then every connector; `readRule` / `writeRule: "allow" | "approval" | "blocked" | null` are the stored group rules for `"<id>:read"` / `"<id>:write"` (`groupRules`; always `null` for `brain`); `ToolRow = { name, title, description, state, rule, locked, lockReason, ownApproval, unavailable }` with `state` / `rule` ∈ `allow` | `approval` | `blocked` — `rule` is the tool's own rule (`null` = its group's rule, else the mode's default, applies), `state` is the result with the group rule included.
- `POST /api/admin/profiles/:id/diff` `{ patch }` → `{ clients: [{ client: ClientRef, changes: [{ tool, from, to }] }], changes }`: the tools whose state the draft changes (validated like a PATCH; nothing is written).

`POST /api/oauth/authorize` (the consent page) requires `profileId` to approve (`400 invalid_profile` when absent or unknown); the client is bound to that profile when the code is exchanged. The older `label`, `skillTags`, `profile` and `access` fields are ignored. MCP `kebab_config` never changes a client's profile (all levels refused), and backups never write nor delete `brainprofile:*` keys, the full import included.

### GET|POST /api/admin/vault/reindex

Memory spec v2 (MSR-01/02). GET: the keywords index status (state, notes, passages, built / synced, job). POST `{ restart? }` (browser session): runs or resumes a full reindex for ~40 s; call again until `progress.finished`.

### GET|POST /api/admin/vault/semantic

Search by meaning (MSR-03/07). GET: `settings` (`enabled`, `provider`: `upstash` | `workers-ai`, `acceptedAt`, `minSimilarity`), `credentials` (booleans only, never values), `index` (hosted model, dimension, `problem` in plain words when the index does not fit the provider), `lexical` and `vector` status (notes, passages, sync, progress, `etaMs`, today's `quota`), `thresholds`, `lastEval`. POST (browser session): `{ action: "enable", provider, accept: true }` (refused without credentials, with an unsuitable index, or without `accept`), `{ action: "disable", forget? }` (`forget` deletes this instance's vectors), `{ action: "credentials", vars }` (only `UPSTASH_VECTOR_REST_URL`, `UPSTASH_VECTOR_REST_TOKEN`, `WORKERS_AI_ACCOUNT_ID`, `WORKERS_AI_API_TOKEN`; saved like connector credentials), `{ action: "threshold", minSimilarity: number | null }`.

### GET|POST /api/admin/vault/vector-reindex

The vector equivalent of `/reindex`. GET: vector index status. POST `{ restart? }` (browser session): one step (~15 s) of the progressive indexing, within the daily budget of updates; when work remains it goes on on the server after the response, link after link (`/continue`), so the page can be closed; `restart` deletes this instance's vectors first. 409 when search by meaning is off or not set up.

### POST /api/admin/vault/continue

Called by the instance itself, never by a person: the next link of a background job of Memory → Search (`{ task: "vector" | "eval" }`), authorised by the one-time token the previous link stored (`x-doggybrain-continue` header; 403 otherwise). Answers 202 and works after its response; the chain stops when the job is finished, paused or failed. The daily cron (`/api/cron/health`) also resumes an unfinished meaning indexing.

### GET /api/admin/vault/search-test?q=

The "Test a search" box: the first 10 notes for the owner (no read zone) with `foundBy`, section and a short passage, and `mode`: `relevant`, `nothing` (keywords + meaning below the threshold: show `weakLeads`) or `low` (keywords only below the threshold: the results, low confidence); the relevance `signals` and their thresholds, and `gate` (`meaning` when search by meaning is on and answering: the best similarity decides, keywords coverage only rescues a near-quote ≥ 0.8; `keywords` otherwise: coverage ≥ 0.35). The query goes to the vector provider when search by meaning is on.

### POST /api/admin/vault/search-eval

A resumable job (v0.1.34). POST `{ questions: [{ question, expected: path | path[] | null, lang?, kind?, category? }] }` (≤ 60; browser session) starts a measure, runs a first step and goes on on the server; `{ action: "step" }` resumes it, `{ action: "cancel" }` stops it. Every answer has `job` (`status`, `done`/`total` searches, the current `engine` and `question` number, `etaMs`); GET returns `job` and `lastEval`. When finished: for `keywords` and (when on) `keywords + meaning`, R@1/5/10, MRR, by category, negatives answered with confidence (`falsePositives`) and with low confidence (`lowConfidence`), latency p50/p95, `suggestedMinSimilarity`, and per question (`lastEval.perQuestion`, in the order pasted) the rank found, similarity, coverage and answer mode. Numbers only; the questions stay in the KV only while the job runs.

### GET|POST /api/admin/vault/storage

Memory spec v2, lot 2 (MST-01..03): Memory → Storage. GET: `active` (`kind`: `kv` | `github` | `drive`, `reason`: `setting` | `forced` | `github-credentials` | `default`), `envOverride` (`{ variable: "KEBAB_VAULT_BACKEND" | "GITHUB_PAT", kind }` when the environment decides, else `null`), `setting` (`kind`, `updatedAt`, `github: { repo, branch, root, tokenSaved }` — never the token, `drive: { account, folderId, folderName } | null`), `configured` (per storage), `kv` (notes, bytes), `google.accounts` (`slug`, `name`), `job` (the copy in progress, below). POST (browser session) `{ action, … }`:

- `github-repos { token? }` → `{ repos: [{ fullName, private, defaultBranch, canWrite }] }` — what GitHub returns for the pasted token (or the saved one); the token is not saved.
- `github-save { token?, repo, root? }` — checks the repository with the token, saves the token as `KEBAB_VAULT_GITHUB_TOKEN` (credential store) and `{ repo, branch: <default branch>, root }` in the setting. `400 invalid_folder` for a folder with `..` or under `.git*`/`.github`.
- `github-test` → `{ check: { ok, message, details } }` (reads the tree under the folder, checks push access).
- `drive-folders { account, parent? }` → `{ parent: { id, name }, folders: [{ id, name }] }` (`root` = My Drive); `drive-create { account, parent?, name }` → `{ folder }`; `drive-save { account, folderId }` → saves the folder, returns `access`: `full` | `app-files` | `read-only` | `none` | `unknown` (from the token's scopes); `drive-test` → `{ check }`.
- `use { kind }` — switches without copying, then starts a reindex (`409 env_override` when the environment decides, `400 not_configured`).
- `move-report { from, to, switchAfter? = true }` → `{ job }` in phase `compare` or `ready` with `report` (`sourceNotes`, `targetNotes`, `toCopy`, `bytesToCopy`, `conflicts`, `toCompare`, `unchanged`, `skipped`, `tooLarge`, `samples`). Nothing is written. `409 busy` while a copy runs; `409 env_override` with `switchAfter` when the environment decides.
- `move-start` → starts the copy and runs a first step; `move-step` → continues for ~40 s (phases `copy` → `switch` → `index` → `done`; `progress`: `done`, `total`, `copied`, `replaced`, `keptAside`, `unchanged`, `failed`; `failures` ≤ 50; `index` progress of the reindex); `move-cancel` → forgets the job (copied notes stay). Errors: `google_drive` (Google refused: reconnect with storage access), `github_token_invalid`, `github_forbidden`, `github_repo_not_found`.

### GET|POST /api/admin/brain/export

"Take your brain to go" (`src/core/brain-file.ts`). GET → `{ summary }`: `counts` per category (`about`, `skills`, `memory` (facts), `notes`, `profiles`, `customTools`, `api`, `connectors`, `settings`, `clients`, `secrets`), `memoryNotes`, `notes` (`storage`, `canReference`, `where`, `bytes`), `secretsAvailable`, `secretNames` (names only, never values), `version`. POST (browser session) `{ notes: "include" | "reference", includeSecrets?: boolean, passphrase?: string }` streams `doggybrain-<date>.dbrain` (a zip: `manifest.json` with format `doggybrain-brain`, version and per-file SHA-256; `brain/*.json`; `notes/index.json` and `notes/part-NNNN.json` (≤ 1 MB, ≤ 200 notes each); `secrets.json` only with `includeSecrets`, scrypt + AES-256-GCM). `"reference"` applies to a GitHub / Drive storage only (the notes stay there). `400 weak_passphrase` under 10 characters. See docs/SECURITY.md §3f.

### GET|POST /api/admin/brain/import

"Bring your brain" (`src/core/brain-import.ts`). The browser opens the `.dbrain` file and sends it one data file at a time (each ≤ 3 MB, body ≤ 4 MB). GET → `{ job, storage, reconnect }`: the import in progress or the last one (`phase`: `importing` | `index` | `done`, `strategy`, `done` (files applied), `next`, `cursor` inside a notes part, `results` per category `{ added, replaced, kept, unchanged, failed }`, `warnings`, `reconnect`, `index`), the storage in use here, the AI clients to connect again (labels). POST (browser session) `{ action, … }`:

- `inspect { manifest, path?, content?, passphrase? }` → checks the manifest (`400 not_brain`, `400 version` for a newer format, `400 invalid`), then one file against its checksum (`400 checksum`) → `{ report: { category, label, total, added, unchanged, conflicts, skipped, samples, notes } }`. `secrets.json` needs the passphrase (`400 wrong_passphrase`). Writes nothing.
- `start { manifest, strategy: "keep" | "replace" }` → `{ job }`. Same file id as an unfinished job: resumes it; another file: `409 busy` (cancel first).
- `apply { path, content, passphrase?, skip? }` → `{ job }` — the file `job.next` names (`409 out_of_order` otherwise). Order: about, skills, custom tools, API connections, connector settings, secrets (`skip: true` leaves them out), settings, notes parts, profiles, clients. A notes part stops after ~40 s with `cursor` set: send it again.
- `step` → rebuilds the search index (phase `index` → `done`).
- `cancel` → forgets the job (what is imported stays); `reconnect-clear` → empties the "AI clients to connect again" list.

### GET /api/admin/approvals

- **Auth:** admin (`withAdminAuth`), root scope only.
- **Response:** `{ pending: [entry + requester + approvalUrl + preview?], history: [entry + requester] }`, newest first. An entry is the approval index (`approvals:index:<id>`, root namespace): `{ id, tool, deviceId, requestedBy, tenant, status, createdAt, expiresAt, decidedAt?, consumedAt?, profileName?, clientName? }`, `status` ∈ `pending` | `approved` | `consumed` | `rejected` | `expired` — **never** the message text. `requester = { profileName: string | null, clientLabel: string | null, clientName: string | null, toolTitle: string | null, effect: "outbound" | "external" | "memory" | "open" | "read" }`: the requester's profile (stored at request time, else the profile its client uses now), the client's label in Doggybrain, the app it said it was (OAuth client name, clientInfo or User-Agent), the tool's human title (as the permission grid shows it; `null` for an unknown tool), and the tool's class — `"outbound"` reaches other people (sends, invites), so the Inbox can group the other approvals apart; `"open"` for a tool the registry no longer knows. `approvalUrl` is the signed `/approve/<id>` link, given to the owner only. Entries are kept 30 days after expiry. Used by the **Approvals** tab (AGT-07).

### GET /api/config/proposals

- **Auth:** admin (`withAdminAuth`).
- **Response:** `{ proposals: [{ proposal, title, decision, status, current?, currentError?, conflict }], stats }`, newest first. `title` is what the proposal changes, in one line: `"Add to About you"` / `"Rewrite About you"` (the `default` document), `'Add to the instructions "cos-rules"'` (another document), `'New fact on "…"'`, `'New skill "…"'` (`proposalTitle`, src/core/proposal-text.ts — client-safe, the Inbox may call it too).

### GET /api/admin/audit/devices

- **Auth:** admin (`withAdminAuth`), root scope only.
- **Query:** `deviceId` (optional, one device), `limit` (default 200, max 1000).
- **Response:** `{ events: [{ id, deviceId, at, kind, tool?, effect?, outcome, target?, reason? }] }`, newest first. `kind` ∈ `tool_call` | `approval` | `proposal` | `egress`; `target` is content-free (note path, hostname, `preview:<id>`, proposal id). Retention: 90 days, 14 for plain reads (AGT-07).

### POST /api/approvals/:id

- **Auth:** dashboard cookie of a same-origin browser session only (`browserSessionStep`: no `Authorization`, no `?token=`), admin, link signature in the body; refused for a session whose key is an `assist` device (AGT-05).
- **Body:** `{ decision: "approve" | "reject", sig, tenant? }`. Reject deletes the stored payload and marks the approval index `rejected` (the trace stays).

### MCP transport: `preview_id` for an `assist` device

For an `assist` caller, every `outbound` tool without its own approval step (`calendar_*` writes, `github_create_issue`, `github_update_issue`, `github_add_comment`, `linear_create_issue`, `linear_update_issue`) gets an optional `preview_id` in its `tools/list` schema. First call → `{ approval_required: true, executed: false, preview_id, expires_at, next_step }` (no link); call with an approved `preview_id` → the stored arguments run once (`approval.ignored_arguments` lists what was ignored). Refusals: `error_approval_pending`, `error_approval_already_used`, `error_approval_other_device`, `error_approval_not_found`, `error_budget_exhausted`, `error_budget_unavailable`. Other levels see the unchanged schema and execute directly. An `assist` request over `KEBAB_RATE_LIMIT_RPM` gets `429` even when instance rate limiting is off.

---

## /api/projections/[format] — Agent instructions from the device's profiles

### GET /api/projections/:format

- **Auth:** MCP token in `Authorization: Bearer <token>` only (no `?token=`, no cookie). A revoked, suspended or expired device, a managed token without an entry, an unknown token → `401`; an `assist` or managed token with a tenant header → `403`. Rate limited like the MCP endpoint (`assist`: always).
- **Formats:** `claude-md` (`CLAUDE.md`, Claude Code), `agents-md` (`AGENTS.md`), `soul-md` (`SOUL.md`, Hermes: identity, the rules profiles, the contract), `user-md` (`USER.md`, Hermes: the owner's profile, the first bound profile). Anything else → `404`.
- **Response:** `text/markdown`, `Cache-Control: no-store`. The profiles bound to the token (device `profiles`, else `profile`, else `default`), each under `# Profile: <name>`, then a generated `# Doggybrain contract`: startup sequence (`my_context`, then `state.md` and `inbox.md` in the device's zone), proposal rule (`memory_remember`, `my_context_update`, `skill_propose`), approval rule (`preview_id`, Doggybrain → Inbox, never relay a link), working zone, untrusted content. Never a token or a configuration value (COS-02).

---

## /api/welcome/\* — First-run mint flow

The first-run path. `INSTANCE_MODE=personal` deploys with no `MCP_AUTH_TOKEN` set redirect to `/welcome`. These endpoints provision the operator's admin token.

### GET /api/welcome/status

- **Auth:** PUBLIC (first-run is public by definition)
- **Response:** `{ bootstrap: boolean, storage: string, ... }` — which step the flow is on.

### POST /api/welcome/claim

- **Auth:** first-run claim signature (signed via `src/core/signing-secret.ts`)
- **Body:** `{ step: string, ... }` — progress ack
- **Pipeline:** rate-limit gate (Phase 41)
- **Response:** signed claim cookie + next-step state.

### POST /api/welcome/init

- **Auth:** first-run claim cookie (set by `/api/welcome/claim`)
- **Body:** `{ token: string }` — operator-provided MCP token
- **Pipeline:** rehydrate → first-run gate → bodyParse → csrf
- **Response:**
  - 200 `{ ok: true, token: "<minted>" }` — winner
  - 409 `{ error: "already_minted" }` — race loser (no token echo; Phase 46)
- **Degraded-mode contract:** arbitration is atomic on Upstash (SET NX EX), serialized on FilesystemKV, unprotected in no-KV dev. See [HOSTING.md § Degraded-mode contract](HOSTING.md).
- **No env write:** the minted main key stays in the bootstrap / KV. The former "auto-magic" path (write `MCP_AUTH_TOKEN` to the Vercel env vars and redeploy when `VERCEL_TOKEN` was set) is gone: it led to a 503 after the redeploy (D-02). The response always carries `autoMagic: false`.

### POST /api/welcome/test-mcp

- **Auth:** first-run claim cookie OR admin cookie
- **Body:** `{ token: string }`
- **Purpose:** validate that the token authenticates against `/api/[transport]` — dashboard "Test MCP" button.
- **Response:** `{ ok: boolean, details: string }`.

### GET|POST /api/welcome/starter-skills

- **Auth:** admin, or the first-run claim cookie while the instance is not initialized
- **GET:** `{ skills: [{ id, name, title, description, icon, tags, status, installed }] }` — the ritual templates (`content/skill-templates/`).
- **POST:** `{ id }` → `{ ok, id, name, action: "created" | "updated" | "unchanged" }` — installs one template through the regular skills import (versioned, never duplicated). Unknown id → 404.
- **Purpose:** start with a ritual during welcome.

---

## /api/setup/\* — Connector setup

Used by the dashboard's connector-credential wizard. These routes test + persist connector creds through `src/core/credential-save.ts`: the KV credential store (Upstash, or the filesystem KV `data/kv.json` of a local / Docker instance), or the Vercel env API on Vercel without a KV. Nothing writes `.env` or `process.env` at runtime (D-02).

### POST /api/setup/test

- **Auth:** admin cookie
- **Body:** `{ connectorId: string, credentials: Record<string, string> }`
- **Pipeline:** admin auth + CSRF
- **Behavior:** loads the connector manifest via `loadConnectorManifest(id)` (Phase 43 escape hatch) and calls `testConnection(credentials)`. Returns `{ ok, details }`.

### POST /api/setup/save

- **Auth:** admin cookie
- **Body:** `{ connectorId: string, credentials: Record<string, string> }`
- **Behavior:** persists settings through `saveOwnerCredentials()` (KV, never `.env`); refuses `MCP_AUTH_TOKEN` / `ADMIN_AUTH_TOKEN` and the storage location keys, which are read at boot only.

---

## /api/config/\* — Dashboard UI backend

The dashboard at `/config` is an SPA; these are its data-plane endpoints. All gated by admin cookie + CSRF on mutations.

### GET /api/config/context

- **Auth:** admin
- **Response:** current `KEBAB_CONTEXT_PATH` + the markdown body of the context file.

### GET|PUT /api/config/env

- **Auth:** admin
- **GET:** env-var inventory; every secret value is replaced by a fixed placeholder (S1: secrets are write-only — there is no `?reveal`). `locked`: saved values this instance cannot decrypt (reconnect needed).
- **PUT:** `{ updates: Record<string, string> }` — writes through EnvStore.

### GET /api/config/env-export

- **Auth:** admin
- **Response:** `.env`-formatted export of the settings; secrets are listed by name only (`# KEY=`), never with their value.

### GET /api/config/logs

- **Auth:** admin
- **Query:** `?tenantId=<id>` or `?scope=all` (Phase 48 ISO-02 root-operator tenant selector)
- **Response:** last N tool-call logs with status, duration, token-id. Ring buffer is tenant-scoped since Phase 48.

### POST /api/config/update

- **Auth:** admin
- **Body:** `Partial<InstanceConfig>` (displayName / timezone / locale / contextPath)
- **Behavior:** routes to `saveInstanceConfig()` — KV write + `env.changed` emit.

### GET|POST /api/config/auth-token

- **Auth:** admin
- **GET:** `{ hasToken: boolean, tokenId: string }` (first 8 hex of sha256)
- **POST:** `{ rotate: true }` — regenerates `MCP_AUTH_TOKEN`, returns new token (shown once).

### GET /api/config/tool-toggle-list

- **Auth:** admin
- **Query:** `x-kebab-tenant` header optional — tenant-scoped toggles since Phase 42.
- **Response:** per-connector per-tool enable/disable state.

### POST /api/config/tool-toggle

- **Auth:** admin
- **Body:** `{ connectorId: string, toolName: string, enabled: boolean }`

### GET /api/config/tool-schema

- **Auth:** admin
- **Query:** `?tool=<name>`
- **Response:** Zod schema as JSON (for dashboard form generation).

### GET /api/config/sandbox

- **Auth:** admin
- **Purpose:** SSE stream of tool-invocation events (dashboard "Sandbox" tab live log).

### GET /api/config/storage-status

- **Auth:** admin
- **Response:** storage-mode detection (Phase 38 `src/core/storage-mode.ts`) — Upstash/Filesystem/Memory/Auto-magic.

### GET|POST|DELETE /api/config/skills/\*

- **Auth:** admin
- **Endpoints:**
  - `GET /api/config/skills` — list skills
  - `POST /api/config/skills/import` — import skill bundle
  - `GET /api/config/skills/:id` — read one
  - `PUT /api/config/skills/:id` — update
  - `DELETE /api/config/skills/:id` — remove
  - `POST /api/config/skills/:id/refresh` — reload from vault
  - `GET /api/config/skills/:id/export` — download as Markdown (`?format=zip` Agent Skill, `?format=relay` relay skill)
  - `GET /api/config/skills/export-all` — whole library as an Agent Skills `.zip`
  - `POST /api/config/skills/bundle-import` — import `SKILL.md` / `.zip` (preview → save)
  - `GET|POST /api/config/skills/templates` — ritual templates with install status; `POST { id }` installs one
  - `GET /api/config/skills/relay-master[?tag=]` — master relay `.zip` (`kebab-house/SKILL.md`), optionally limited to one tag
  - `GET /api/config/skill-versions` — version history
  - `POST /api/config/skill-rollback` — rollback to a version

---

## /api/auth/google/\* — OAuth flow

Google OAuth is handled specially (not a regular connector credential form) because of the state parameter + PKCE handshake.

### GET /api/auth/google

- **Auth:** admin cookie
- **Response:** 302 redirect to Google's OAuth consent URL.
- **Sets cookie:** `mymcp_oauth` (state + PKCE verifier — HttpOnly, 10 min Max-Age). This cookie name is grandfathered per [tests/contract/no-stray-mymcp.test.ts](../tests/contract/no-stray-mymcp.test.ts).

### GET /api/auth/google/callback

- **Auth:** `mymcp_oauth` cookie + state param match
- **Query:** `?code=<auth_code>&state=<csrf>`
- **Behavior:** exchanges auth code → refresh_token + access_token; writes to EnvStore; redirects back to `/config?tab=connectors`.

---

## /api/storage/\* — Storage backend operations

### GET /api/storage/status

- **Auth:** admin
- **Response:** backend detection + KV reachability.

### POST /api/storage/migrate

- **Auth:** admin
- **Body:** `{ from: string, to: string }`
- **Behavior:** data migration between backends (rarely run).

### POST /api/storage/import

- **Auth:** admin
- **Body:** multipart upload — backup JSON from `/api/admin/status?export=1`.

---

## /api/webhook/[name] — Inbound webhooks

### POST /api/webhook/:name

- **Auth:** per-webhook HMAC signature in `x-hub-signature-256` or equivalent header (verified in `src/connectors/webhook/manifest.ts`).
- **Rate limit:** Phase 41 added a gate (previously unprotected).
- **Body:** arbitrary JSON (the sender's shape).
- **Behavior:** forwards to the connector's `onReceive` handler, which may post to Slack or append to Vault.
- **Config:** `KEBAB_WEBHOOKS=name1,name2,...` (legacy `MYMCP_WEBHOOKS` still read).

---

## /api/cron/health — Scheduled probe

### GET /api/cron/health

- **Auth:** `Authorization: Bearer $CRON_SECRET` (what Vercel Cron sends when the project defines `CRON_SECRET`). Without `CRON_SECRET`: loopback requests, and on Vercel the daily Vercel Cron call (user agent `vercel-cron/…`) at most once per 20 h, answered without detail (D-07, `src/core/cron-status.ts`). Each run, and each refused Vercel Cron call, is shown in Settings → Health → Scheduled jobs. Same rules for `/api/cron/update-check`.
- **Pipeline:** rate-limit gate (Phase 41 — prevents abuse even with the secret).
- **Behavior:** persists a health-history sample into KV; fires the `KEBAB_ERROR_WEBHOOK_URL` alert on degraded state.

---

## Route index

<!-- routes:start (generated by scripts/check-doc-counts.ts --write) -->

120 route handlers under `app/`.

| Route | Methods |
| ----- | ------- |
| `/.well-known/oauth-authorization-server` | GET, OPTIONS |
| `/.well-known/oauth-protected-resource` | GET, OPTIONS |
| `/.well-known/oauth-protected-resource/api/mcp` | GET, OPTIONS |
| `/api/[transport]` | GET, POST, DELETE |
| `/api/admin/approvals` | GET |
| `/api/admin/assistants` | GET |
| `/api/admin/audit/devices` | GET |
| `/api/admin/audit/unipile` | GET |
| `/api/admin/brain/export` | GET, POST |
| `/api/admin/brain/import` | GET, POST |
| `/api/admin/browserbase/linkedin-context` | POST |
| `/api/admin/call` | POST |
| `/api/admin/connector-status` | GET |
| `/api/admin/custom-tools` | GET, POST |
| `/api/admin/custom-tools/[id]` | GET, PUT, DELETE |
| `/api/admin/custom-tools/[id]/rollback` | POST |
| `/api/admin/custom-tools/[id]/runs` | GET |
| `/api/admin/custom-tools/[id]/test` | POST |
| `/api/admin/custom-tools/[id]/versions` | GET |
| `/api/admin/devices` | GET, POST, DELETE |
| `/api/admin/health-history` | GET |
| `/api/admin/inbox/summary` | GET |
| `/api/admin/metrics` | GET |
| `/api/admin/metrics/errors` | GET |
| `/api/admin/metrics/kv-quota` | GET |
| `/api/admin/metrics/latency` | GET |
| `/api/admin/metrics/ratelimit` | GET |
| `/api/admin/metrics/requests` | GET |
| `/api/admin/metrics/unipile-quotas` | GET |
| `/api/admin/metrics/unipile-quotas/summary` | GET |
| `/api/admin/profiles` | GET, POST |
| `/api/admin/profiles/[id]` | GET, PATCH, DELETE |
| `/api/admin/profiles/[id]/diff` | POST |
| `/api/admin/profiles/[id]/permissions` | GET |
| `/api/admin/profiles/[id]/preview` | GET |
| `/api/admin/rate-limits` | GET |
| `/api/admin/registry/tool-names` | GET |
| `/api/admin/secrets` | GET, POST |
| `/api/admin/sign-out` | POST |
| `/api/admin/stats` | GET |
| `/api/admin/status` | GET |
| `/api/admin/unipile/cache/urn` | DELETE |
| `/api/admin/vault` | GET, POST |
| `/api/admin/vault/continue` | POST |
| `/api/admin/vault/reindex` | GET, POST |
| `/api/admin/vault/search-eval` | GET, POST |
| `/api/admin/vault/search-test` | GET |
| `/api/admin/vault/semantic` | GET, POST |
| `/api/admin/vault/storage` | GET, POST |
| `/api/admin/vault/vector-reindex` | GET, POST |
| `/api/admin/verify` | GET |
| `/api/approvals/[id]` | POST |
| `/api/auth/google` | GET |
| `/api/auth/google/callback` | GET |
| `/api/config/accounts` | GET, POST, DELETE |
| `/api/config/accounts/default` | PUT |
| `/api/config/api-connections` | GET, POST |
| `/api/config/api-connections/[id]` | GET, PATCH, DELETE |
| `/api/config/api-connections/[id]/test` | POST |
| `/api/config/api-tools` | GET, POST |
| `/api/config/api-tools/[id]` | GET, PATCH, DELETE |
| `/api/config/api-tools/parse-curl` | POST |
| `/api/config/api-tools/sample` | POST |
| `/api/config/auth-token` | GET |
| `/api/config/available-tools` | GET |
| `/api/config/context` | GET, PUT |
| `/api/config/env` | GET, PUT |
| `/api/config/env-export` | GET |
| `/api/config/export` | GET, POST |
| `/api/config/health` | GET |
| `/api/config/hub` | GET, POST |
| `/api/config/logs` | GET |
| `/api/config/memory` | GET, DELETE |
| `/api/config/profiles` | GET, POST, PUT, DELETE |
| `/api/config/proposals` | GET |
| `/api/config/proposals/[id]` | POST |
| `/api/config/proposals/batch` | POST |
| `/api/config/sandbox` | POST |
| `/api/config/skill-rollback` | POST |
| `/api/config/skill-versions` | GET |
| `/api/config/skills` | GET, POST |
| `/api/config/skills-sync-targets` | GET |
| `/api/config/skills/[id]` | GET, PATCH, DELETE |
| `/api/config/skills/[id]/export` | GET |
| `/api/config/skills/[id]/files` | GET, PUT |
| `/api/config/skills/[id]/refresh` | POST |
| `/api/config/skills/[id]/sync` | POST |
| `/api/config/skills/bundle-import` | POST |
| `/api/config/skills/export-all` | GET |
| `/api/config/skills/import` | POST |
| `/api/config/skills/relay-master` | GET |
| `/api/config/skills/templates` | GET, POST |
| `/api/config/storage-status` | GET |
| `/api/config/tool-schema` | GET |
| `/api/config/tool-toggle` | POST |
| `/api/config/tool-toggle-list` | GET |
| `/api/config/update` | GET, POST |
| `/api/config/usage` | GET |
| `/api/cron/health` | GET |
| `/api/cron/update-check` | GET |
| `/api/health` | GET |
| `/api/oauth/authorize` | POST |
| `/api/oauth/register` | POST, OPTIONS |
| `/api/oauth/revoke` | POST, OPTIONS |
| `/api/oauth/token` | POST, OPTIONS |
| `/api/projections/[format]` | GET |
| `/api/setup/save` | POST |
| `/api/setup/test` | POST |
| `/api/skills/bundle` | GET |
| `/api/storage/import` | POST |
| `/api/storage/migrate` | POST |
| `/api/storage/status` | GET |
| `/api/unipile/webhook` | POST |
| `/api/webhook/[name]` | POST |
| `/api/welcome/claim` | POST |
| `/api/welcome/device-claim` | POST |
| `/api/welcome/init` | POST |
| `/api/welcome/starter-skills` | GET, POST |
| `/api/welcome/status` | GET |
| `/api/welcome/test-mcp` | POST |

<!-- routes:end -->

---

## See also

- [CONNECTORS.md](CONNECTORS.md) — the connectors and their tools, plus the Pipeline conceptual model.
- [CONNECTOR-AUTHORING.md](CONNECTOR-AUTHORING.md) — zero-to-live walkthrough for adding your own.
- [HOSTING.md](HOSTING.md) — deployment modes + degraded-mode contract.
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — FAQ + the 17 catalogued bugs from v0.10 hardening.
- [SECURITY-ADVISORIES.md](SECURITY-ADVISORIES.md) — SEC-\* findings timeline.
- [CONTRIBUTING.md](CONTRIBUTING.md) — coverage philosophy + dev loop.

---

_This is a living document — rough edges are filed as issues rather than blocking releases._
