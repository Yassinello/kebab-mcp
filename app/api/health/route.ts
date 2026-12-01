// BOOTSTRAP_EXEMPT: public liveness endpoint — cannot block on KV rehydrate; handler has a hard 1.5s budget. Bootstrap state is surfaced as a read-only field (`bootstrap.state`) and never mutated by an anonymous probe (a persisted bootstrap is peeked read-only, within the budget); a request carrying a key may rehydrate (bounded) so a signed-in owner is recognised on a cold lambda.
// PIPELINE_EXEMPT: public liveness endpoint with 1.5s hard budget; cannot afford pipeline overhead on the uptime-monitor hot path. `?deep=1` branch does admin-auth inline.
import { VERSION } from "@/core/version";
import { resolveRegistryAsync } from "@/core/registry";
import { checkAdminAuth, extractToken } from "@/core/auth";
import { withTimeout } from "@/core/timeout";
import { getContextKVStore } from "@/core/request-context";
import { pingKV } from "@/core/kv-store";
import {
  getBootstrapState,
  getLastRehydrateAt,
  hasPersistedBootstrap,
  rehydrateBootstrapAsync,
} from "@/core/first-run";
import { getActiveDestructiveVars } from "@/core/env-safety";
import { getConfig } from "@/core/config-facade";
import { toMsg } from "@/core/error-utils";
import { classifyHealthMessage, type HealthReason } from "@/core/connector-status";

/**
 * Public health endpoint.
 *
 * `GET /api/health` — liveness. Without admin auth: `{ ok, version }` only
 * (A-02). With admin auth (dashboard session), the observability payload
 * (OBS-01, SAFE-02):
 *   {
 *     ok,
 *     version,
 *     bootstrap: { state: "pending" | "active" | "error" },
 *     kv: { reachable, lastRehydrateAt: ISO | null },
 *     warnings?: [{ code, var, message }]   // omitted when empty
 *   }
 * No secrets, no env values, no tenant info. Hard-capped at 1.5 s total
 * so Vercel's uptime monitors never time out on a slow Upstash.
 *
 * `GET /api/health?deep=1` — admin-gated deep health check. Runs each
 * enabled connector's `diagnose()` hook in parallel and returns
 * per-connector status. The response reveals which connectors are
 * active and their raw error messages (fingerprinting risk), so this
 * path requires admin auth.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const deep = url.searchParams.get("deep") === "1";

  if (!deep) {
    // A-02 (2026-11 audit): an anonymous caller (uptime monitor, scanner)
    // only learns that the instance is up and its version. Whether it is
    // waiting to be claimed, its storage and its env warnings are for the
    // signed-in owner (the dashboard calls this with its session).
    // A signed-in owner on a cold lambda of a /welcome-installed instance:
    // load the key from KV first, so the session is recognised.
    if (extractToken(request) && getBootstrapState() === "pending") {
      await Promise.race([
        rehydrateBootstrapAsync().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 700)),
      ]);
    }
    const anonymous = await checkAdminAuth(request).then(
      (denied) => denied !== null,
      () => true
    );
    if (anonymous) {
      return Response.json({ ok: true, version: VERSION });
    }
    // OBS-01 / SAFE-02: enriched payload for the owner. Everything inside this
    // block has to finish in <1500 ms — use Promise.race / timeouts
    // defensively so a slow KV cannot hang a public liveness probe.
    const HEALTH_BUDGET_MS = 1500;
    const started = Date.now();
    const body: Record<string, unknown> = {
      ok: true,
      version: VERSION,
      bootstrap: { state: getBootstrapState() },
      kv: { reachable: false, lastRehydrateAt: null as string | null },
    };
    // AI clients (2026-11): on a cold lambda of an instance set up through
    // /welcome (token in KV, no MCP_AUTH_TOKEN) the in-memory state says
    // "pending" until a request rehydrates it. Peek at KV (read only).
    const pending = getBootstrapState() === "pending";
    try {
      const kvWork = Promise.all([
        pingKV(),
        getLastRehydrateAt(),
        pending ? hasPersistedBootstrap().catch(() => false) : Promise.resolve(false),
      ]);
      const [kvStatus, lastRehydrate, persisted] = (await Promise.race([
        kvWork,
        new Promise<[{ reachable: boolean }, Date | null, boolean]>((_, reject) =>
          setTimeout(
            () => reject(new Error("health-budget-exceeded")),
            HEALTH_BUDGET_MS - (Date.now() - started)
          )
        ),
      ])) as [{ reachable: boolean }, Date | null, boolean];
      body.kv = {
        reachable: kvStatus.reachable,
        lastRehydrateAt: lastRehydrate ? lastRehydrate.toISOString() : null,
      };
      if (persisted) body.bootstrap = { state: "active" };
    } catch {
      // Budget exceeded or KV backend unavailable. Report unreachable and
      // move on — liveness itself is still "ok" as long as the handler
      // returns a 200 within the budget.
      body.kv = { reachable: false, lastRehydrateAt: null };
    }

    // SAFE-02: surface destructive env vars that are active in an
    // environment they were not designed for. Only present when the
    // array is non-empty — keeps the happy-path payload minimal.
    const activeDestructive = getActiveDestructiveVars().filter((a) => !a.allowed);
    if (activeDestructive.length > 0) {
      body.warnings = activeDestructive.map((a) => ({
        code: "DESTRUCTIVE_ENV_VAR_ACTIVE",
        var: a.var.name,
        message: `${a.var.name} (or its legacy spelling ${a.var.legacyName}) is set in a ${getConfig("NODE_ENV") || "unknown"} deployment; ${a.var.effect}`,
      }));
    }

    return Response.json(body);
  }

  const authError = await checkAdminAuth(request);
  if (authError) return authError;

  // PERF-01: lazy resolve — the deep-health path is already past the
  // 1.5s public-budget branch at this point (we are gated behind
  // admin auth with a 60s function budget). Awaiting the registry
  // is safe.
  const registry = await resolveRegistryAsync();
  const enabled = registry.filter((p) => p.enabled);

  // Per-connector timeout — a single flaky upstream (Google token endpoint
  // taking 30s) must not block the whole health check past Vercel's 60s
  // function limit. 5s per connector × up to 13 connectors is still well
  // under the overall budget because the calls run in parallel.
  const PER_CONNECTOR_TIMEOUT_MS = 5_000;

  const checks = await Promise.all(
    enabled.map(async (p) => {
      const start = Date.now();
      if (!p.manifest.diagnose) {
        return {
          connector: p.manifest.id,
          label: p.manifest.label,
          ok: true,
          message: "no diagnose() hook",
          durationMs: 0,
        };
      }
      try {
        const diag = await withTimeout(
          p.manifest.diagnose(),
          PER_CONNECTOR_TIMEOUT_MS,
          `${p.manifest.id} diagnose()`
        );
        return {
          connector: p.manifest.id,
          label: p.manifest.label,
          ok: diag.ok,
          message: diag.message,
          durationMs: Date.now() - start,
        };
      } catch (err) {
        return {
          connector: p.manifest.id,
          label: p.manifest.label,
          ok: false,
          message: toMsg(err),
          durationMs: Date.now() - start,
        };
      }
    })
  );

  const degraded = checks.filter((c) => !c.ok);
  const allDown = checks.length > 0 && degraded.length === checks.length;
  const overall = allDown ? "down" : degraded.length > 0 ? "degraded" : "ok";

  // MEDIUM-2: Write health sample directly to KV with a dedicated key pattern.
  // This bypasses the LogStore entirely — avoids loading all logs then filtering.
  // Key format: `health:sample:<timestamp>` for efficient prefix-based listing.
  //
  // SEC-01b (v0.10): tenant-scoped via getContextKVStore + 7-day TTL to
  // stop unbounded key growth. Pre-v0.10, samples lived globally under
  // `health:sample:<ts>` with no TTL.
  // UX audit U22: a failed check keeps WHY (a classified code, never the
  // raw message) so Connectors and Health can say "token rejected".
  const connectorMap: Record<string, { ok: boolean; latencyMs: number; reason?: HealthReason }> =
    {};
  for (const c of checks) {
    connectorMap[c.connector] = {
      ok: c.ok,
      latencyMs: c.durationMs,
      ...(c.ok ? {} : { reason: classifyHealthMessage(c.message) }),
    };
  }
  const sampleTs = Date.now();
  const sample = { ts: sampleTs, overall, connectors: connectorMap };
  const HEALTH_SAMPLE_TTL_SECONDS = 7 * 24 * 3600;
  const kv = getContextKVStore();
  // fire-and-forget OK: deep-health sample is best-effort telemetry; caller returns the live response regardless
  void kv
    .set(`health:sample:${sampleTs}`, JSON.stringify(sample), HEALTH_SAMPLE_TTL_SECONDS)
    .catch((err: Error) => console.error("[Doggybrain] Health sample write failed:", err.message));

  return Response.json({
    ok: degraded.length === 0,
    version: VERSION,
    checked: checks.length,
    degraded: degraded.length,
    connectors: checks,
  });
}
