# Backup and restore

Doggybrain keeps everything you build in it (About you, skills, profiles,
memory, custom tools, settings and saved connector keys) in its **storage**:

- **Upstash Redis** on Vercel (or any host with `UPSTASH_REDIS_REST_URL` /
  `UPSTASH_REDIS_REST_TOKEN`, or the Marketplace `KV_REST_API_*` pair);
- the **filesystem storage** `data/kv.json` on a local or Docker instance
  (`./data` is the compose volume);
- your **notes** live where you chose: GitHub, Google Drive, a folder, or the
  storage itself.

The instance's own keys (`MCP_AUTH_TOKEN`, `ADMIN_AUTH_TOKEN`, the storage
credentials, `CRON_SECRET`, `DOGGYBRAIN_MASTER_KEY`) live in your host's
environment variables or `.env`. They are never in a backup file: keep them in
your password manager.

**The master key (`DOGGYBRAIN_MASTER_KEY`) encrypts the connector keys saved
in the storage** (Settings → Health → Protect your secrets). Back it up: a
storage backup without it holds only ciphertext. **Losing it = reconnecting
your connectors** — your notes, skills, profiles and settings are not
affected; set a new key, choose *Start over* in Settings → Health, then
reconnect the connectors that say "reconnect needed".

There are three layers. Use the first one; add the second for a server you
cannot afford to lose; the third is for operators.

## 1. The `.dbrain` file (everyone)

**Settings → Your data → Take your brain to go → Download my brain (.dbrain).**

One file with About you and your instructions, skills, profiles, memory facts,
notes, custom tools, API connections (without their keys), connector and
instance settings, and the list of AI clients (without their tokens).

- **Include secrets** adds the connector keys and tokens, encrypted with a
  passphrase you choose. Without the passphrase they cannot be read; without
  secrets, you add the keys again after a restore.
- If your notes are on GitHub or a folder, you can either copy them into the
  file or keep them where they are (the new instance reads the same place).
- The file holds a checksum of every part; an altered or truncated file is
  refused on import.

Make one **before every update**, after a big change, and on a schedule that
matches how much you would hate to redo the work (weekly is a good default).
Store it outside the instance: your computer, a cloud drive, a password
manager attachment if you included secrets.

### Restore

1. Start from a working instance: a fresh deploy (see the README Quick Start)
   or the damaged one once it runs again.
2. **Settings → Your data → Bring your brain**, choose the `.dbrain` file.
   You see what will change before anything is written.
3. Pick **Keep what is here, add what is missing** (recommended) or **Replace
   it with the version in the file**. Either way nothing is deleted and the
   main key stays.
4. If the file has secrets, type the passphrase.
5. Reconnect your AI clients (they are listed, without their old tokens). The
   search index is derived data: it is rebuilt after the import.

On a fresh instance the first-run page offers the same import: **I already
have a Doggybrain → Import my brain**.

## 2. Storage-level backups (servers)

The `.dbrain` file is the portable copy; a storage backup is the
point-in-time copy of everything, counters and audit trail included.

### Upstash

- Upstash offers database backups and restores from its console (look for
  the Backups section of your database; what is available depends on your
  plan — check Upstash's documentation). Without them, rely on the `.dbrain`
  file and the CLI export below.
- Restoring a backup rolls the whole instance back to that day: settings,
  keys saved from the dashboard, devices and sessions.
- Never point two instances at the same database.

### Docker / local (`data/kv.json`)

The filesystem storage is one JSON file. Back up the `./data` folder:

```bash
# Consistent copy: stop, copy, start (a few seconds of downtime).
docker compose stop
tar czf "doggybrain-data-$(date +%F).tgz" data/
docker compose start
```

Restore by putting the folder back before starting the container, with the
same `DOGGYBRAIN_MASTER_KEY` in `.env`. Keep the archive private: with a
master key its connector keys are encrypted, without one they are in clear.

Never build the Docker image from a folder whose `data/` or `.env` you would
not publish — `.dockerignore` and the build check keep them out, but a backup
belongs outside the source tree.

## 3. Operator CLI (all keys, JSON)

With the storage credentials in your shell, the CLI exports every key of the
storage as JSON:

```bash
npm run backup:export > backup.json                 # current tenant, secrets included
npm run backup:export -- --no-secrets > backup.json # shareable, secrets redacted
npm run backup:import -- backup.json --mode=merge   # or --mode=replace
```

`--scope=all` covers every tenant. A full export contains secrets (encrypted
when the instance has a master key — restore it with the same key): treat it
like a password.

## What is never backed up

- The instance's own keys and the storage credentials (environment only).
- OAuth codes and tokens of the AI clients, device tokens: clients connect
  again after a restore.
- Derived data: the search index (rebuilt), rate-limit and usage counters.

## Checklist

- [ ] Main key, admin key, storage credentials and `DOGGYBRAIN_MASTER_KEY` in
      a password manager.
- [ ] A recent `.dbrain` file (with secrets, passphrase stored separately).
- [ ] On a server: Upstash backups enabled, or a scheduled copy of `./data`.
- [ ] Once a year, restore the `.dbrain` file into a throwaway instance to
      check it opens.
