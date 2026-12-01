---
title: Welcome to Doggybrain
summary: What your hub does, a tour of the dashboard, and where to start
order: 1
---

> Kebab House is now **Doggybrain**: same hub, same data, new name. Your settings, notes, skills and connected clients are unchanged.

The full guide, with screenshots of every page, is at [doggybrain.ai/how-it-works](https://doggybrain.ai/how-it-works) (the sidebar's **Help & docs**).

## What Doggybrain is

Doggybrain is your personal AI hub: **About you, one library of skills and one memory**, shared by every AI client you connect (Claude, ChatGPT, Cursor, Claude Code, Codex and any MCP client). Tell one client something, and the next one knows it. Write a skill once, and every client can use it.

It is a hub, not an agent: your AI clients do the thinking. Doggybrain serves them your context and your tools when they ask, and keeps the risky parts under your control.

- **About you** — who you are, what you work on, how you like answers. Every client reads it.
- **Skills** — reusable instructions in the open Agent Skills format, plus ready-made rituals (remember, morning brief, meeting prep, weekly review, read later, handoff).
- **Memory** — notes and dated facts every client can read and write: in Doggybrain's database, a GitHub repository or Google Drive (both Obsidian-friendly).
- **Profiles** — each AI client uses a profile: its role, its instructions, and one rule per tool (Always allow, Needs approval, Blocked), starting from a mode: _Acts directly_, _Asks first_, _Notes only_ or _Read only_.
- **Guardrails** — outside content is labelled as data, outgoing messages wait for your approval, and every tool call is logged per client.
- **Connectors** — only what your clients' own connectors lack: LinkedIn, WhatsApp, a real browser, paywalled articles, any HTTP API as a tool. Gmail, Slack or Notion are available too, but use your client's own connector when it has one.

If you just finished the Welcome wizard: say **“Set up my Doggybrain”** in your AI client. A short interview writes About you and suggests the rituals that fit your week. Then come back here to look at what it saved.

## The dashboard, page by page

### Overview

What your assistants are doing, and what every AI client knows about you: what waits for your OK, your assistants (clients on an _Asks first_ profile, with today's activity and budget), your brain at a glance with a Getting started checklist, and this week's usage.

### Inbox

What waits for you. **Actions to approve**: a client called a tool its profile marks _Needs approval_; you see the profile, the client, the tool and its exact arguments, then **Approve** (the client's next call runs exactly these arguments, once) or **Refuse**. **Proposals**: changes to About you, facts or skills proposed by a client that must ask first, shown as a diff; **Accept**, **Edit, then accept** or **Refuse**. Open the Inbox from your own bookmark rather than from a link an assistant relays.

**Approve in the AI client.** When the client can ask you itself (MCP elicitation, for clients that speak the 2026-07-28 protocol), an action to approve is shown right in the conversation, with the same details as the Inbox card: approve it there and it runs at once, exactly as shown, once; decline it and nothing is done. Clients that cannot ask you, or that do not answer, fall back to the Inbox. Each profile chooses under **Permissions → Where do I approve?**: _In the AI client (recommended)_ or _In the Inbox_. A profile in _Asks first_ mode always uses the Inbox (it is meant for clients nobody watches). Settings changes proposed by an assistant and proposals (About you, facts, skills) always stay in the Inbox. Activity marks the decisions made "in the AI client".

### Activity

What each AI client did, in plain words, newest first, with what came of it (Done, Waiting for you, Proposed, Refused, Failed). Filter by client, or show errors only.

### About you

What every client knows about you. Write it here, or use a note of your memory. **History** keeps the last 50 versions. To move it with the rest of your brain to another instance, see **Settings → Your data** ([Move your Doggybrain](#move)).

### Skills

Browse, edit and create skills. **Add a skill**: write one, from a template (the rituals), import a file (`SKILL.md` or `.zip`), from a URL, or compose one from a tool. **Use your skills in every AI client** gives the Doggybrain skill for Claude and ChatGPT and the native copy for Claude Code and Codex.

→ See [Authoring skills](#skills).

### Memory

Three tabs. **Notes**: your notes and facts, by folder and by subject, with who wrote each one. **Search**: the keywords index (always on, **Reindex**) and search by meaning (off until you flip **Understand meaning, not just words** — built in, nothing to set up; the notice next to the switch says which services receive the text — or an advanced provider). **Storage**: where your notes live (Doggybrain database, GitHub repository or Google Drive), **Move your notes** between them, and the Obsidian set-up.

→ See [Storage](#storage).

### Connectors

Turn tools on by pasting their credentials. Each connector has a setup guide and a **Test connection** button. Google, Slack, Notion and LinkedIn/WhatsApp take several accounts.

→ See [Connector setup](#connectors).

### Profiles

The brief each AI client gets. Your clients start on the default profile, **Chief of Staff** (rename it as you like). Each profile shows whether it includes **About you** (every profile does unless you turn it off); its own instructions add on top. A profile has its name and role, **Instructions** (include About you or not, add your own, preview what the profile sends), **Permissions** (the mode, then one rule per tool, grouped like the sidebar: **Your brain** — About you, Memory, Skills —, **Connectors**, one row per app with its switch, and **Doggybrain**, the dashboard's own tools; each row sums up its rules, e.g. "7 always allowed · 2 ask you · 1 blocked", with group settings for read-only and write tools), **Accounts & data** (accounts per app, note folders, skill tags, and for _Asks first_ the daily budgets) and **Clients**. Before you save, Doggybrain lists what each client gains and loses. Locked rules show their reason.

### AI clients

The keys and sign-ins your AI clients use. Clients that signed in (Claude, ChatGPT, Cursor, Claude Code) appear on their own; **Connect an AI client** gives any other tool its own key with the profile you choose, or sets up an assistant that works without you. Open a row to change its profile, rename, rotate, suspend, set an expiry or revoke.

The **main key** is the one the instance was set up with. It also opens this dashboard: give each client its own connection instead. Your **admin key** opens this dashboard: never paste it into an AI client.

### Settings

- **General** — your name, time zone and language; **Connect a client by hand**; **Backup, updates and diagnostics** (full `.env` backup with secrets, the update token, caches).
- **Storage** — where your instance keeps its data (`Upstash Redis`, `Filesystem`, or a warning state), with migration and recovery. → See [Storage modes & data persistence](#storage).
- **Your data** — take your brain to go as one `.dbrain` file, bring one in from another instance, or keep a readable copy (Markdown in a zip). → See [Move your Doggybrain](#move).
- **Health** — your version and updates (**Check for updates**, **Update now**), connector health, the MCP address, recent calls and **Technical logs**.
- **Documentation** — these pages.
- **Developer mode** adds **Tools** (every tool with its own switch) and a **Playground** to run any tool with your own arguments.

The menu under your name (bottom of the sidebar) has **Appearance** (Light, Dark, System), your version and storage, and **Sign out**.

## Where to start

### "I want my clients to know me"

1. In your AI client, say **“Set up my Doggybrain”**.
2. Answer the short interview; it writes **About you**.
3. Open **About you** here to check or edit it.

### "I want to connect another AI client"

1. Claude, ChatGPT, Cursor, Claude Code: add your instance URL (`https://<your-instance>/api/mcp`) and sign in. On the consent page, pick its profile.
2. Other clients: open **AI clients → Connect an AI client → A tool that needs a key**, pick its profile, and paste the key into the client.

### "I want to add a tool"

1. Open **Connectors** and pick the one you need.
2. Follow its setup guide, paste the credentials, click **Test connection**.
3. Once it shows green, its tools are available to every connected client (within each client's profile).

If **Settings → Storage** shows an orange `Filesystem (temporary)` badge, fix that first — your credentials would vanish otherwise. See [Storage](#storage).

### "I want to try a skill"

1. Open **Skills → Add a skill → From a template** and install a ritual (for example `morning-brief`).
2. In any connected client, say “morning brief”.
3. To test without a client: turn on **Developer mode** in Settings, open **Playground**, pick the skill, run it.

### "I want to stay up to date"

1. Open **Settings → General → Backup, updates and diagnostics → Updates**.
2. Paste a GitHub token with _Contents: read & write_ on your Doggybrain repository, click **Save token**, then **Test connection**.
3. Open **Settings → Health**: the Version card shows whether a new release is out, with **Update now**.

Even without a token, **Settings → Health** says when a new release is out; the token is what lets **Update now** install it.

A daily check runs in the background; **Check for updates** forces a re-check. **Update now** copies the new release's files into your repository as one commit (or uses GitHub's _Sync fork_ if your repository is a fork), and Vercel redeploys on its own. If you edited a file that the release also changes, nothing is written and the files are listed.

To turn the feature off, set `KEBAB_DISABLE_UPDATE_API=1` in your environment variables.

### "I want to move to another instance"

1. **Settings → Your data → Take your brain to go** on the old instance: one `.dbrain` file with About you, skills, memory, notes, profiles and their rules, and settings. Tick **Include secrets** to bring your connector keys too, encrypted with a passphrase.
2. **Settings → Your data → Bring your brain** on the new one (or **I already have a Doggybrain → Import my brain** on the last welcome screen). You see what is new, already here or different before anything is written; nothing is deleted.
3. Connect your AI clients again: their keys stay with the old instance. The full walk-through is in [Move your Doggybrain](#move).

## When stuck

- Open **Activity** for the most recent call, or **Settings → Health → Technical logs** for the raw view.
- Read [Troubleshooting](#troubleshooting) for the most common issues, including storage problems.
- Read the [FAQ](#faq) for design questions.
- Still stuck? [Open an issue](https://github.com/Yassinello/doggybrain/issues) with your Doggybrain version (the menu under your name), the connector involved, and the Activity entry if there is one.

## See also

→ [Getting started](#getting-started) — the deploy, if you skipped it
→ [Storage](#storage) — where your data lives and how durable it is
→ [Connector setup](#connectors) — credentials, connector by connector
