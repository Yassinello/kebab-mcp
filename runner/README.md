# Doggybrain Runner — R0 prototype

Lot R0 of the [Runner brief](../docs/specs/runner-brief.md): prove that **connecting Claude Code and pairing a Telegram bot can be done from a web page, without a terminal**. The research behind it, with what is verified and what is assumed, is in [docs/research/2026-11-runner-r0-findings.md](../docs/research/2026-11-runner-r0-findings.md).

This folder is separate from the Doggybrain app: it has no dependency, is not part of the Next.js build, and has its own image.

```
browser ──HTTPS──► supervisor (node:http, one page, admin password)
                     ├─ Connect Claude  → claude auth login --claudeai      (plain pipes)
                     ├─ Telegram        → claude --channels plugin:telegram (PTY from `script`)
                     │                    --permission-mode dontAsk --settings runner-settings.json
                     │                    token  → $CLAUDE_CONFIG_DIR/channels/telegram/.env
                     │                    pairing → …/access.json + approved/<id>
                     ├─ watchdog        → restarts a crashed session, detects a deaf bot,
                     │                    alerts on Telegram, answers /healthz honestly
                     └─ /data (volume): home/ · claude/ (login, plugin, bot state) · work/
```

## What the page does

| Block          | What it does                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Status         | Claude connected yes/no, Telegram configured/paired, **bot listening** (yes / starting / deaf / stopped retrying), what the session's start-up screen says, automatic restarts, plugin version and commit, Claude Code version |
| Connect Claude | Starts `claude auth login --claudeai`, shows the sign-in link it prints, takes the code you paste and writes it to the process; then shows the account, organization and plan from `claude auth status --json`                 |
| Telegram       | Saves the BotFather token (mode 600, never shown again, checked with Telegram's `getMe`), starts/stops the channel session, pairs a user by the **code you type** (never shown on the page), shows `@username`, removes users  |
| Log            | The last 200 lines of the supervisor: events and setup output only, secrets redacted, **never the conversation**                                                                                                               |

## Safety rules in R0

- **One admin password**, kept only as a scrypt hash: set `RUNNER_ADMIN_PASSWORD_HASH`, or `RUNNER_ADMIN_PASSWORD` which is hashed at start (the page then offers the hash to swap in). HttpOnly, `SameSite=Strict` session cookie (`Secure` unless bound to localhost); a CSRF token on every form and an Origin check.
- **Per-client lockout, never global**: after 5 wrong passwords from one address, that address waits 1 minute, then 2, 4… up to an hour. Other addresses (the owner) are not affected. Behind a proxy (`RUNNER_TRUST_PROXY=1`) the address is the right-most `X-Forwarded-For` entry, the one the proxy wrote, not the left-most one a client can choose; IPv6 clients count per /64.
- **The channel session's permissions** ([`src/claude-settings.mjs`](src/claude-settings.mjs)): the session runs in `dontAsk`, so a tool must be allowed by name or it is refused. Allowed: the plugin's four tools, `mcp__plugin_telegram_telegram__reply`, `__react`, `__edit_message`, `__download_attachment` (names checked against the plugin source and Claude Code), and reading `<telegram state>/inbox/` (photos). Denied: `Bash`, `/proc`, `/run`, every `.credentials.json` and `.env`, the Telegram state (token, `access.json`, approvals), and any edit of Claude Code's config. The image installs them as root-owned managed settings (`/etc/claude-code/managed-settings.json`); the supervisor also passes them with `--settings`.
- **The Telegram plugin is pinned** to commit `0fbfda5` (v0.0.7) and installed when the image is built ([`src/plugin-pin.mjs`](src/plugin-pin.mjs)); no clone at first start, no automatic update.
- **Supervised session**: a session that stops is restarted after 5 s, 15 s, 30 s… (up to 5 min); more than 5 restarts in 15 minutes stops the retries and alerts you on Telegram. The bot is **deaf** when the plugin's poller is gone, when Telegram holds messages nobody picks up for 5 minutes (`getWebhookInfo`), when the session is stuck on a start-up screen, or when Claude Code is signed out: you get one Telegram alert, and the session is restarted when that can help. `/healthz` answers `200` with `idle`, `starting` or `ok`, and `503` with `deaf` or `failed`. After a redeploy, the channel comes back on its own if it was running.
- **No shell through the page.** The supervisor can start a closed list of fixed commands ([`src/commands.mjs`](src/commands.mjs)): the two the page drives (`auth login`, the channel session) and read-only or setup helpers it runs itself (`auth status`, `--version`, `plugin list`, `plugin marketplace add`, `plugin install`). Nothing typed in the page reaches a command line; the pasted code only goes to the sign-in process's stdin, after validation.
- **Secrets never on a command line or in the log.** Children receive a short allowlist of environment variables, plus `TELEGRAM_STATE_DIR` so the plugin reads the folder the page writes: not the admin password, not the bot token, not `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` (they would shadow the login). The log redacts registered secrets (password, bot token, pasted code) and known patterns (Telegram and Anthropic tokens, `Bearer`, `…TOKEN=`, OAuth URLs), on whole lines: a secret cut between two chunks of output is still caught.
- **No conversation in the logs** (the page's log and the host's, e.g. Railway): the channel session's screen is never logged, only matched against known start-up screens ("waiting for your organization's policy", signed out, a question).
- **Credentials stay where the CLI puts them**: `CLAUDE_CONFIG_DIR=/data/claude`. The supervisor never reads them.
- **The page has no JavaScript**; strict CSP, `frame-ancestors 'none'`, `no-store`.
- The container drops to the unprivileged `runner` user (uid 1001) after handing `/data` to it.

Not in R0 (brief §6, for R1): the Doggybrain connector (`mcp__kebab__*`) and refusal of the claude.ai one, secrets in `/run`, rituals.

## Run it locally (without Docker)

Needs Node 22, Claude Code on the `PATH` (2.1.332 pinned in the image) and, for the channel, Bun and `script` (util-linux).

```bash
export RUNNER_ADMIN_PASSWORD='choose-a-long-password'
export RUNNER_DATA_DIR="$PWD/.runner-data"   # login, plugin and bot state go here
node runner/src/server.mjs                  # http://127.0.0.1:8787
```

Dry run without an account: `RUNNER_CLAUDE_BIN=$PWD/runner/test/fixtures/fake-claude.mjs` replaces the CLI with a stand-in that accepts any code starting with `good` (e.g. `good123#abc`).

## Run it with Docker

```bash
docker build -t doggybrain-runner:r0 runner
cp runner/docker-compose.example.yml runner/docker-compose.yml
echo "RUNNER_ADMIN_PASSWORD=$(openssl rand -base64 18)" > runner/.env
docker compose -f runner/docker-compose.yml up --build
```

## Run it on Railway

1. New service → deploy from this repository, **root directory `runner`** (it uses `runner/Dockerfile`).
2. Add a **volume** mounted on `/data` (1 GB is plenty).
3. Variables: `RUNNER_ADMIN_PASSWORD` (long, random: a password manager can make one), `RUNNER_TRUST_PROXY=1`. Railway sets `PORT`; the image binds `0.0.0.0` and marks the cookie `Secure`.
4. Generate a public domain, open it, sign in.
5. Optional: Settings → Healthcheck Path `/healthz`. It answers 200 while nothing is set up, so the first deploy passes.

## Variables

| Variable                     | Default                                | Role                                                                                                                                         |
| ---------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `RUNNER_ADMIN_PASSWORD`      | — (this or the hash, 12+ characters)   | The page's password, hashed at start                                                                                                         |
| `RUNNER_ADMIN_PASSWORD_HASH` | —                                      | The password's scrypt hash (`scrypt$N$r$p$salt$hash`); wins over the plain one. The page shows it once signed in; or `node src/password.mjs` |
| `RUNNER_BIND`                | `127.0.0.1` (`0.0.0.0` in the image)   | Listen address                                                                                                                               |
| `PORT` / `RUNNER_PORT`       | `8787`                                 | Listen port (`PORT` wins, for Railway)                                                                                                       |
| `RUNNER_DATA_DIR`            | `/data`                                | The volume                                                                                                                                   |
| `CLAUDE_CONFIG_DIR`          | `$RUNNER_DATA_DIR/claude`              | Claude Code's config, login and plugins                                                                                                      |
| `TELEGRAM_STATE_DIR`         | `$CLAUDE_CONFIG_DIR/channels/telegram` | The plugin's state (same rule as the plugin)                                                                                                 |
| `RUNNER_MODEL`               | `sonnet`                               | Model of the channel session (`[a-z0-9.-]` only)                                                                                             |
| `RUNNER_COOKIE_SECURE`       | `1` unless bound to localhost          | Force (`1`) or drop (`0`) the `Secure` cookie flag                                                                                           |
| `RUNNER_TRUST_PROXY`         | `0`                                    | `1` behind a reverse proxy: client IP and host from `X-Forwarded-*`                                                                          |
| `RUNNER_TRUST_PROXY_HOPS`    | `1`                                    | How many proxies append to `X-Forwarded-For` (Railway: 1)                                                                                    |
| `RUNNER_DEAF_AFTER_MIN`      | `5`                                    | Minutes of unread Telegram messages before the bot is called deaf                                                                            |
| `RUNNER_PLUGIN_SEED_DIR`     | `/opt/runner/plugin-seed` in the image | The pinned plugin installed at build; unset outside the image (the plugin is then installed from the network, unpinned)                      |
| `RUNNER_CLAUDE_BIN`          | `claude`                               | Path of the CLI (tests and dry runs)                                                                                                         |

## R0 exit gate: what the owner tests by hand

The gate is "both work without a terminal". Do it on the deployed service, from a phone or a laptop, **never opening a shell**. You need: the Railway service from the section above, your Claude subscription, and Telegram on your phone. Keep a note of anything that does not happen as written, and of the time.

1. **Sign in.** Open the service's address. Type a wrong password: the page says "Wrong password". Then type the right one: you see the Runner page.
2. **Connect Claude.** Click **Connect Claude**. After a few seconds (click **Refresh** if needed) a link starting with `https://claude.ai/oauth/authorize` appears. Open it, sign in with your Claude account and click **Authorize**. Claude shows a code with a `#` in the middle: copy all of it, paste it in the page, click **Send the code**. Within a few seconds the page says **Connected: yes**, with your email and plan. The log says `code submitted (not logged)` and never shows the code.
3. **Create the bot and save its token.** On your phone, open Telegram, talk to **@BotFather**, send `/newbot`, choose a name and a username ending in `bot`. BotFather sends a token that looks like `123456789:AA…`. Paste it in the page and click **Save token**. The page says `Token saved: bot @your_bot`. The token is never shown again.
4. **Start the channel.** Click **Start the channel**. Within about 10 seconds the page shows **Channel session: running** and the log says `screen: The session is up`. After a minute, **Bot listening** should say **yes**. If the page shows **Session screen: Claude Code is waiting for your organization's policy for channels**, stop here: your Claude account cannot use Telegram channels yet, and the gate fails at this step (write it down).
5. **Pair your Telegram account.** On your phone, send `hi` to your new bot. It answers with a short code of 6 letters and digits (and an instruction meant for a terminal: ignore it). On the page, click **Refresh**: under **Pending pairing requests** you see your `@username`, but not the code. Type the code from Telegram in the box, leave **Then lock the bot** ticked, click **Pair**. The page says `Paired @your_username`, and the bot says **"Paired! Say hi to Claude."** within a few seconds.
6. **Talk.** Send a message to the bot, for example "What can you do?". Claude answers in Telegram, usually within 30 seconds. Check the Railway logs (Deployments → View logs): they show events like `started the Telegram channel session`, never what you wrote or what Claude answered.
7. **Only you.** From another Telegram account (a friend's phone), send a message to the bot: no answer, no code. On the page, **Paired users** lists only you; the **Remove** button next to a name would cut that person off.
8. **Survive a restart.** In Railway, click **Redeploy**. Wait for it to finish, open the page and sign in again: Claude is still connected, the token still saved, you are still paired, and the channel starts again **on its own** (no click). Send a message: the bot answers, with no new pairing.
9. **Health check (optional).** Open `https://<your-service>/healthz`: it shows `{"status":"ok","channel":"running"}`. If the bot ever goes deaf or keeps crashing, this page says `deaf` or `failed`, and the bot sends you a Telegram message starting with "Doggybrain Runner:".

Pass = steps 1 to 8 work as written. Note what blocked, if anything, and how long steps 2 to 6 took (target of the brief: a few minutes).

## Tests

```bash
npm --prefix runner test
```

Uses the repository's vitest (the runner has no dependency of its own and the image does not ship tests). Covered: link and code parsing against real 2.1.332 captures, redaction (including secrets cut across chunks), the scrypt password, sessions, CSRF, the per-client lockout and client address behind a proxy, the whitelist and child environment, the permission rules and their file, the pinned-plugin seed, `access.json` and `.env` writing against fixtures shaped like the plugin's (pairing by typed code, deny, remove), the watchdog (deaf, alert, restart) and `/healthz`, and the page end to end over HTTP with a fake CLI (no conversation in the log, crash restart and anti-loop, return after a redeploy).
