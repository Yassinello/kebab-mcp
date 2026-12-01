# Doggybrain — Hosting Guide

Doggybrain is host-agnostic. What changes between hosts is the **state
layer**: where `mymcp:*` keys live, how many processes share them, and
how graceful the shutdown story is. The matrix below picks a safe
combination for your target. Default to **Vercel + Upstash** or
**Docker single-replica + filesystem KV** if you are unsure.

For working boot examples, see [`docs/examples/`](./examples/).

---

## Host compatibility matrix

| Target              | Persistence default                       | Scaling model               | Required env vars                                                                                              | Healthcheck path | SIGTERM handling                                            | Volume mount                   | Migration checklist from Vercel                                                    |
| ------------------- | ----------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------- |
| Vercel              | Upstash KV (Marketplace or manual)        | Serverless (ephemeral λ)    | `MCP_AUTH_TOKEN`, `KV_REST_API_URL` or `UPSTASH_REDIS_REST_URL` (+ `_TOKEN`)                                   | `/api/health`    | N/A — lambdas are SIGKILL'd by the runtime                  | N/A                            | Baseline — no migration needed                                                     |
| Docker 1-replica    | Filesystem KV (`./data/kv.json`)          | Single persistent process   | `MCP_AUTH_TOKEN` + `ADMIN_AUTH_TOKEN` (or `KEBAB_ADMIN_TOKEN_FALLBACK=1`)                                     | `/api/health`    | 5s graceful drain (override via `KEBAB_SHUTDOWN_TIMEOUT_MS`) | `./data:/app/data`             | Export env, `docker compose up -d`                                                 |
| Docker N-replica    | Upstash KV (mandatory)                    | Load-balanced persistent    | `MCP_AUTH_TOKEN`, `ADMIN_AUTH_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, **`KEBAB_DURABLE_LOGS=1`** (mandatory) | `/api/health`    | 5s graceful drain (override via `KEBAB_SHUTDOWN_TIMEOUT_MS`) | None (state in Upstash)        | Export env, switch to Upstash, set `KEBAB_DURABLE_LOGS=1`                          |
| Fly.io              | Upstash KV (recommended) or Fly volume    | Horizontal (machines)       | Same as Docker N-replica + **`KEBAB_DURABLE_LOGS=1`**                                                          | `/api/health`    | 5s graceful drain (Fly sends SIGINT then SIGTERM)           | Fly volume at `/app/data` if FS KV | Same as Docker N-replica; `fly.toml` checks at `/api/health`                       |
| Render              | Upstash KV (Render disks are per-service) | Horizontal (instances)      | Same as Docker N-replica + **`KEBAB_DURABLE_LOGS=1`**                                                          | `/api/health`    | 5s graceful drain (Render grace window = 30s)               | N/A (state in Upstash)         | Same as Docker N-replica                                                           |
| Cloud Run           | Upstash KV (mandatory — stateless)        | Serverless + horizontal     | Same as Docker N-replica + **`KEBAB_DURABLE_LOGS=1`**                                                          | `/api/health`    | 10s default grace window — our 5s drain fits inside it      | N/A                            | Same as Docker N-replica; set `--min-instances=1` to avoid cold starts             |
| Bare-metal          | Filesystem KV or Upstash (operator choice) | Single or clustered (choice) | `MCP_AUTH_TOKEN` + Upstash vars if clustered (+ `KEBAB_DURABLE_LOGS=1` if multi-node)                          | `/api/health`    | 5s graceful drain via `systemd` or pm2                      | `./data/` mounted by operator  | Most flexible; filesystem for single-node, Upstash for HA                          |

---

## Vercel: Deploy Button vs. fork

The recommended Vercel path is the **Deploy Button** (`VERCEL_DEPLOY_BUTTON_URL`
in `app/landing/deploy-url.ts`): it creates a copy of the repo in the user's
GitHub account, the Vercel project, and a free Upstash KV store (`stores`
parameter) in one pass. The copy is not a GitHub fork, so dashboard updates use
**release sync** (`src/core/release-sync.ts`) instead of `merge-upstream`.
Fork + Import remains supported and keeps `merge-upstream`, but it is
presented as the **contributor** path: GitHub forces every fork of a public
repo to be public, so an instance deployed from a fork lives in a public repo
(docs/specs/cdc-instances-testeurs.md, DEP-10).

Copies of the repo do not run upstream's GitHub Actions: every job is guarded
by `github.repository == 'Yassinello/doggybrain'` (CI-10; the old `kebab-mcp` name is accepted until the repo is renamed). Release sync never
writes `.github/workflows/`, so copies made before that guard keep their old
workflow files until the owner updates them by hand.

Possible improvement, not done: a `redirect-url` parameter on the button would
bring the user straight back to their instance's `/welcome` after the deploy.
It was left out because it needs a registered Vercel integration, which the
account owner has to create by hand (phase 2 spec, DEP-05). Until then, users click *Continue to Dashboard* →
*Visit* (the `/deploy` page says so).

## Master key (`DOGGYBRAIN_MASTER_KEY`)

Connector keys saved from the dashboard are encrypted at rest with a key held
by the host, outside the storage (docs/SECURITY.md §3g). The Deploy Button
does not ask for it — a random value cannot be generated there, and asking a
first-time owner to produce one would block the deploy — so the instance asks
instead: **Settings → Health → Protect your secrets** generates a key in the
browser, shows it once, and gives the steps:

- **Vercel**: Project → Settings → Environment Variables → add
  `DOGGYBRAIN_MASTER_KEY` (all environments) → Deployments → ⋯ → Redeploy.
  With `VERCEL_TOKEN` + `VERCEL_PROJECT_ID` set, "Set it up on Vercel for me"
  writes the variable and redeploys.
- **Docker**: add `DOGGYBRAIN_MASTER_KEY=<key>` to `.env` next to
  `docker-compose.yml`, then `docker compose up -d` (`restart` does not
  reload `.env`). Or generate one yourself: `openssl rand -base64 32`.

Without the key the instance runs as before (secrets in clear, a warning in
Health). Once set, existing secrets are encrypted in place at the next
requests. Keep a copy in your password manager: losing it means reconnecting
the connectors (docs/BACKUP.md). Moving hosts: carry the key with the storage.

---

## Persistence modes

Doggybrain detects the state backend at boot from env vars alone. See
`src/core/kv-store.ts` for the selection logic.

- **Filesystem KV** (`./data/kv.json`) — durable on any persistent disk.
  **NOT safe across replicas** — each process holds its own copy. Perfect
  for single-replica Docker, Fly single-machine, and bare-metal single-node.
- **Upstash KV** — durable, HTTP-based, safe across replicas. **Required**
  for any host that runs more than one process in parallel (Docker N-replica,
  Fly multi-machine, Render multi-instance, Cloud Run). Accepts both
  `UPSTASH_REDIS_REST_*` (manual) and `KV_REST_API_*` (Vercel Marketplace)
  naming; see `.env.example` for details.
- **`/tmp` fallback** — used only on Vercel when Upstash is not configured,
  and only for the cold-start bootstrap handshake (`/tmp/mymcp-kv.json`).
  Ephemeral — evaporates ~15 minutes after last traffic. **Never** relied
  on for long-term persistence; treated as a last-resort cache only.

**Built-in search by meaning needs Upstash Redis.** Memory → Search →
*Understand meaning, not just words* creates an Upstash Redis Search index
(`vsem-doggybrain`, keys `vsem:*`, a `HYBRID` field: Upstash computes the
embeddings with OpenAI) in the **same** Upstash Redis database as the KV —
no extra credentials. A self-hosted instance on the filesystem KV (or on a
Redis that is not Upstash, behind a REST gateway) cannot use it: the screen
says so and offers the advanced providers (an Upstash Vector index —
`UPSTASH_VECTOR_REST_URL` / `_TOKEN` — or Cloudflare Workers AI). The
database must have Redis Search with `HYBRID` fields (Upstash, October
2026); the free plan reportedly allows one search index and about 10,000
documents (passages) — `KEBAB_SEMANTIC_MAX_DOCUMENTS` raises the cap on a
paid plan.

---

## Healthcheck endpoint

Two variants of `/api/health` are available:

- **`GET /api/health`** — public, cheap, returns `{ ok, version, warnings?, bootstrap?, kv? }`.
  **Use this for container `HEALTHCHECK` directives** (Docker, Fly, Cloud Run,
  Kubernetes liveness probe). It is hard-capped at 1.5s total and never
  leaks secrets.
- **`GET /api/health?deep=1`** — admin-gated (`Authorization: Bearer <ADMIN_AUTH_TOKEN>`),
  runs `diagnose()` on every enabled connector. **Use this for operator
  probes** (Grafana synthetic monitors, Healthchecks.io, Better Uptime),
  NOT for container-orchestrator liveness checks — it hits external APIs
  and will take several seconds on a healthy deploy.

The root `docker-compose.yml` and the examples under `docs/examples/`
all use the basic `/api/health` path for their `HEALTHCHECK`.

---

## SIGTERM handling

Every persistent-process deployment (Docker, Fly, Render, Cloud Run,
bare-metal) runs via the `server.js` wrapper at the repo root. It
installs a SIGTERM + SIGINT handler that:

1. Logs `[shutdown] Received SIGTERM, draining in <N>ms...`.
2. Lets in-flight requests finish naturally (the wrapper does NOT close
   the HTTP server — it relies on Next's active-handle bookkeeping so
   connections flush cleanly).
3. After the drain window elapses, calls `process.exit(0)`.

Defaults:

- **Drain window:** 5000 ms.
- **Override:** `KEBAB_SHUTDOWN_TIMEOUT_MS=<ms>` in the container env.
- **Minimum:** 1000 ms (the wrapper clamps small values upward).

Tune per host based on the orchestrator's termination grace period:

| Host       | Grace window  | Recommended drain       |
| ---------- | ------------- | ----------------------- |
| Docker     | 10s default   | 5000 (fits inside 10s)  |
| Fly.io     | 30s default   | 5000–10000              |
| Render     | 30s default   | 5000–10000              |
| Cloud Run  | 10s default   | 5000 (fits inside 10s)  |
| Kubernetes | `terminationGracePeriodSeconds` (default 30) | 5000–10000 |

Vercel lambdas ignore SIGTERM — the runtime SIGKILLs them at the
invocation deadline. `KEBAB_SHUTDOWN_TIMEOUT_MS` is a no-op on Vercel.

---

## Client IP and reverse proxies (`KEBAB_TRUSTED_PROXY_HOPS`)

Anonymous endpoints (first-run claim, OAuth, webhooks, setup checks) are
rate limited per client IP. Where that IP comes from depends on the host:

- **Vercel:** the platform writes `x-forwarded-for`; nothing to set.
- **Behind a reverse proxy** (Caddy, nginx, Traefik, a load balancer, a
  CDN): set `KEBAB_TRUSTED_PROXY_HOPS` to the number of proxies in front
  of the server that append to `x-forwarded-for` (1 for one reverse proxy,
  2 for CDN + reverse proxy). The client is the entry that many positions
  from the right; entries further left are written by the client and are
  never trusted. Only set it when the server is reachable **only** through
  those proxies.
- **Not set (the default off Vercel):** `x-forwarded-for` is ignored. Next
  fills that header from the socket only when the request has none, so on
  a server reached directly (`next start`, a published Docker port) it is
  whatever the client sent, and Next 16 does not expose the socket address
  to route handlers. Every anonymous caller then shares **one** bucket:
  the limits still hold, but one noisy caller can slow down the others.

With Docker, put a reverse proxy in front of the container, publish the
container port on the proxy's network only, and set
`KEBAB_TRUSTED_PROXY_HOPS=1` in `.env` (see the comment in the root
`docker-compose.yml`).

---

## Durable logs mandatory for N-replica

When running more than one replica behind a load balancer, **set
`KEBAB_DURABLE_LOGS=1`**. Without it, each replica writes tool-call
logs to its own in-process ring buffer, and the `mcp_logs` tool will
return a non-deterministic slice depending on which replica serves the
request.

With `KEBAB_DURABLE_LOGS=1`:

- Logs aggregate in KV at the `log:*` key prefix.
- `mcp_logs` reads from KV, so every replica sees the same view.
- Retention controlled by `KEBAB_LOG_MAX_ENTRIES` and
  `KEBAB_LOG_MAX_AGE_SECONDS` (see `.env.example`).

The matrix rows for **Docker N-replica**, **Fly** (multi-machine),
**Render**, and **Cloud Run** list this as the default expectation.
Single-replica Vercel and Docker deploys are fine on the default
(`KEBAB_DURABLE_LOGS=false`) because there is only one ring buffer.

**Phase 39 note:** the code default stays `false` — we only mandate
`=1` in the deployment docs. A future milestone may auto-flip on
Upstash detection (tracked as a v0.11 follow-up).

---

## Upgrade: single-replica → multi-replica

Run through this checklist when graduating a filesystem-KV deploy to
a horizontally scaled one:

1. **Switch to Upstash.** Create an Upstash Redis instance (free tier
   at https://upstash.com) and set `UPSTASH_REDIS_REST_URL` +
   `UPSTASH_REDIS_REST_TOKEN` in the deployment env.
2. **Set `KEBAB_DURABLE_LOGS=1`.** Mandatory per above.
3. **Remove the `./data` volume mount.** Once state is in Upstash,
   the filesystem mount is not used and keeping it on one replica
   risks confusion about which backend is authoritative.
4. **Rotate `MCP_AUTH_TOKEN`** if the original was cached in logs
   or CI artifacts.
5. **Verify `/api/health`** returns 200 and the `kv.reachable: true`
   field from `/api/health?deep=1` confirms Upstash is live.
6. **Re-run the welcome flow** only if you need to re-claim the
   instance; otherwise existing tokens keep working.

---

## Migration checklist from Vercel to self-hosted

1. **Export env** from Vercel (`vercel env pull .env`) — it must include
   `DOGGYBRAIN_MASTER_KEY` if you copy the storage, or the saved connector
   keys will need reconnecting.
2. **Decide filesystem vs Upstash.** Single-replica → filesystem is
   fine. N-replica or zero-downtime deploys → keep Upstash.
3. **Adjust `KEBAB_DURABLE_LOGS`** per the matrix (default `false` for
   single-replica, `1` for multi-replica).
4. **Rotate `MCP_AUTH_TOKEN`** — the Vercel-minted token should not be
   re-used cross-environment.
5. **Boot** via `docker compose up -d` (or equivalent on Fly/Render/
   Cloud Run/bare-metal).
6. **Verify `/api/health`** returns `{ ok: true }`. Hit it via the
   container port or the LB.
7. **Run the welcome flow** if first-run state needs rebuilding — or
   copy `./data/kv.json` from a previous Docker deploy to skip.

---

## Degraded-mode contract

This matrix documents which deployment combinations protect the
concurrent first-run claim race (two browsers hitting
`POST /api/welcome/init` with the same claim cookie) and which
accept a race window as documented dev-mode behavior.

| Host     | KV backend             | Race-protection guarantee                             | Status                        |
|----------|------------------------|-------------------------------------------------------|-------------------------------|
| Vercel   | Upstash                | Atomic `SET key value NX EX` — cross-lambda safe      | Fully protected (production)  |
| Vercel   | no external KV         | Unprotected — each lambda has its own memory cache    | Not recommended for prod      |
| Docker   | FilesystemKV (1 proc)  | Write-queue serialization inside a single process     | Protected in-process only     |
| Docker   | FilesystemKV (N procs) | Cross-process race possible — FilesystemKV not atomic | Not protected — use Upstash   |
| Node dev | MemoryKV               | Map.has guard inside one process                      | Dev only — single-process     |

### What "protected" means

The winner minting call returns `200 { ok: true, token }`.
The loser returns `409 { error: "already_minted" }` with no token
in the body. The loser re-enters via the already-initialized
paste-token flow.

### What "unprotected" means

Both concurrent callers may return `200` with different tokens.
The last write wins; one browser holds a token that is NOT the
one persisted. Acceptable for single-user local dev; NOT
acceptable for multi-user or production.

### How to upgrade

- Vercel + Upstash: set `UPSTASH_REDIS_REST_URL` +
  `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` +
  `KV_REST_API_TOKEN`) in Vercel env vars.
- Docker multi-process: point the container at an external Upstash
  (or Redis with a compatible REST gateway) via the same env vars.
  FilesystemKV is for single-process deployments only.

### Related code paths

- Helper: `src/core/first-run.ts` → `flushBootstrapToKvIfAbsent()`
- Route: `app/api/welcome/init/route.ts` 409 "already_minted" branch
- Tests: `tests/integration/welcome-init-concurrency.test.ts`

---

*See also:*
*- `docs/examples/docker-compose.single.yml` — 1-replica filesystem starter.*
*- `docs/examples/docker-compose.multi.yml` — N-replica Upstash + LB.*
*- `.env.example` — every env var documented with defaults and scope.*
