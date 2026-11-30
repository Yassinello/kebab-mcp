# Doggybrain Runner — R0 prototype

Lot R0 of the [Runner brief](../docs/specs/runner-brief.md): prove that **connecting Claude Code and pairing a Telegram bot can be done from a web page, without a terminal**. The research behind it, with what is verified and what is assumed, is in [docs/research/2026-11-runner-r0-findings.md](../docs/research/2026-11-runner-r0-findings.md).

This folder is separate from the Doggybrain app: it has no dependency, is not part of the Next.js build, and has its own image.

```
browser ──HTTPS──► supervisor (node:http, one page, admin password)
                     ├─ Connect Claude  → claude auth login --claudeai      (plain pipes)
                     ├─ Telegram        → claude --channels plugin:telegram (PTY from `script`)
                     │                    token  → $CLAUDE_CONFIG_DIR/channels/telegram/.env
                     │                    pairing → …/access.json + approved/<id>
                     └─ /data (volume): home/ · claude/ (login, plugin, bot state) · work/
```

## What the page does

| Block          | What it does                                                                                                                                                                                                                              |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status         | Claude connected yes/no, Telegram configured/paired, state of the sign-in process and of the channel session, Claude Code version                                                                                                         |
| Connect Claude | Starts `claude auth login --claudeai`, shows the sign-in link it prints, takes the code you paste and writes it to the process; then shows the account, organization and plan from `claude auth status --json`                            |
| Telegram       | Saves the BotFather token (mode 600, never shown again, checked with Telegram's `getMe`), installs the plugin if needed, starts/stops the channel session, lists pending pairing requests with **Approve** / **Deny**, locks to allowlist |
| Log            | The last 200 lines of the supervisor and its processes, secrets redacted                                                                                                                                                                  |

## Safety rules in R0

- **One admin password** (`RUNNER_ADMIN_PASSWORD`, 12+ characters), compared in constant time; HttpOnly, `SameSite=Strict` session cookie (`Secure` unless bound to localhost); a CSRF token on every form and an Origin check; 5 failed attempts per client and 30 overall per 15 minutes.
- **No shell through the page.** The supervisor can start a closed list of fixed commands ([`src/commands.mjs`](src/commands.mjs)): the two the page drives (`auth login`, the channel session) and read-only or setup helpers it runs itself (`auth status`, `--version`, `plugin list`, `plugin marketplace add`, `plugin install`). Nothing typed in the page reaches a command line; the pasted code only goes to the sign-in process's stdin, after validation.
- **Secrets never on a command line or in the log.** Children receive a short allowlist of environment variables: not the admin password, not `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` (they would shadow the login). The log redacts registered secrets (password, bot token, pasted code) and known patterns (Telegram and Anthropic tokens, `Bearer`, `…TOKEN=`, OAuth URLs).
- **Credentials stay where the CLI puts them**: `CLAUDE_CONFIG_DIR=/data/claude`. The supervisor never reads them.
- **The page has no JavaScript**; strict CSP, `frame-ancestors 'none'`, `no-store`.
- The container drops to the unprivileged `runner` user (uid 1001) after handing `/data` to it.

Not in R0 (brief §6, for R1): `dontAsk` allowlist of tools and connectors in `settings.json`, secrets in `/run`, refusal of the Kebab connector of claude.ai, rituals.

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
3. Variables: `RUNNER_ADMIN_PASSWORD` (long, random), `RUNNER_TRUST_PROXY=1`. Railway sets `PORT`; the image binds `0.0.0.0` and marks the cookie `Secure`.
4. Generate a public domain, open it, sign in.

## Variables

| Variable                | Default                                | Role                                                                |
| ----------------------- | -------------------------------------- | ------------------------------------------------------------------- |
| `RUNNER_ADMIN_PASSWORD` | — (required, 12+ characters)           | The page's password                                                 |
| `RUNNER_BIND`           | `127.0.0.1` (`0.0.0.0` in the image)   | Listen address                                                      |
| `PORT` / `RUNNER_PORT`  | `8787`                                 | Listen port (`PORT` wins, for Railway)                              |
| `RUNNER_DATA_DIR`       | `/data`                                | The volume                                                          |
| `CLAUDE_CONFIG_DIR`     | `$RUNNER_DATA_DIR/claude`              | Claude Code's config, login and plugins                             |
| `TELEGRAM_STATE_DIR`    | `$CLAUDE_CONFIG_DIR/channels/telegram` | The plugin's state (same rule as the plugin)                        |
| `RUNNER_MODEL`          | `sonnet`                               | Model of the channel session (`[a-z0-9.-]` only)                    |
| `RUNNER_COOKIE_SECURE`  | `1` unless bound to localhost          | Force (`1`) or drop (`0`) the `Secure` cookie flag                  |
| `RUNNER_TRUST_PROXY`    | `0`                                    | `1` behind a reverse proxy: client IP and host from `X-Forwarded-*` |
| `RUNNER_CLAUDE_BIN`     | `claude`                               | Path of the CLI (tests and dry runs)                                |

## R0 exit gate: what the owner tests by hand

The gate is "both work without a terminal". Do it on the deployed service, from a phone or a laptop, **never opening a shell**:

1. **Sign in.** Open the URL, enter the password. A wrong password is refused; after 5 wrong tries the form answers "Too many attempts".
2. **Connect Claude.** Click _Connect Claude_. A `https://claude.ai/oauth/authorize?…` link appears (refresh if not). Open it, sign in with your Claude subscription, authorize. Claude shows a code containing a `#`: copy all of it, paste it in the page, _Send the code_. Within a few seconds: _Connected: yes_, with your email, organization and plan. Check the log shows `code submitted (not logged)` and no code.
3. **Save the bot token.** BotFather → `/newbot` on the phone; paste the token in the page. Expected: `Token saved: bot @your_bot`. The token is never shown again.
4. **Start the channel.** Click _Start the channel_. The first time it installs the plugin (up to a minute; watch the log). Expected in the log: the Claude Code banner, **without** `waiting for your organization's policy` (if it stays there, note it: Channels refuses this login, the gate fails).
5. **Pair.** Send "hi" to your bot on Telegram. It answers with a 6-character code. Refresh the page: the request shows under _Pending pairing requests_ with your Telegram id. Check the code matches, click **Approve**. The bot says "Paired! Say hi to Claude."
6. **Talk.** Send a message to the bot: Claude answers in Telegram.
7. **Lock.** Click _Lock to allowlist_. A message from another Telegram account gets no answer.
8. **Restart.** Redeploy the service. After the restart, sign in again: Claude is still connected, the token still saved, you are still paired. Start the channel: the bot answers without a new pairing.

Note what blocked, if anything, and how long steps 2 to 6 took (target of the brief: a few minutes).

## Tests

```bash
npm --prefix runner test
```

Uses the repository's vitest (the runner has no dependency of its own and the image does not ship tests). Covered: link and code parsing against real 2.1.332 captures, redaction, password/session/CSRF/rate limit, the whitelist, `access.json` and `.env` writing against fixtures shaped like the plugin's, and the page end to end over HTTP with a fake CLI.
