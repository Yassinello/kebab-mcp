import { resolveRegistryAsync } from "@/core/registry";
import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  rateLimitStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { getLogger } from "@/core/logging";
import { getConfig } from "@/core/config-facade";
import { toMsg } from "@/core/error-utils";
import { getContextKVStore } from "@/core/request-context";
import { getVaultSemantic } from "@/connectors/vault/lib/select";
import { continueInBackground, originOf } from "@/connectors/vault/lib/search/background";
import { jobStep } from "@/connectors/vault/lib/search/jobs";

const DEBOUNCE_TTL_SECONDS = 1800; // 30 min

const logger = getLogger("cron.health");

/**
 * v0.1.34: the meaning index keeps indexing without the dashboard open —
 * the daily run resumes an unfinished indexing (on the server, link after
 * link, `background.ts`). Never fails the health check.
 */
async function resumeMeaningIndex(ctx: PipelineContext): Promise<boolean> {
  try {
    const s = await getVaultSemantic();
    if (s.state !== "on") return false;
    const st = await s.engine.status();
    if (st.state === "ready" || st.full || st.job?.pausedUntil) return false;
    continueInBackground({
      kv: getContextKVStore,
      task: "vector",
      origin: originOf(ctx.request),
      link: 0,
      step: jobStep("vector"),
    });
    return true;
  } catch (err) {
    logger.warn("meaning index resume skipped", { error: toMsg(err) });
    return false;
  }
}

/**
 * Hourly cron health check (Vercel Cron).
 * Runs diagnose() on all enabled packs.
 * If MYMCP_ERROR_WEBHOOK_URL is set, alerts on degraded packs.
 *
 * Auth (fail-closed) — now enforced by `authStep('cron')`:
 * - If CRON_SECRET is set → must match Authorization: Bearer <secret>
 * - If CRON_SECRET is unset → loopback requests, and on Vercel the daily
 *   Vercel Cron call (once per slot, answered without detail — D-07,
 *   src/core/cron-status.ts)
 *
 * v0.11 Phase 41: pipeline provides rehydrate + cron-auth + rate-limit.
 * The legacy `BOOTSTRAP_EXEMPT:` marker was removed — rehydrate now runs
 * via the pipeline's `rehydrateStep`.
 *
 * PIPE-04 rate-limit scope: 120/min keyed by sha256(CRON_SECRET). A
 * legit once-per-minute Vercel Cron call will never hit 120; a
 * misconfigured cron or attacker cannot exhaust quota by spraying from
 * many IPs because the key is per-deployment-per-secret.
 */
async function cronHealthHandler(ctx: PipelineContext): Promise<Response> {
  // PERF-01: lazy resolve. Handler is already async.
  const registry = await resolveRegistryAsync();
  const results: { pack: string; ok: boolean; message: string }[] = [];

  for (const p of registry) {
    if (!p.enabled || !p.manifest.diagnose) continue;
    try {
      const diag = await p.manifest.diagnose();
      results.push({ pack: p.manifest.label, ok: diag.ok, message: diag.message });
    } catch (err) {
      results.push({
        pack: p.manifest.label,
        ok: false,
        message: err instanceof Error ? err.message : "Check failed",
      });
    }
  }

  const degraded = results.filter((r) => !r.ok);

  // Alert via webhook if any pack is degraded.
  // Phase 41 T20/POST-V0.10-AUDIT §A.1 fold-in: convert the historical
  // `.catch(() => {})` silent swallow to a log-then-swallow so the
  // `no-silent-swallows` tripwire stays green on this file.
  if (degraded.length > 0) {
    const webhookUrl = getConfig("KEBAB_ERROR_WEBHOOK_URL");
    if (webhookUrl) {
      const kv = getContextKVStore();
      // Debounce: only alert once per 30 min per degraded pack.
      const toAlert: typeof degraded = [];
      for (const pack of degraded) {
        const debounceKey = `diagnose:last-alert:${pack.pack}`;
        const lastAlert = await kv.get(debounceKey);
        if (lastAlert) {
          logger.info("diagnose alert debounced", { pack: pack.pack });
        } else {
          toAlert.push(pack);
        }
      }

      if (toAlert.length > 0) {
        try {
          await fetch(webhookUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: `[Doggybrain Health] ${toAlert.length} pack(s) degraded: ${toAlert.map((d) => `${d.pack}: ${d.message}`).join("; ")}`,
              packs: toAlert,
            }),
          });
          // Stamp debounce key for each alerted pack.
          await Promise.all(
            toAlert.map((pack) =>
              kv.set(
                `diagnose:last-alert:${pack.pack}`,
                Date.now().toString(),
                DEBOUNCE_TTL_SECONDS
              )
            )
          );
        } catch (err) {
          // silent-swallow-ok: error-webhook alert is best-effort observability; a failed alert must not break the cron health response
          logger.warn("error-webhook alert failed", {
            error: toMsg(err),
            packs: toAlert.length,
          });
        }
      }
    }
  }

  const meaningIndexResumed = await resumeMeaningIndex(ctx);

  // D-07: an unsigned Vercel Cron call (no CRON_SECRET) may be forged —
  // answer it without the per-connector detail.
  if (ctx.cronUnsigned) {
    return Response.json({
      ok: degraded.length === 0,
      reason: degraded.length ? "degraded" : "ok",
    });
  }
  return Response.json({
    ok: degraded.length === 0,
    reason: degraded.length ? "degraded" : "ok",
    checked: results.length,
    degraded: degraded.length,
    results,
    ...(meaningIndexResumed ? { meaningIndexResumed } : {}),
  });
}

export const GET = composeRequestPipeline(
  [
    rehydrateStep,
    authStep("cron"),
    rateLimitStep({ scope: "cron", keyFrom: "cronSecretTokenId", limit: 120 }),
    hydrateCredentialsStep,
  ],
  cronHealthHandler
);
