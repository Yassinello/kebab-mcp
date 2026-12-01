<p align="center">
  <img src="app/icon.svg" width="72" height="72" alt="Doggybrain logo: César's face on a doggy bag, the brain peeking out" />
  <h1 align="center">Doggybrain</h1>
  <p align="center"><strong>Take your brain to go.</strong></p>
</p>

> **Kebab House is now Doggybrain.** Same project, same code and same data: only the name changed. Environment variables (`KEBAB_*`), storage keys and MCP tool ids (`kebab_*`) keep their names, so existing deployments and clients keep working: the full list is in [Legacy names](docs/LEGACY-NAMES.md).

<p align="center">
  <a href="https://doggybrain.ai/deploy"><strong>🚀 Deploy Doggybrain</strong></a>
  &middot;
  <a href="https://doggybrain.ai"><strong>Website →</strong></a>
</p>

<p align="center">
  Your personal AI cockpit: one profile, one memory, one skills library, one set of connectors.<br />
  Plugged into Claude, ChatGPT, Claude Code, Codex and the rest.<br />
  For people who use more than one AI client — say Claude, Cursor and ChatGPT.<br />
  You need a GitHub account and a free Vercel account: about 10 minutes, no code. Free and open source.
</p>

<p align="center">
  <strong>Set it up from Claude:</strong> deploy, connect Claude, then say “Set up my Doggybrain”. Claude does the rest with you.<br />
  <a href="docs/CONNECT-CLAUDE.md">Step-by-step guide →</a>
</p>

<p align="center">
  <img src="https://img.shields.io/github/license/Yassinello/doggybrain" alt="License: AGPL-3.0" />
  <img src="https://img.shields.io/github/v/release/Yassinello/doggybrain?label=version" alt="Version" />
  <a href="https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FYassinello%2Fdoggybrain&project-name=doggybrain&repository-name=doggybrain&env=KEBAB_SETUP_TOKEN&envDescription=Choose%20a%20setup%20password%2C%20any%20long%20phrase.%20Your%20new%20instance%20asks%20for%20it%20once%2C%20on%20its%20welcome%20page%2C%20so%20nobody%20else%20can%20set%20it%20up.&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22upstash%22%2C%22productSlug%22%3A%22upstash-kv%22%7D%5D"><img src="https://img.shields.io/badge/deploy-vercel-%23000?logo=vercel" alt="Deploy on Vercel" /></a>
  <img src="https://img.shields.io/github/stars/Yassinello/doggybrain?style=social" alt="GitHub stars" />
</p>

<p align="center">
  <strong>Works with:</strong>&nbsp;
  <img src="https://img.shields.io/badge/Claude-full-blue?logo=anthropic" alt="Claude: full support" />
  <img src="https://img.shields.io/badge/Claude_Code-full-blue?logo=anthropic" alt="Claude Code: full support" />
  <img src="https://img.shields.io/badge/Cursor-full-blue?logo=cursor" alt="Cursor: full support" />
  <img src="https://img.shields.io/badge/Codex-full-blue?logo=openai" alt="Codex: full support" />
  <img src="https://img.shields.io/badge/ChatGPT-partial-lightgrey?logo=openai" alt="ChatGPT: partial support" />
</p>

<p align="center">
  <a href="#in-30-seconds">In 30 seconds</a> &middot;
  <a href="#which-ai-clients">Clients</a> &middot;
  <a href="#whats-in-the-brain">What's inside</a> &middot;
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#configuration">Configuration</a> &middot;
  <a href="#community--roadmap">Community</a> &middot;
  <a href="docs/CONTRIBUTING.md">Contributing</a>
</p>

---

## In 30 seconds

```
   ┌────────────────────────────────────────────────────────────────────┐
   │                The AI clients you already use                      │
   │      Claude  ·  Claude Code  ·  Cursor  ·  Codex  ·  ChatGPT       │
   └─────────────────────────────┬──────────────────────────────────────┘
                                 │  one MCP endpoint: sign-in or a dedicated key
                                 ▼
   ┌────────────────────────────────────────────────────────────────────┐
   │               Doggybrain  (your Vercel deploy)                    │
   │                                                                    │
   │   Skills library  ·  personal profile  ·  memory vault  ·  tools   │
   │                                                                    │
   │   Dashboard at /config: edit your profile, skills and notes,       │
   │   connect clients, choose what each may do, see what they did.     │
   └─────────────────────────────┬──────────────────────────────────────┘
                                 │  your tokens, never ours
                                 ▼
   ┌────────────────────────────────────────────────────────────────────┐
   │   GitHub vault (Obsidian) · LinkedIn · WhatsApp · Browser          │
   │   Paywalled articles · Apify · webhooks · any HTTP API · …         │
   └────────────────────────────────────────────────────────────────────┘
```

**What it is.** A self-hosted hub that equips the AI clients you already use. You keep one library of skills, one profile of who you are and one memory vault, and every client you connect reads the same brain over MCP. Deploys to the Vercel free tier. Open source, AGPL-3.0.

**What it isn't.** Not an autonomous agent: Doggybrain never acts on its own, schedules work or starts a conversation (the optional chief of staff below is a separate runtime that calls it). Claude, Cursor, Codex or ChatGPT does the thinking; Doggybrain serves them your skills, your context and your tools when they ask. Not a hosted product either: it runs on your own Vercel account (or Docker), with your keys.

**Why it exists.** Skills are siloed per client. A skill you write in Claude doesn't exist in Cursor or Codex, and there is no API to sync them. Doggybrain is the one place you keep them, and every client reads from it.

**Who it's for.** People who use two or more AI clients and want them to share the same skills and context. If you use a single AI client and its native skills and memory are enough, you don't need this.

**What you need.** A GitHub account and a free Vercel account; about 10 minutes, no code. The one-click deploy also creates a free Upstash database. It runs on your Vercel and Upstash free plans.

**Two steps.**

1. **The brain alone, about 10 minutes.** The Vercel button, then connect your AI clients and say “Set up my Doggybrain”. Your skills, profile, notes and facts follow you everywhere. This is all most people need.
2. **Then, if you want, a chief of staff, one to two hours.** The [chief-of-staff kit](docs/CHIEF-OF-STAFF.md) runs Claude Code on a small always-on server (Railway as the reference, any Docker host works) that you talk to on Telegram, with Doggybrain as its brain. It reads your mail and calendar, sends you a morning brief, and proposes what it learns; every message it prepares waits for your approval in the dashboard. It needs a Claude subscription or an API key, and some command-line work.

---

<p align="center">
  <img src="public/screenshots/dashboard.png" alt="Doggybrain dashboard" width="720" />
</p>
<p align="center"><em>The dashboard — Overview, Inbox, Activity, About you, Skills, Memory, Connectors, Profiles, AI clients.</em></p>

## Which AI clients?

An honest matrix. **Full** means the client connects to your endpoint and can use everything: skills, profile, notes and write actions. Claude, ChatGPT, Cursor and Claude Code **sign in** (OAuth): you paste the URL, approve on your instance and choose the client's profile. Other clients use a **dedicated key** (_AI clients → Connect an AI client_).

| Client                       | Support    | How it connects                                                                                    | How it gets your skills                                      |
| ---------------------------- | ---------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **Claude** (web and desktop) | Full       | _Settings → Connectors → Add custom connector_, URL only, then sign in                             | On demand over MCP, plus an optional _relay skill_ upload    |
| **Claude Code**              | Full       | `claude mcp add --transport http …`, sign in on first use                                          | On demand over MCP, or a native copy into `~/.claude/skills` |
| **Cursor**                   | Full       | `~/.cursor/mcp.json` with the URL, sign in                                                         | On demand over MCP                                           |
| **Codex**                    | Full       | `~/.codex/config.toml` with a dedicated key                                                        | On demand over MCP, or a native copy into `~/.codex/skills`  |
| **ChatGPT**                  | Partial    | Custom MCP connector, ChatGPT on the web only, sign in                                             | On demand over MCP, plus an optional _relay skill_ upload    |
| Windsurf, VS Code, n8n, …    | Compatible | Any client that speaks MCP Streamable HTTP: sign-in or dedicated key (not tested on every release) | On demand over MCP                                           |

**Why ChatGPT is partial.** Custom MCP connectors only work in ChatGPT on the web, not in the desktop or mobile apps, and write actions through a custom connector are limited to Business and Enterprise plans. On other plans, expect read-only use (list and load skills, read your profile and vault).

**A note on claude.ai and Claude Desktop.** They don't pass MCP server instructions to the model, so the model reaches for your skills only when the conversation obviously calls for one. Uploading a skill's _relay .zip_ once (Claude → _Skills → Upload_) makes it trigger natively; it always loads the live version from your Doggybrain.

## What's in the brain

Skills come first. The profile, the vault and the tools are what make them useful.

### ⚡ Skills: one library for every client

**Skills** use the open Agent Skills format (`SKILL.md` + bundled files), the same format Claude, ChatGPT, Codex and Claude Code use. Doggybrain serves one library to every connected client:

- **On demand over MCP**: `skills_list`, `skill_load` and `skill_read_file`, in every client. Skills also show up as MCP prompts (slash commands in Claude Desktop and Claude Code).
- **Relay skill** for claude.ai and ChatGPT: upload a small zip once; it triggers natively and fetches the live skill, so you never re-upload after an edit.
- **Native copy** for Claude Code and Codex: a one-liner from the dashboard pulls the whole library into `~/.claude/skills` or `~/.codex/skills`.
- **Scoped per profile (one "hat" per client)**: tag skills (`perso`, `work`, …) and choose which tags each profile sees. Your work laptop gets your work skills; your personal Claude gets the rest.
- Import and export zips (from Claude, ChatGPT or a Git repo), versioning with one-click rollback, and a composer that turns any tool into a skill.

Details: [content/docs/skills.md](content/docs/skills.md).

### 🧑 About you and profiles

`my_context` gives every client the same **About you**: who you are, your projects, your preferences. It works on every instance, with or without a vault:

- **Stored in the dashboard** (_About you_), or as a Markdown note in your vault if you prefer.
- **One profile per hat**: a **profile** is what an AI client gets from your brain: its instructions on top of About you (included by default), the apps and accounts it may use, the skills and folders it sees, and one rule per tool. Clients start on the default profile, _Chief of Staff_. Create `perso`, `work`… in _Profiles_ and move each client to one in _AI clients_. Your work laptop gets your work profile.
- **Four modes, four leash lengths**: every profile starts from **Acts directly** (Lead dog), **Asks first** (Short leash), **Notes only** (Retriever) or **Read only** (Watchdog). Then each tool gets its own rule: **Always allow**, **Needs approval** (the request waits in your **Inbox**) or **Blocked** (the client does not even see the tool).
- **Updated on request**: `my_context_update` lets a client add to your profile when you ask it to remember something about you.
- **Proposed, never imposed**: a client may propose a new or changed skill with `skill_propose`, and the profile updates of a client whose profile is Asks first become proposals too. You accept, edit or reject each one in the dashboard's **Inbox**, shown as a diff with hidden characters made visible; `brain_proposals` lets the client follow its proposals.

### 🗄️ Memory vault

Long-term memory that every client can read and write: search, read, write, append, move, backlinks, and `save_article` to clip a web page into your notes. It works from the first deploy, with nothing to set up: notes are stored in your instance's KV (Upstash, or the local file in Docker). Prefer Obsidian? Point it at a GitHub repo (`GITHUB_PAT` + `GITHUB_REPO`) and every note is plain Markdown in a Git repo you own; a dashboard button imports a GitHub vault into the KV.

### 📌 Facts

`memory_remember` keeps one dated, sourced fact at a time (who someone is, what they prefer, what was decided), one Markdown note per subject under `Memory/` that Obsidian and Basic Memory read as is. Every client finds them again with `memory_recall`; an exact duplicate is never written twice, and a fact that changed replaces the old line. A client whose profile is Asks first only proposes facts: you accept them in the **Inbox**, several new ones at once if you like. `memory_forget` deletes one fact (Acts directly only). `npm run eval:recall` measures how well facts are found.

### 🧰 Long-tail tools

The things native connectors don't cover, or cover in only one client: **LinkedIn and WhatsApp** (read and send through Unipile, LinkedIn reads through Apify), **browser automation** (Browserbase + Stagehand) and paywalled-article reading. Also available: Google Workspace, Slack, Notion, GitHub Issues, Linear, Airtable, Composio (1000+ apps via the bridge) and inbound webhooks — but when your AI client has its own connector for one of these, use that. Each connector turns on when its credentials are present.

**Bring your own sauce:** _API Connections_ turns any HTTP API into an MCP tool (a URL, a method and a schema, no code), and _Custom Tools_ compose existing tools into new ones.

### 📊 Dashboard

`/config` is the hub's home, in three groups: **Overview, Inbox, Activity** for what is happening (what waits for your OK, what each AI client did); **Your brain**: About you, Skills, Memory, Connectors; **Access**: Profiles, AI clients. **Settings** holds General (backup and one-click updates), Storage, Your data (take your brain to go), Health (with the technical logs) and Documentation; developer mode adds Tools and a Playground. The [How it works](https://doggybrain.ai/how-it-works) guide walks through every page. The welcome wizard mints your admin key on first run.

### 🔒 Security and ownership

**Guardrails.** Content from outside (web pages, e-mails, messages, scraped data) reaches the model labelled as data, not instructions. Messages sent through Doggybrain (e-mail via Gmail, Slack, Google Chat, LinkedIn, WhatsApp) wait for your approval on a signed page outside the chat. Every AI client uses the profile you pick: Acts directly, Asks first, Notes only or Read only, refined tool by tool (Always allow, Needs approval, Blocked). What it did is in Activity; what waits for you is in the Inbox. Details: [docs/SECURITY.md](docs/SECURITY.md).

Self-hosted by design: your credentials live in your own Upstash KV, with no telemetry and no server of ours in the loop. Timing-safe token comparison, multi-tenant auth, per-token rate limits, SSRF protection on browser tools, HMAC validation on webhooks, env-only configuration (no config files, `git pull` never conflicts), HttpOnly OAuth cookies with PKCE.

<details>
<summary><strong>Full connector matrix — tool count, auth, setup time</strong></summary>

| Connector                         | Tools             | Auth                                | Setup |
| --------------------------------- | ----------------- | ----------------------------------- | ----- |
| **Skills**                        | 3 (+ dyn.)        | —                                   | 0 min |
| **Memory Vault**                  | 13                | — (GitHub PAT optional)             | 0 min |
| **Unipile (LinkedIn + WhatsApp)** | 23                | DSN + token                         | 3 min |
| **Apify (LinkedIn)**              | 10                | API token                           | 1 min |
| **Browser Automation**            | 7                 | Browserbase + OpenRouter            | 3 min |
| **Paywall Readers**               | 1 (+1 w/ Browser) | —                                   | 0 min |
| **Google Workspace**              | 21                | OAuth                               | 5 min |
| **Slack**                         | 7                 | Bot token                           | 2 min |
| **Notion**                        | 6                 | Integration token                   | 2 min |
| **GitHub Issues**                 | 6                 | PAT                                 | 1 min |
| **Linear**                        | 6                 | API key                             | 1 min |
| **Airtable**                      | 7                 | PAT                                 | 1 min |
| **Composio**                      | 2                 | API key (1000+ apps via the bridge) | 2 min |
| **Webhook Receiver**              | 3                 | Optional HMAC                       | 0 min |
| **API Connections**               | dyn.              | per-API                             | 1 min |
| **Custom Tools**                  | dyn.              | —                                   | 1 min |
| **Admin & Logs**                  | 5                 | Admin token                         | 0 min |

Per-tool details and env vars: [docs/CONNECTORS.md](docs/CONNECTORS.md).

</details>

## Use cases

A few prompts to give you the shape of it:

- **Same ritual, any client** — _"Run my meeting-prep skill for my 3pm."_ In Claude on your phone or in Cursor at your desk: same skill, same profile, same notes.
- **Remember this** — _"Save this article to my vault and add it to my read-later list."_
- **Long-tail reach** — _"Find Sam's last WhatsApp message and draft a reply to his LinkedIn post, but don't send anything."_

## Quick Start

Two paths cover ~95% of users — the Vercel Deploy Button for the recommended path, Docker for full control. The CLI installer is tucked under the "more" toggle.

### Option A — Deploy on Vercel (recommended)

**[Deploy with Vercel](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FYassinello%2Fdoggybrain&project-name=doggybrain&repository-name=doggybrain&env=KEBAB_SETUP_TOKEN&envDescription=Choose%20a%20setup%20password%2C%20any%20long%20phrase.%20Your%20new%20instance%20asks%20for%20it%20once%2C%20on%20its%20welcome%20page%2C%20so%20nobody%20else%20can%20set%20it%20up.&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22upstash%22%2C%22productSlug%22%3A%22upstash-kv%22%7D%5D)** — one click creates a copy of the repo in your GitHub account, a Vercel project and a free Upstash Redis database, then deploys. It asks you to choose a setup password (`KEBAB_SETUP_TOKEN`). Open the deployed URL → `/welcome` asks for that password, then mints your `MCP_AUTH_TOKEN` and connects your AI client. The deploy hub at **[/deploy](https://doggybrain.ai/deploy)** shows what gets created.

The copy is not a GitHub fork, so it **can stay private** (your secrets live in Vercel and Upstash either way, never in the repo).

Updates: the dashboard tells you when a new release is out, with no setup. To install it in one click, add a GitHub token with _Contents: read & write_ on your new repo as `KEBAB_UPDATE_PAT` (Settings → Advanced), then click _Update now_. The dashboard uses **release sync**: it copies the latest release's files into your repo as one commit, and stops without writing if you edited one of them.

**For contributors — Fork + Import** (a real GitHub fork, _Sync fork_ works; **a fork of a public repo is always public**, so use it to send pull requests, not for a personal instance): **[Fork on GitHub](https://github.com/Yassinello/doggybrain/fork)** → **[Import to Vercel](https://vercel.com/new)** → in the project, _Storage_ → _Connect Database_ → _Upstash for Redis_ (Free) → open `/welcome`. Without Upstash, your auth token and credentials don't survive serverless cold starts.

<details>
<summary><strong>Vercel deploy — troubleshooting FAQ</strong></summary>

**"I see 'Admin auth not configured' after deploy"** — You're on a cold lambda that hasn't rehydrated `MCP_AUTH_TOKEN` from Upstash. Confirm the KV integration is attached (or paste the token into the project's env vars) and reload. See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) (BUG-07, BUG-10, BUG-11).

**"Which Upstash env vars should I set?"** — Either `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (manual setup) or `KV_REST_API_URL` + `KV_REST_API_TOKEN` (Vercel Marketplace integration, auto-injected). If both, `UPSTASH_REDIS_REST_*` wins.

**"What does `KEBAB_RECOVERY_RESET=1` do?"** — Wipes persisted bootstrap state and forces a fresh welcome. **Do NOT set it permanently** — every cold lambda wipes state, so any token minted while the var is set vanishes. See [BUG-05](docs/TROUBLESHOOTING.md#bug-05--kebab_recovery_reset1-silently-wiped-tokens-on-every-cold-lambda).

**"Welcome flow loops me back to `/welcome`"** — Usually KV not configured + `KEBAB_ALLOW_EPHEMERAL_SECRET=1` unset, cold-lambda rehydrate failing silently, or `INSTANCE_MODE=showcase` accidentally set. Full index: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

</details>

### Option B — Self-hosted (Docker or local dev)

```bash
git clone https://github.com/Yassinello/doggybrain.git
cd doggybrain
cp .env.example .env    # Fill MCP_AUTH_TOKEN and ADMIN_AUTH_TOKEN at minimum
                        # (generate each with: openssl rand -hex 32)

# Docker
docker compose up

# Or local dev
npm install && npm run dev
```

Docker runs in production mode, where the dashboard refuses the MCP token: set `ADMIN_AUTH_TOKEN` to a second value (your admin key), or set `KEBAB_ADMIN_TOKEN_FALLBACK=1` to reuse `MCP_AUTH_TOKEN` for the dashboard. Without either, `/config` answers "Admin auth misconfigured".

Reachable from the internet? Put a reverse proxy (Caddy, nginx, Traefik) in front of the container and set `KEBAB_TRUSTED_PROXY_HOPS=1` in `.env`, so per-IP rate limits (first-run claim, OAuth, webhooks) see the real client. Without it the server ignores `X-Forwarded-For`, which a client reaching it directly could write, and all anonymous callers share one bucket ([docs/HOSTING.md](docs/HOSTING.md#client-ip-and-reverse-proxies-kebab_trusted_proxy_hops)). Choose a `KEBAB_SETUP_TOKEN` of at least 12 characters, or read the setup code from `docker compose logs`: `/welcome` asks for it before anyone can claim the instance.

Dashboard at `http://localhost:3000/config?token=<your-admin-key>`, MCP endpoint at `http://localhost:3000/api/mcp`.

See [`.env.example`](.env.example) for every env var. Connectors auto-activate when their credentials are present — no toggling needed.

<details>
<summary><strong>Option C — npx installer (interactive CLI)</strong></summary>

```bash
npx @yassinello/create-kebab-mcp@latest
```

The installer keeps its [legacy package name](docs/LEGACY-NAMES.md). Five-step CLI: project setup → clone → pick connectors → paste credentials → install & deploy. Leaves you with a working `.env`, installed deps, and an `upstream` remote for future `npm run update`.

You can also ask Claude in a Claude Code conversation: _"Run `npx @yassinello/create-kebab-mcp@latest` and help me set up Doggybrain."_ Claude can then wire the resulting endpoint into your client config.

</details>

### Connect your AI client

**Claude first.** The last welcome step (and the dashboard Overview, until a client connects) has a **Connect Claude** button: add the connector, approve it, then say “Set up my Doggybrain”. Walkthrough: [docs/CONNECT-CLAUDE.md](docs/CONNECT-CLAUDE.md).

**Sign-in first.** Claude, ChatGPT, Cursor and Claude Code connect with OAuth: give them the URL only (`https://your-app.vercel.app/api/mcp`). They open your instance's consent page, where you sign in with your admin key and pick its profile (your default profile, _Chief of Staff_, is preselected). The client then appears in _AI clients_, where you can move it to another profile or revoke it.

**A dedicated key for the others.** Codex, Windsurf, n8n and any client without sign-in get their own key: _AI clients → Connect an AI client_. Never paste your admin key into an AI client: it opens your dashboard. Details: [docs/CLIENTS.md](docs/CLIENTS.md).

The dashboard (the last welcome step and _AI clients_) generates these snippets with your URL filled in.

<details>
<summary><strong>Claude, Claude Code, Cursor, Codex, ChatGPT, Windsurf — config snippets</strong></summary>

**Claude (claude.ai and Claude Desktop)** — _Settings → Connectors → Add custom connector_. Name it `Doggybrain` and paste `https://your-app.vercel.app/api/mcp` as the remote MCP server URL. Leave the advanced OAuth Client ID and Secret empty: Claude registers itself and opens your sign-in page.

**Claude Code** — `claude mcp add --transport http doggybrain https://your-app.vercel.app/api/mcp`. Claude Code opens the sign-in page the first time it connects (or run `/mcp` to authenticate).

**Cursor** — `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (per-project), or the dashboard's _Add to Cursor_ button. Cursor opens the sign-in page:

```json
{
  "mcpServers": {
    "doggybrain": { "url": "https://your-app.vercel.app/api/mcp" }
  }
}
```

**ChatGPT (web)** — add a custom MCP connector (developer mode) with `https://your-app.vercel.app/api/mcp` and OAuth authentication. See [Which AI clients?](#which-ai-clients) for the plan limits.

**Codex** — create a dedicated key (_AI clients → Connect an AI client_), put it in an environment variable, then in `~/.codex/config.toml`:

```toml
[mcp_servers.doggybrain]
url = "https://your-app.vercel.app/api/mcp"
bearer_token_env_var = "DOGGYBRAIN_TOKEN"
```

**Fallback: a dedicated key instead of sign-in** — for a client that cannot sign in (or a Claude Desktop config file), use a dedicated key from _AI clients → Connect an AI client_:

```json
{
  "mcpServers": {
    "doggybrain": {
      "url": "https://your-app.vercel.app/api/mcp",
      "headers": { "Authorization": "Bearer YOUR_CLIENT_KEY" }
    }
  }
}
```

**Windsurf** — `~/.codeium/windsurf/mcp_config.json`: same shape as the fallback above, but the URL field is named `serverUrl`.

**Other MCP clients** — POST to `https://your-app.vercel.app/api/mcp` with `Authorization: Bearer YOUR_CLIENT_KEY`. A key in the URL (`?token=`) is refused; a client that cannot set headers can go through `npx mcp-remote <url> --header "Authorization: Bearer …"`, or sign in with OAuth.

</details>

## Configuration

All configuration is via environment variables. Full reference: [`.env.example`](.env.example).

### Auth

| Variable           | Required                                                | Description                                                                                                  |
| ------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `MCP_AUTH_TOKEN`   | Yes                                                     | Bearer token(s) for MCP endpoint — supports comma-separated list                                             |
| `ADMIN_AUTH_TOKEN` | Yes in production (Docker) when `MCP_AUTH_TOKEN` is set | Your admin key: opens the dashboard. Falls back to `MCP_AUTH_TOKEN` only with `KEBAB_ADMIN_TOKEN_FALLBACK=1` |

`MCP_AUTH_TOKEN` accepts a comma-separated list of tokens, one per MCP client. Each token must be ≥ 16 characters. An 8-character SHA-256 hash prefix is stored with every log entry so you can identify which client made each call — without logging the token itself.

### Instance settings

Instance settings use the `KEBAB_*` prefix, a [legacy name](docs/LEGACY-NAMES.md) kept so existing deployments keep working (the older `MYMCP_*` spelling is still read, with one deprecation warning).

| Variable                  | Default             | Description                       |
| ------------------------- | ------------------- | --------------------------------- |
| `KEBAB_TIMEZONE`          | `UTC`               | Timezone for date formatting      |
| `KEBAB_LOCALE`            | `en-US`             | Locale for date/number formatting |
| `KEBAB_DISPLAY_NAME`      | `User`              | Display name in dashboard         |
| `KEBAB_CONTEXT_PATH`      | `System/context.md` | Path to context file in vault     |
| `KEBAB_VAULT_BACKEND`     | auto                | Vault storage: `kv` or `github`   |
| `KEBAB_TOOL_TIMEOUT`      | `30000`             | Tool timeout in ms                |
| `KEBAB_ERROR_WEBHOOK_URL` | —                   | Webhook for error alerts          |

### Connector control

Connectors activate automatically when their credentials are present. Override with:

```bash
KEBAB_DISABLE_GOOGLE=true          # Force-disable even with credentials
KEBAB_ENABLED_PACKS=vault,admin    # Only listed connectors are considered
```

## Architecture

```
src/
  core/                ← Framework: types, registry, config, auth, logging, events
  connectors/
    google/            ← Google Workspace (21+ tools)
      manifest.ts      ← Connector definition (single source of truth)
      lib/             ← Gmail, Calendar, Contacts, Drive, Chat wrappers
      tools/           ← Individual tool handlers
    vault/             ← Memory Vault (13 tools; KV or GitHub backend)
    memory/            ← Facts in Memory/ (3 tools; uses the vault backend)
    skills/            ← Skills library (skills_list, skill_load, skill_read_file)
    browser/ slack/ notion/ apify/ unipile/ paywall/ composio/
    github/ linear/ airtable/ webhook/ admin/

app/
  api/mcp              ← MCP endpoint (reads from the registry)
  api/health           ← Public liveness + deep health checks
  api/admin/*          ← Private: status, stats, verify, call (auth-gated)
  api/webhook/*        ← Inbound webhook receiver
  /welcome             ← Guided onboarding
  /config              ← Unified dashboard
```

**How it works:** each connector has a `manifest.ts` declaring its tools and required env vars. The **registry** checks env vars and determines which connectors are active. `route.ts` iterates enabled connectors and registers tools via the MCP SDK. Everything — dashboard, health, admin API — derives from the same manifests.

**Design principles:** env vars only (no config files, `git pull` never conflicts) · single source of truth (manifests drive registration, dashboard, docs) · framework vs instance separation (zero personal references in code) · contract-level compatibility (same tool names and schemas across versions).

## Development

```bash
npm run dev             # Start dev server
npm run build           # Production build
npm run lint            # ESLint
npm run format          # Prettier
npm run test:contract   # Verify tool contracts
npm run test:e2e        # Playwright welcome-flow E2E
```

Pre-commit hook (Husky): `lint-staged` + contract test. Tooling configs (`size-limit.json`, `knip.ts`) live under [`config/`](config).

### API endpoints

| Endpoint                  | Auth           | Description                                                 |
| ------------------------- | -------------- | ----------------------------------------------------------- |
| `POST /api/mcp`           | MCP_AUTH_TOKEN | MCP Streamable HTTP                                         |
| `GET /api/health`         | Public         | `{ ok, version }` — add `?deep=1` for connector diagnostics |
| `GET /api/admin/status`   | Admin          | Connector diagnostics + diagnose() results                  |
| `GET /api/admin/stats`    | Admin          | Tool usage analytics                                        |
| `POST /api/admin/call`    | Admin          | Invoke any tool (playground API)                            |
| `POST /api/webhook/:name` | Webhook secret | Inbound webhook receiver                                    |
| `GET /api/cron/health`    | Cron           | Scheduled health check + webhook alert                      |

Full reference: [docs/API.md](docs/API.md).

### Security

| Layer             | Protection                                                               |
| ----------------- | ------------------------------------------------------------------------ |
| **Auth**          | Timing-safe token comparison (MCP + Admin), multi-tenant support         |
| **SSRF**          | Browser tools block localhost, private IPs (v4+v6), cloud metadata       |
| **Errors**        | API keys stripped from error messages                                    |
| **Rate limiting** | Per-token RPM cap (configurable), LinkedIn feed: 3 calls/day             |
| **OAuth**         | State parameter validation, PKCE, HttpOnly cookies                       |
| **Dashboard**     | Private by default — all admin routes require auth                       |
| **Webhooks**      | HMAC-SHA256 signature validation (opt-in per webhook)                    |
| **CI**            | ESLint (no-any enforced), Prettier, Vitest, contract tests, build checks |

## Updates & durability

Doggybrain is a [template repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-template-repository). Your copy is standalone — it won't auto-update. The right path depends on **where you run it**:

| Where you run it         | How updates work                                                        |
| ------------------------ | ----------------------------------------------------------------------- |
| **Vercel** (most users)  | One-click sync from the dashboard via GitHub's API — no terminal needed |
| **Local dev**            | Auto-pull on every dev server start (silent, fast-forward only)         |
| **Docker / self-hosted** | `npm run update` (or `git fetch upstream && git merge upstream/main`)   |

The Vercel dashboard runs a daily cron at 8h UTC that pre-fetches upstream status, so the Overview banner loads instantly. **Your `.env`, `data/`, and saved credentials in Upstash KV are never touched** — all customization lives in env vars.

Before updating, take a backup: **Settings → Your data → Download my brain (.dbrain)**. The full procedure (restore, Upstash and `data/` backups) is in [docs/BACKUP.md](docs/BACKUP.md).

Disable the in-dashboard update feature with `KEBAB_DISABLE_UPDATE_API=1`. Smoke-test recipe: [docs/TROUBLESHOOTING.md § Phase 61 update flow](docs/TROUBLESHOOTING.md#phase-61-update-flow-smoke-test).

## Community & Roadmap

Doggybrain is an open-source side project: a showcase you deploy and own, not a hosted product. See [ADR 0004](docs/adr/0004-kebab-house-showcase.md) for the positioning.

- **GitHub Discussions** — questions, ideas, feedback: [github.com/Yassinello/doggybrain/discussions](https://github.com/Yassinello/doggybrain/discussions)
- **GitHub Issues** — bugs and feature requests: [github.com/Yassinello/doggybrain/issues](https://github.com/Yassinello/doggybrain/issues)

**Roadmap (subject to change):**

- [x] Phase 0 — the hub every day: a vault-free profile and one profile per hat, ritual skill templates, a single relay skill for claude.ai and ChatGPT, weekly usage counters ([spec](docs/specs/kebab-house-phase-0.md))
- [ ] Phase 1 — trust: OAuth and conversational onboarding
- [ ] Phase 2 — easier install and a memory vault without GitHub
- [ ] Phase 3 — MCP Apps and a weekly recap

Shipped releases: [docs/CHANGELOG.md](docs/CHANGELOG.md).

## Contributing

See [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) for how to add tools, connectors, and custom extensions. **Quick version:** create a file in `src/connectors/<connector>/tools/`, add it to the connector's `manifest.ts`. Done.

Contributions require signing the [Contributor License Agreement](CLA.md) once: the CLA bot asks on your first pull request, and you reply with one sentence. You keep your copyright; the owner can license the code under other terms, including commercial ones.

## Documentation

Ordered by reader journey — discover, deploy, use, author, contribute.

- [docs/CONNECT-CLAUDE.md](docs/CONNECT-CLAUDE.md) — set it up from Claude: connect Claude, say one sentence, confirm changes in your browser
- [docs/CHIEF-OF-STAFF.md](docs/CHIEF-OF-STAFF.md) — step two: an always-on assistant on Telegram with Doggybrain as its brain (kit, recipe T1 to T10, Hermes)
- [content/docs/skills.md](content/docs/skills.md) — the skills library: channels per client, tags, import and export
- [docs/API.md](docs/API.md) — route-by-route API reference (every route, with a generated index)
- [docs/CONNECTORS.md](docs/CONNECTORS.md) — per-connector setup and env var reference
- [docs/CONNECTOR-AUTHORING.md](docs/CONNECTOR-AUTHORING.md) — zero-to-live authoring walkthrough
- [docs/HOSTING.md](docs/HOSTING.md) — host compatibility matrix (Vercel, Docker, Fly, Render, Cloud Run, bare-metal) + degraded-mode contract
- [docs/BACKUP.md](docs/BACKUP.md) — backup and restore: the `.dbrain` file, Upstash and `data/` backups, the operator CLI
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — symptom → fix index for every shipped bug + security finding
- [docs/SECURITY-ADVISORIES.md](docs/SECURITY-ADVISORIES.md) — published advisory index
- [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) — contribution guide + coverage philosophy
- [CLA.md](CLA.md) — Contributor License Agreement, signed once on your first pull request
- [docs/CHANGELOG.md](docs/CHANGELOG.md) — version history
- [docs/SECURITY.md](docs/SECURITY.md) — vulnerability reporting
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — developer / fork-maintainer guide (durable bootstrap pattern, conventions, env-var reference)

## Tech Stack

Next.js 16 · TypeScript 6 · Zod 4 · MCP SDK · Vercel Serverless · Arctic (OAuth) · Stagehand + Browserbase · Apify SDK

## License

[AGPL-3.0-only](LICENSE)
