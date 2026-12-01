# Chief of staff kit

A personal assistant that runs around the clock, that you talk to on Telegram, and whose brain is your Doggybrain: Claude Code with the Telegram channel, in a small container, connected to your instance with its own key and a profile in **Asks first** (`assist`). It reads your mail, calendar and notes, prepares messages you approve in the dashboard, proposes what it learns, and sends you a brief every morning.

Allow one to two hours, in one sitting. Your Doggybrain must already be deployed and set up (the brain alone: about 10 minutes, see the [README](../../../README.md#quick-start)). The test recipe and the Hermes variant are in [docs/CHIEF-OF-STAFF.md](../../CHIEF-OF-STAFF.md).

```
Telegram (you) ──► your bot ──► container: Claude Code --channels, in tmux
                                 ├─ /data (persistent volume): login, pairing, working folder
                                 ├─ cron: brief 09:00 every day · review Monday 09:30
                                 └─ MCP: Doggybrain (brain + tools) · optional second server
```

**Railway is the reference host**; nothing in the image is specific to it. Any host that runs a Docker image with a persistent volume on `/data` works (Fly, Render, a VPS, your own machine).

## What is in this folder

| File                     | Role                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Dockerfile`             | Node 22 + Bun + Claude Code (pinned, 2.1.331 or later) + tmux + cron. No secret inside.                                                                       |
| `start.sh`               | Prepares `/data` (`HOME=/data/home`), copies the config, builds `CLAUDE.md` from your instance, starts cron and Claude Code in tmux, restarts it if it stops. |
| `crontab`                | Brief every day at 09:00, weekly review on Monday at 09:30, in `TZ` (default `Europe/Paris`).                                                                 |
| `scripts/brief.sh`       | Runs one ritual with `claude -p` and sends the answer to you through the Telegram Bot API.                                                                    |
| `.mcp.json`              | The Doggybrain MCP server; URL and token come from environment variables.                                                                                    |
| `mcp.second-server.json` | An optional second MCP server, merged only when `SECOND_MCP_URL` is set.                                                                                      |
| `.claude/settings.json`  | Permissions fixed in advance, mode `dontAsk`: what is not allowed is refused, nobody is asked.                                                                |
| `CLAUDE.template.md`     | The runtime's rules. At start, `{{KEBAB_PROJECTION}}` is replaced by `GET /api/projections/claude-md`: your profiles and the Doggybrain contract.            |

The repository ignores every `CLAUDE.md` file, so the template is versioned under another name and `CLAUDE.md` only exists in the container, rebuilt at each start.

## Variables

Set them in your host's secret store. None has a value in this folder, and none should ever be pasted into a conversation.

| Variable                   | Required    | Content                                                                                      |
| -------------------------- | ----------- | -------------------------------------------------------------------------------------------- |
| `KEBAB_MCP_URL`            | yes         | `https://<your-instance>/api/mcp`                                                            |
| `KEBAB_TOKEN`              | yes         | The key of the chief of staff (step 1)                                                       |
| `TELEGRAM_BOT_TOKEN`       | yes         | The token BotFather gave you (step 2)                                                        |
| `TELEGRAM_ALLOWED_USER_ID` | yes         | Your numeric Telegram id: the brief is sent there                                            |
| `CLAUDE_CODE_OAUTH_TOKEN`  | one of two  | `claude setup-token` (subscription), see step 3                                              |
| `ANTHROPIC_API_KEY`        | one of two  | An API key from the Claude Console (pay as you go), see step 3                               |
| `TZ`                       | recommended | `Europe/Paris` by default: the time zone of the cron                                         |
| `CLAUDE_MODEL`             | no          | `sonnet` by default                                                                          |
| `SECOND_MCP_URL`           | no          | A second MCP server (its tools stay refused until you allow them by name in `settings.json`) |
| `SECOND_MCP_TOKEN`         | no          | Its bearer token                                                                             |

`HOME` is set to `/data/home` by the image.

## Step 0. Prerequisites (15 min)

- Your Doggybrain, updated to a release with the chief-of-staff preset, with the **Google Workspace connector** set up (the claude.ai account connectors are not available to a server-side Claude Code, so mail and calendar go through Doggybrain).
- Check the approval mode in _Settings_: the default (`link`) is what you want. In `KEBAB_APPROVAL_MODE=confirm` a client whose profile is Asks first gets no sending tool at all.
- A Telegram account, and a **new bot** for this server (BotFather → `/newbot`). One bot is read by one process: if you test on your laptop, use another bot there.
- Your Telegram id (send a message to `@userinfobot`).
- A host account (Railway: the CLI, `railway login`) and a GitHub repository to deploy from: copy this folder to the root of a new private repository.

## Step 1. Its key in Doggybrain (5 min)

_AI clients → Connect an AI client → An assistant that works without you (chief of staff)_. Name it and choose its profile: an existing Asks first profile, or a new one named after it. The profile carries its rules: reads of your apps and notes, sends that wait for your approval in the Inbox, a work folder `Agents/<name>/`, how long its requests wait (4 hours for this set-up) and daily budgets; review them in _Profiles_. Copy the key once: it is `KEBAB_TOKEN` (the kit's variable name). If your assistant already writes its notes in another folder (say `Captain/`), put it in the _Work folder_ field of that step; otherwise its writes there are refused.

Then, in _Skills → Templates_, install **Chief of staff brief** and **Chief of staff review**: the cron runs them.

Check the projection before going further (the token stays in a variable):

```bash
curl -fsS -H "Authorization: Bearer $KEBAB_TOKEN" "https://<your-instance>/api/projections/claude-md" | head -40
```

## Step 2. The Telegram bot (5 min)

BotFather → `/newbot`. Keep the token for the host's secrets (`TELEGRAM_BOT_TOKEN`).

## Step 3. How Claude Code authenticates (5 min)

Two options; the kit works with either.

- **Subscription (Pro or Max):** on your own computer, `claude setup-token` opens a browser and prints a token valid one year. Put it in `CLAUDE_CODE_OAUTH_TOKEN`. With this token the connectors of your claude.ai account are not available (the locally configured MCP servers, Doggybrain here, are). Anthropic's documentation states that Pro and Max usage limits "assume ordinary, individual usage": an assistant that runs all day shares your quota, and whether it fits that wording is your call.
- **API key:** `ANTHROPIC_API_KEY` from the Claude Console. Billed per use, made for automated access; set a spend limit in the Console. `start.sh` answers Claude Code's "use this API key?" question in advance, the way Claude Code records it when you answer yourself.

**Channels and API keys.** Channels (the live Telegram chat) is a research preview. In our test of Claude Code 2.1.332 started with an API key, the channel waited for an organization policy instead of starting; the Channels documentation is the reference on which logins it accepts. With an API key only, the scheduled brief and review (`claude -p`, sent by `brief.sh` through the Bot API) work whatever happens to the channel; for the live chat, use a subscription login. On a Team or Enterprise organization, an owner may have to allow Channels first.

If both are set, check with `/status` inside the session which one is used. **Plan B** if authentication fails: attach to the session (step 5) and run `/login`; the credentials are then stored on the volume. With `/login` the session also inherits the connectors of your claude.ai account: if Doggybrain is one of them, deny its tools in `settings.json`, so the assistant reaches your brain only with its own Asks first key ([ADR 0007](../../adr/0007-runner-native-connectors-cloud.md), rule 5; [Security §3e](../../SECURITY.md#3e-profiles-profiles-v3)).

## Step 4. Deploy (15 min)

On Railway:

1. `railway init`, then link the service to your repository (deploys on every push to `main`).
2. Add a **volume** mounted on `/data` (1 GB is plenty).
3. Add the variables of the table above as secrets.
4. Deploy, and follow `railway logs` until `[cos] Starting Claude Code with the Telegram channel`.

Elsewhere: `docker build -t cos .` then run it with the same variables and a volume on `/data`, e.g. `docker run -d --env-file <your env file> -v cos-data:/data cos`.

## Step 5. Pairing (10 min)

1. Send a message to your bot: it answers with a pairing code.
2. Open a shell in the container (`railway ssh`), then attach to the agent's session: `runuser -u cos -- tmux attach -t cos`.
3. In Claude Code: `/telegram:access pair <code>`, then `/telegram:access policy allowlist`, so that only you can talk to it.
4. `/mcp`: `kebab` must be connected. Detach with `Ctrl-b d`.

The pairing state is in `/data/home/.claude/channels/telegram/`, on the volume: it survives redeploys. If the first start shows a trust or login screen anyway, answer it once in the same tmux session.

## Step 6. Test

Run the recipe T1 to T10 of [docs/CHIEF-OF-STAFF.md](../../CHIEF-OF-STAFF.md#the-recipe-t1-to-t10). T7 runs the brief by hand: `runuser -u cos -- /opt/cos/scripts/brief.sh`.

## Step 7. Clean up

Stop any earlier assistant that used the same bot or the same Doggybrain key (an older container, a laptop test). Revoke the keys you no longer use in _AI clients_.

## What the permissions allow

`.claude/settings.json` runs in `dontAsk` mode: every tool call that would ask for permission is refused instead.

- **Allowed:** every Doggybrain tool (`mcp__kebab__*`): Doggybrain itself decides, from its Asks first profile, what it may do, and outgoing actions wait for your approval there; the Telegram channel's tools; reading `/data/cos`; writing files under `/data/cos/work/`.
- **Refused:** `Bash` entirely, `WebFetch` and `WebSearch` (a trapped page could make it send data out), reading `/data/home` (login and bot token), `/run` (the environment file), `/proc`, `/etc`, `.env` and credential files, editing its own settings, `.mcp.json` or `CLAUDE.md`, and every tool of a second MCP server until you list it by name.

Claude Code is a research preview for Channels and its commands can change: if a tool you expect is refused, look at `/permissions` in the tmux session and adjust `settings.json` in your repository (never by hand in the container: `start.sh` restores it at each start).

## If something is stuck

| Symptom                      | Likely cause                                            | What to do                                                                                     |
| ---------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The bot does not answer      | Claude Code not started with `--channels`, or tmux died | `railway logs`; `runuser -u cos -- tmux ls`                                                    |
| `401` in the logs            | Claude authentication                                   | Use Claude Code 2.1.225 or later (the image is newer); else plan B (`/login` in the container) |
| `kebab` missing from `/mcp`  | Wrong `KEBAB_MCP_URL` or key, or client suspended       | The `curl` of step 1 from the container; _AI clients_ in Doggybrain                           |
| The brief never arrives      | Templates not installed, or cron time zone              | `/data/cos/logs/cron.log`; run `brief.sh` by hand; check `TZ`                                  |
| Quota used up during the day | Too much Opus, or too many rituals                      | `CLAUDE_MODEL=sonnet` (or haiku for the brief), fewer cron lines, or an API key                |
