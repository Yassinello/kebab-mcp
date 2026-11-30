---
title: Move your Doggybrain
summary: Take your brain to go — one file to move everything to another instance, without a terminal
order: 27
---

Your Doggybrain is yours: you can move it to another instance — a new host (from Vercel to Railway, say), a new account, a fresh install — in a few clicks. Everything comes along: About you, skills, memory, notes, profiles and settings.

## 1. Take your brain to go

On the instance you leave: **Settings → Your data → Take your brain to go**.

1. Check the summary: how many skills, notes, memory facts, profiles… the file will hold.
2. **Notes in GitHub or Google Drive?** Choose to include them in the file (a full copy), or to keep them where they are (the new instance reads the same repository or folder).
3. **Include secrets** (optional): your connector keys and tokens travel too, encrypted with a passphrase you type. Choose a short sentence of a few words. Doggybrain never keeps it: without it, nobody can read the secrets in the file — not even you.
4. Click **Download my brain**. You get `doggybrain-<date>.dbrain`. Keep it somewhere safe, especially with secrets inside.

**Never in the file:** the instance's own keys (main key, admin key, database and host credentials), the keys of your AI clients, the activity log, budgets and the search index (rebuilt after the import).

## 2. Bring your brain

On the new instance, either:

- right after setting it up: on the last welcome screen, **I already have a Doggybrain → Import my brain**; or
- any time later: **Settings → Your data → Bring your brain**.

Then:

1. Choose the `.dbrain` file. Doggybrain checks it (every part against its checksum: a damaged or edited file is refused) and shows what will be **new**, what is **already here**, and what is **different here**. Nothing is written yet.
2. Choose what happens when something is different: **keep what is here and add what is missing** (recommended), or **replace it with the version in the file**. Either way nothing is deleted.
3. Secrets in the file? Type the passphrase and click **Check**, or choose to leave them out.
4. Click **Bring my brain**. The import runs in steps with a progress bar; if the page closes, choose the same file again: it continues where it stopped. The search index is rebuilt at the end.

## 3. After the move

- **Connect your AI clients again.** Their keys stay with the old instance (on purpose). The result lists them: open **AI clients → Connect** and give each one its profile back. Your profiles arrive with their rules.
- **Secrets left out?** Add the keys again in [Connectors](/config?tab=connectors), and the GitHub token in Memory → Storage if your notes stayed in GitHub.
- **Check, then retire the old instance.** Ask your AI client something it should know about you. Once you are happy, you can delete the old instance.

## Good to know

- The file format has a version. A file made by a newer Doggybrain asks you to update this instance first.
- A readable copy (Markdown files in a zip, opens in Obsidian) is still there, under **Settings → Your data → A readable copy**. It does not carry profiles' rules, connector settings or secrets: use it to keep a copy, use the `.dbrain` file to move.
- The AI-side backup tools (`mcp_backup_*`) are unchanged: they never export secrets and never write profiles.
