---
title: Storage modes & data persistence
summary: Where Doggybrain keeps your credentials and skills, and how to pick the right backend
order: 25
---

## What is storage in Doggybrain?

Doggybrain keeps three kinds of data alive between requests: **connector credentials** (the API keys you paste into `/config → Connectors`), **skills** (the prompt templates you write or compose), and **runtime settings** (timezone, display name, per-tool toggles). Without a GitHub repository, the **memory vault** lives here too (`vault:note:*` keys and a `vault:index`) — see the Memory Vault section of the connectors guide. Everything else — logs, caches, MCP session state — is in-memory and disposable.

That data has to live somewhere. Doggybrain picks one of three backends at boot, based on what's available in your environment. The pick is not a setting — it's a detection. If Upstash Redis is reachable, it uses Upstash. Otherwise it falls back to the local filesystem. Otherwise it runs read-only from env vars only. The current mode is shown in **Settings → Storage** as a coloured badge: `Upstash Redis ✓`, `Filesystem ✓`, `Filesystem (temporary) ⚠`, `Static ⚠`, or `KV unreachable ✗`.

Knowing which mode you're in matters because each one has a different durability story. The wrong mode for your deploy means saved credentials silently vanish, skills disappear after a redeploy, or every change requires editing Vercel env vars by hand.

## The three modes

### KV (Upstash Redis)

**When picked**: `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set and the ping check succeeds.

**What works**: every save is instant and survives cold starts, redeploys, and multi-instance scaling. Migration from file mode is one click in the dashboard. Backups via `npm run backup:export` (operator CLI). Free Upstash tier is plenty for a personal instance.

**What breaks**: nothing inherent. If Upstash is misconfigured (wrong token, deleted database, network blocked), Doggybrain flips to a `kv-degraded` state instead of silently writing to the wrong place — you'll see `KV unreachable ✗` and the dashboard refuses to save.

**When to upgrade**: this is the upgrade target. You don't go beyond KV for a personal instance.

### File (filesystem)

**When picked**: no Upstash, but the OS gives Doggybrain a writable directory (`./data` locally, `/tmp` on Vercel, the volume you mounted in Docker).

**What works**: instant local saves, no network round-trip, no extra signup. Perfect for `npm run dev` and single-instance Docker with a mounted volume.

**What breaks**:

- **On Vercel**: `/tmp` is wiped on every cold start (typically every 15–30 minutes of inactivity, and on every redeploy). Saves look like they worked, then silently disappear. Doggybrain detects this case and shows the badge as `Filesystem (temporary) ⚠` — see "The Vercel /tmp trap" below.
- **Multi-instance**: each replica has its own filesystem, so saves on one don't propagate. Use KV for multi-instance.

**When to upgrade**: moving to Vercel, or scaling Docker beyond one container. Migration is one click from **Settings → Storage**.

### Static (env-vars only)

**When picked**: no Upstash, no writable filesystem (e.g. Vercel deploys where `/tmp` has been removed, or read-only containers).

**What works**: connectors still activate from env vars. The MCP endpoint serves tools normally.

**What breaks**: the dashboard cannot save anything. Every credential, every skill, every setting must go through Vercel's env var UI followed by a redeploy. No `/config` quality of life.

**When to upgrade**: as soon as you can. Static is a fallback, not a destination. Add Upstash and the badge flips automatically.

## The Vercel /tmp trap

This is the failure mode that prompted the v3 storage UX rework, and it's still the single most common gotcha.

When you click "Deploy with Vercel" and skip the Upstash integration, Doggybrain boots, finds no `UPSTASH_REDIS_REST_URL`, then finds that `/tmp` is writable, then picks **File mode** pointing at `/tmp` (the file `/tmp/mymcp-kv.json`). The dashboard works. You save your Notion token. The Connectors tab shows ✓. You move on.

15 minutes later, the function cold-starts. Vercel wipes `/tmp`. The next dashboard load shows your Notion token gone. There's no error, no warning, no log entry — the data was written successfully, then the storage layer got recycled.

**Doggybrain v3 detects this case explicitly.** When the runtime is on Vercel and the data dir lives under `/tmp`, the storage layer marks itself `ephemeral: true` and the dashboard shows:

- A `Filesystem (temporary) ⚠` badge in the account menu and in Settings → Storage
- A red `FileEphemeralWarningCard` at the top of Settings → Storage with a 3-step Upstash setup
- An orange storage step in the Welcome wizard with three explicit choices (set up Upstash, switch to env-vars-only mode, or accept the limitation)

We don't silently fall back to env-vars-only because that hides a real problem from the user. We don't silently write to a non-ephemeral location because there isn't one on Vercel. We make the trade-off visible and let you choose.

## Picking the right mode for your deploy

| Deploy                                   | Recommended mode | Setup                                                                              |
| ---------------------------------------- | ---------------- | ---------------------------------------------------------------------------------- |
| Vercel personal instance                 | **KV**           | Add the [Upstash integration](https://vercel.com/integrations/upstash) (free tier) |
| Vercel showcase / demo (no saves needed) | **Static**       | Set credentials as Vercel env vars only — no `/tmp` writes                         |
| Docker, single container                 | **File**         | Mount a volume at `/app/data` — `docker run -v doggybrain-data:/app/data ...`           |
| Docker, multiple replicas                | **KV**           | Same Upstash setup, each replica reads/writes the same store                       |
| Local development                        | **File**         | Default — writes to `./data/`, gitignored                                          |

The dashboard tells you which mode you're in and links to the right upgrade path. You don't pick by editing a config file — you pick by setting (or not setting) the right env vars.

## Migrating between modes

### File → KV

1. Provision Upstash and add `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` to your environment
2. Restart Doggybrain (redeploy on Vercel, `docker compose restart` on Docker, ctrl-C + `npm run dev` locally)
3. Open **Settings → Storage**. The badge now shows `Upstash Redis ✓` and a "Migrate from file" expand-section appears under "KV is healthy"
4. Click **Preview & migrate**. The modal shows what will be added/updated/skipped. Existing KV values are preserved unless overwritten by file values.
5. Confirm. Done.

### KV → File

There's no UI for this — it's the wrong direction for a personal Vercel instance. If you genuinely need to back up KV to disk (e.g. moving from Vercel to self-hosted Docker), use:

```bash
# Operator CLI — run with the instance's KV credentials in the environment.
# Includes secrets (connector credentials, bootstrap token): treat the file as a credential.
npm run backup:export > backup.json
# Redacted, shareable variant:
npx tsx scripts/backup.ts export --no-secrets > backup-redacted.json
```

Then start the new instance with file storage and run `npm run backup:import backup.json`.

> The `mcp_backup_export` / `mcp_backup_import` MCP tools are disabled by default since the 2026-11 security audit (any MCP token could otherwise dump every stored secret). Set `KEBAB_MCP_BACKUP_TOOLS=1` to re-enable them; even then they never export or import credentials, first-run material or AI client keys.

### KV-degraded recovery

If the badge flashes `KV unreachable ✗`, Doggybrain can reach the env vars but the Upstash ping fails. Common causes:

- Token rotated in Upstash but not updated in Vercel
- Upstash database paused (free tier auto-pauses after long inactivity — open the [Upstash console](https://console.upstash.com) and resume)
- Network policy blocking Upstash from your Docker host

The dashboard refuses to save in this state by design. Fix the connectivity, click **Recheck**, and the mode flips back to `Upstash Redis ✓` without a restart.

## Where your notes live (Memory → Storage)

The storage modes above are about Doggybrain's own data. Your **notes** (the memory vault) can live in one of three places, chosen in **Memory → Storage**:

| Storage                           | Good for                     | Obsidian                                         |
| --------------------------------- | ---------------------------- | ------------------------------------------------ |
| **Doggybrain database** (default) | Nothing to set up            | No                                               |
| **GitHub repository**             | Full history of every change | Yes: clone the repository, plugin _Obsidian Git_ |
| **Google Drive**                  | No GitHub account needed     | Yes: Google Drive for desktop                    |

If your host sets `KEBAB_VAULT_BACKEND`, or `GITHUB_PAT` and `GITHUB_REPO`, that choice wins and the screen says so; remove the variables and redeploy to choose in the dashboard.

### GitHub repository

1. On GitHub, create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with access to **one repository** and the permission **Contents: Read and write**.
2. In Memory → Storage → GitHub repository → **Set up**, paste it, click **Show my repositories**, pick the repository, and optionally a folder of it that holds the notes.
3. **Save** (the token is stored with your other credentials and never shown again), then **Test access**.

### Google Drive

Doggybrain uses the Google account of the Google Workspace connector, which only has read access to Drive by default.

1. Connect Google with storage access: Memory → Storage → Google Drive → **connect Google with storage access** (or open `/api/auth/google?storage=full`). Google asks you to agree to "See, edit, create and delete all of your Google Drive files". If your Google Cloud app is in testing mode, add the Drive API to the project and your address as a test user.
2. Copy the refresh token shown at the end and paste it in **Connectors → Google Workspace** (edit your account; the client ID and secret stay the same).
3. Back in Memory → Storage → Google Drive, **Choose a folder** (or create one), then **Use “…”**. **Test access** says what Doggybrain may do.

Prefer narrower access? `/api/auth/google?storage=file` lets Doggybrain change only the files it created itself. That is enough for a folder only Doggybrain writes to; notes Obsidian adds would stay read-only for Doggybrain.

Doggybrain only touches the chosen folder: sub-folders become note folders (`Projects/acme.md`), deleted notes go to the Drive trash, Google Docs in the folder are ignored.

### Moving your notes

**Move your notes** copies them from one storage to another, in any direction:

1. **Check what will be copied**: a report of new notes, notes that differ in both, identical notes, and files that are not notes. Nothing is written yet.
2. **Copy my notes**: the copy runs while the page is open and continues when you come back. Nothing is ever deleted or changed in the source. When a note differs in both, both versions are kept: the newer one at its place, the other in `Conflicts/<date>/` in the destination.
3. With **Use it once copied** (the default), Doggybrain then switches to the new storage and rebuilds its search index from it.

**Use without copying** switches directly; the notes already in the old storage stay there.

### With Obsidian

Doggybrain and Obsidian then write the same files. Doggybrain never overwrites a note that changed since it last read it (it checks the version and asks your AI client to read the note again), and it notices notes changed in Obsidian at the next search (at most once an hour) or right away with Memory → Search → **Reindex**. Let the sync finish before editing a note your assistant is working on.

## What if my saves disappeared?

Most likely you were in `Filesystem (temporary)` mode on Vercel and a cold start wiped `/tmp`. Recovery:

1. Check **Settings → Storage**. If the badge is orange/amber, that's the cause.
2. Set up Upstash (the in-tab walkthrough takes ~2 minutes).
3. Re-paste your credentials in `/config → Connectors`. They'll persist this time.

If the badge is green and saves still disappeared, that's a real bug — please [open an issue](https://github.com/Yassinello/doggybrain/issues) with your storage status JSON (Settings → Storage shows mode, latency, and counts you can copy in).

See also: [Troubleshooting](#troubleshooting) for the specific badge states, [Connector setup](#connectors) for where credentials end up.
