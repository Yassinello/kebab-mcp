import { resolveRegistryAsync } from "@/core/registry";
import { getInstanceConfigAsync } from "@/core/config";
import { getRecentLogs, getLogger } from "@/core/logging";
import { VERSION } from "@/core/version";
import { withAdminAuth } from "@/core/with-admin-auth";
import { getRehydrateCount } from "@/core/first-run";
import { getKVLatencySamples } from "@/core/kv-store";
import { getEnvPresence } from "@/core/env-safety";
import { toMsg } from "@/core/error-utils";
import { getConfig } from "@/core/config-facade";
import { getCronStatuses } from "@/core/cron-status";

const logger = getLogger("diagnose");

/**
 * Private admin status endpoint — requires ADMIN_AUTH_TOKEN.
 * Returns detailed pack diagnostics, tool counts, config, and recent logs.
 * Runs diagnose() on enabled packs to verify credentials actually work.
 */
async function getHandler() {
  // PERF-01: lazy resolve — this handler is already async.
  const registry = await resolveRegistryAsync();
  const config = await getInstanceConfigAsync();
  const logs = getRecentLogs();

  // Run diagnose() on enabled packs that have it
  const packs = await Promise.all(
    registry.map(async (p) => {
      let diagnosis: { ok: boolean; message: string } | undefined;
      if (p.enabled && p.manifest.diagnose) {
        try {
          diagnosis = await p.manifest.diagnose();
        } catch (err) {
          logger.warn("diagnose threw", { connector: p.manifest.id, error: toMsg(err) });
          diagnosis = { ok: false, message: toMsg(err) };
        }
      }

      return {
        id: p.manifest.id,
        label: p.manifest.label,
        description: p.manifest.description,
        enabled: p.enabled,
        reason: p.reason,
        toolCount: p.manifest.tools.length,
        diagnosis,
        tools: p.manifest.tools.map((t) => ({
          name: t.name,
          description: t.description,
        })),
      };
    })
  );

  const totalTools = registry
    .filter((p) => p.enabled)
    .reduce((sum, p) => sum + p.manifest.tools.length, 0);

  // OBS-02: cold-start-diagnostic payload. `rehydrateCount` is KV-backed
  // with a 24h sliding window, so an operator can tell at a glance
  // whether this lambda has been churning (cold-start loop) or stable
  // (single rehydrate on the warm-up request). `kvLatencySamples` is the
  // in-process ring buffer populated by pingKV and future per-op hooks.
  // `envPresent` returns only booleans — `getEnvPresence` scrubs values.
  const rehydrateCount = await getRehydrateCount();
  // D-07: scheduled jobs (vercel.json) — last run and whether it failed.
  const crons = await getCronStatuses().catch(() => []);

  return Response.json({
    version: VERSION,
    // UX audit U21: the Health tab's server section shows the commit.
    commitSha: getConfig("VERCEL_GIT_COMMIT_SHA")?.slice(0, 8) || null,
    packs,
    totalTools,
    config: {
      timezone: config.timezone,
      locale: config.locale,
      displayName: config.displayName,
    },
    recentLogs: logs.slice(0, 20).map((l) => ({
      tool: l.tool,
      status: l.status,
      durationMs: l.durationMs,
      timestamp: l.timestamp,
      error: l.error,
    })),
    crons,
    cronSecretSet: Boolean(getConfig("CRON_SECRET")),
    firstRun: {
      rehydrateCount,
      kvLatencySamples: getKVLatencySamples(),
      envPresent: getEnvPresence(),
    },
    _ephemeral: "Logs are in-memory and reset on cold start.",
  });
}

export const GET = withAdminAuth(getHandler);
