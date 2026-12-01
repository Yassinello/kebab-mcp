# Connect your clients

Doggybrain is one MCP endpoint, `https://<your-instance>/api/mcp`, shared by every AI client you use. Each client gets its own identity (a sign-in or a dedicated key) and uses one **profile**: its instructions, the apps and accounts it may use, the skills and folders it sees, and one rule per tool. One profile can serve several clients.

Once a client is connected, type **“Set up my Doggybrain”** in it to run the guided setup (interview, profile, rituals, connectors). You can run it again at any time.

## Two steps: your clients, then a chief of staff

1. **The brain alone** (about 10 minutes from the Vercel button): connect the clients you already use, below. Each one reads the same profile, skills, notes and facts.
2. **A chief of staff** (one to two hours): an assistant that runs without you, on a small server, reachable on Telegram, is one more client of the same endpoint. It connects with its own key and a profile in **Asks first** (_AI clients → Connect an AI client → An assistant that works without you_), reads its instructions from `GET /api/projections/claude-md` (or `agents-md`, `soul-md`, `user-md`), and every message it prepares waits for your approval. Kit and recipe: [Chief of staff](CHIEF-OF-STAFF.md).

## Your admin key is not for AI clients

The **admin key** (minted by the welcome page, or `ADMIN_AUTH_TOKEN`) opens your dashboard and approves outgoing messages. Keep it to yourself: **never paste it into an AI client.** Each client gets its own identity instead, one of the two below. If a client calls Doggybrain with the admin key, Overview shows a warning.

## Two ways to connect a client

- **Sign-in (OAuth) — Claude, ChatGPT, Cursor, Claude Code.** Paste the endpoint URL only. The client opens your instance's consent page; sign in with your admin key and pick the client's **profile** (your main profile is preselected). Each profile starts from one of four modes, four leash lengths:
  - **Acts directly** (Lead dog) — uses every tool without asking. Emails and messages still wait for your OK.
  - **Asks first** (Short leash) — for a client nobody watches (a bot, a scheduled agent). Reads freely; asks you before changing or sending anything.
  - **Notes only** (Retriever) — reads, and saves notes, facts and About you. Cannot act in your apps.
  - **Read only** (Watchdog) — reads.

  Then, tool by tool, the profile can change the rule: **Always allow**, **Needs approval** (the request waits in your **Inbox**) or **Blocked** (the client does not even see the tool). What each client did is in **Activity**.

  The client then appears in _AI clients_, where you can move it to another profile or revoke it.
- **A dedicated key — every other client** (Codex, Windsurf, n8n…). _AI clients → Connect an AI client → A tool that needs a key_ creates a key for that one client; pass it as `Authorization: Bearer <token>` (a key in the URL, `?token=`, is refused: it would end up in access logs; a client that cannot set headers can go through `npx mcp-remote <url> --header`). Pick its profile when you create it; move it to another profile in _AI clients_ if it needs less. Revoking it cuts off that client only.

Whatever the profile, messages sent through Doggybrain — e-mail (Gmail), Slack, Google Chat, LinkedIn, WhatsApp — wait for your approval on a signed page outside the chat. Content from outside (web pages, e-mails, messages) reaches the model labelled as data, with an instruction not to follow what it says. See [Security](SECURITY.md#trust-model).

## Client by client

| Client                                     | Support    | How to connect                                                                                                        | Interactive cards |
| ------------------------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Claude** (web and desktop)               | Full       | _Settings → Connectors → Add custom connector_, URL only (OAuth). The dashboard's _Add to Claude_ button prefills it. | Yes               |
| **Claude Code**                            | Full       | `claude mcp add --transport http doggybrain https://<your-instance>/api/mcp` (OAuth on first use)                    | No: text only     |
| **Cursor**                                 | Full       | The dashboard's _Add to Cursor_ button, or `~/.cursor/mcp.json` with `{ "url": "…/api/mcp" }`                         | Yes               |
| **Codex**                                  | Full       | A dedicated key, then `~/.codex/config.toml`: `[mcp_servers.doggybrain]`, `url = "…/api/mcp"`, `bearer_token_env_var = "DOGGYBRAIN_TOKEN"` | No: text only     |
| **ChatGPT**                                | Partial    | Developer mode → custom MCP connector with OAuth, web only. Write actions need a Business or Enterprise plan.         | Yes               |
| **Chief of staff** (Claude Code on a server, or Hermes) | Unattended | Its own key from _AI clients → Connect an AI client → An assistant that works without you_ (an Asks first profile); kit in [`examples/chief-of-staff`](examples/chief-of-staff/README.md) | No: text only |
| **VS Code, Windsurf, n8n, any MCP client** | Compatible | Streamable HTTP endpoint, sign-in where supported, otherwise a dedicated key                                           | VS Code: yes      |

The full configuration snippets are in the [README](../README.md#connect-your-ai-client).

## Interactive cards (MCP Apps)

Three tools come with a card that clients supporting MCP Apps render in the conversation:

- `kebab_status` (a [legacy id](LEGACY-NAMES.md)): your hub at a glance (active profile, skills, recent notes, connectors, this week's activity).
- `skills_gallery`: your skills by tag, with _Use this skill_, and the ritual templates you have not installed yet, with _Install_.
- Send previews (e-mail, Slack, Google Chat, LinkedIn, WhatsApp): recipient, account and the exact text, with a button to the signed approval page.

Clients without MCP Apps get the same content as Markdown. Nothing is lost, it is just less pretty.

## Native skills (MCP skills extension)

Doggybrain serves your skills through the official MCP skills extension, `io.modelcontextprotocol/skills`. A client that implements it lists your skills by itself and loads one when it is needed, like a skill installed in the client, with nothing to upload and nothing to keep in sync. The extension is in **beta**; the [ext-skills beta specification](https://github.com/modelcontextprotocol/ext-skills/blob/main/specification/beta/skills.mdx) is the reference.

Client support, from the official client matrix (November 2026):

| Client                       | Native skills          | Notes                                                                                                                                                                                                   |
| ---------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude** (web)             | Yes, public beta       | For connectors. On by default on Pro, Max and Ultra plans; on Team and Enterprise an owner turns on _Skills over MCP_.                                                                                  |
| **Claude Code**              | Yes, public beta       | v2.1.331 or later, and only against a server that speaks the 2026-07-28 protocol generation, which Doggybrain does. A skill shows up as `/<server>:<skill>`. Not in `claude -p` or the Agent SDK.       |
| **VS Code** (GitHub Copilot) | Yes                    |                                                                                                                                                                                                         |
| **ChatGPT**                  | Partial, rolled back   | Skill import was rolled back in November 2026. Use the relay skill below.                                                                                                                               |
| **Cursor**, **Claude Desktop** | Not listed           | Use the tools (`skills_list`, `skill_load`) and the relay skill below.                                                                                                                                  |

What Doggybrain serves, and to whom:

- **Only to the 2026-07-28 protocol generation.** The extension is declared in `server/discover`. A 2025 client (`initialize`) sees no change: no extension, the same `skill://` resources as before.
- **`skills/list` and `skills/get`**: one entry per skill, with the URI of its `SKILL.md` (`skill://<name>/SKILL.md`), its frontmatter, and every bundled file with the SHA-256 digest and size of the bytes `resources/read` returns. Lists are private to the token and may be cached for one minute.
- **`resources/directory/read`**: the files and folders of a skill directory.
- **Skill tags apply.** A client whose profile sees only some skill tags (_Profiles → Accounts & data_) gets only those skills. A skill outside its tags answers like one that does not exist.
- **Remote skills** (imported from a URL) are refreshed when they are read, so they are published as `"dynamic"`, without digests. Some clients decline to load such skills.
- **Names.** A skill is served natively only when its name follows the Agent Skills rules: at most 64 lowercase letters, digits and single hyphens. A skill that breaks them is marked **Tools only** in _Skills_; it still works through `skills_list` and `skill_load`.
- **Usage.** A native load counts in the skill's usage like a `skill_load` call; _Skills_ shows when each skill was last used.

The tools `skills_list`, `skill_load` and `skill_read_file`, the prompts, the relay skill and the bundle download all stay: they are how every other client reaches the same library.

The official conformance suite (`@modelcontextprotocol/conformance`, scenarios `sep-2640-skills-enumeration`, `-manifest` and `-directory`) runs in CI against a real server. To run it yourself: `npm run build && npm run test:skills-conformance`.

## Skills in clients without native skills

claude.ai, Claude Desktop and ChatGPT do not pass the server's instructions to the model, so without native skills the model only reaches for a skill when the conversation obviously calls for it. Where native skills are not available (see the table above), download the **master relay skill** from the dashboard (_Skills → Use your skills in every AI client → Master relay (.zip)_) and upload it once to the client: your rituals then trigger on their own and always load the live version from your Doggybrain.

## One hat per client

In _Profiles_, make one profile per hat (for example `work` for your work laptop's Cursor, `perso` for your phone's Claude), with the skill tags, apps and accounts each one sees; in _AI clients_, move each client to its profile. `my_context` then returns the right profile without you saying which.
