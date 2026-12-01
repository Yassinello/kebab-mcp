/**
 * /api/admin/vault/semantic — Memory spec v2 (MSR-03, MSR-07): search by
 * meaning, the state the Memory → Search screen shows and the decisions it
 * sends.
 *
 * GET  → whether search by meaning is on, its provider, which credentials
 *        are set (yes / no only — never a value), whether the vector index
 *        fits the provider (hosted embedding model, dimension), the
 *        keywords index and vector index status (notes, passages, last
 *        sync, progress with ETA, today's updates), the last evaluation,
 *        and `builtin`: whether this instance can use the built-in provider
 *        (its KV is Upstash Redis), the last probe and the index health
 *        (documents, writes still being processed, capacity).
 * POST → one of:
 *   { action: "enable", provider: "redis" | "upstash" | "workers-ai", accept: true }
 *        turns it on after the notice (accept must be true); refused when
 *        the credentials are missing or the index does not fit. For
 *        "redis" (built in, no credentials) it first creates the search
 *        index on the instance's own Upstash Redis and runs the probe; a
 *        database that cannot search by meaning is refused with a
 *        plain-English reason (`builtin_unavailable`).
 *   { action: "probe" }
 *        runs the built-in probe again (Memory → Search → Check again).
 *   { action: "disable", forget?: boolean }
 *        turns it off; `forget` also deletes this instance's vectors.
 *   { action: "credentials", vars: { UPSTASH_VECTOR_REST_URL?, … } }
 *        saves the provider credentials in the credential store (only the
 *        four keys of `VECTOR_ENV`; empty values are ignored).
 *   { action: "threshold", minSimilarity: number | null }
 *        the similarity threshold (MSR-04), e.g. from an evaluation.
 *
 * Admin only; POST is a browser-session write like other dashboard decisions.
 */
import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  browserSessionStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { errorResponse } from "@/core/error-response";
import { getContextKVStore } from "@/core/request-context";
import { getVaultSearchEngine, getVaultSemantic } from "@/connectors/vault/lib/select";
import {
  buildBuiltinIndex,
  buildVectorIndex,
  builtinAvailable,
  builtinMaxDocuments,
  checkVectorIndex,
  defaultProvider,
  minSimilarityFor,
  probeBuiltin,
  readBuiltinProbe,
  readSemanticSettings,
  semanticCredentials,
  SemanticConfigError,
  VECTOR_ENV,
  vectorNamespace,
  writeSemanticSettings,
  type SemanticProvider,
} from "@/connectors/vault/lib/search/semantic";
import { LEXICAL_MIN_COVERAGE } from "@/connectors/vault/lib/search/hybrid";
import type { RedisIndexHealth } from "@/connectors/vault/lib/search/redis-search";
import { readLastEval } from "@/connectors/vault/lib/search/eval-store";
import { saveDashboardCredentials } from "@/connectors/vault/lib/search/credentials";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

function bad(error: string, message: string, status = 400): Response {
  return Response.json({ ok: false, error, message }, { status, headers: NO_STORE });
}

async function getHandler(): Promise<Response> {
  try {
    const kv = getContextKVStore();
    const settings = await readSemanticSettings(kv);
    const lexical = await getVaultSearchEngine().status();
    const credentials = semanticCredentials();
    let check: Awaited<ReturnType<typeof checkVectorIndex>> | null = null;
    let configProblem: string | null = null;
    const available = builtinAvailable();
    const usable =
      settings.provider === "redis"
        ? available
        : settings.provider === "upstash"
          ? credentials.upstash
          : credentials.upstash && credentials.workersAi;
    // Built in: the index health (one pipelined round-trip) once the probe ran.
    const probe = available ? await readBuiltinProbe(kv) : null;
    let health: RedisIndexHealth | null = null;
    let healthError: string | null = null;
    if (available && (probe || (settings.enabled && settings.provider === "redis"))) {
      try {
        health = await buildBuiltinIndex().health();
      } catch (err) {
        healthError = err instanceof Error ? err.message.slice(0, 200) : "error";
      }
    }
    // The advanced provider whose Upstash Vector index is checked (the
    // screen shows the problem next to its connection form).
    const checkProvider: SemanticProvider =
      settings.provider === "redis" ? "upstash" : settings.provider;
    let checked: SemanticProvider = checkProvider;
    if (settings.provider === "redis" && settings.enabled && health && !health.exists) {
      checked = "redis";
      check = {
        ok: false,
        problem:
          "The built-in search index is missing from your Upstash Redis database. Turn search by meaning off and on again to recreate it.",
        info: null,
      };
    } else if (credentials.upstash) {
      try {
        check = await checkVectorIndex(checkProvider, buildVectorIndex(checkProvider));
      } catch (err) {
        if (!(err instanceof SemanticConfigError)) throw err;
        configProblem = err.message;
      }
    }
    const semantic = await getVaultSemantic();
    const vector =
      semantic.state === "on"
        ? await semantic.engine.status({ totalNotes: lexical.notes }).catch(() => null)
        : null;
    return Response.json(
      {
        ok: true,
        settings,
        credentials,
        usable,
        defaultProvider: defaultProvider(),
        builtin: {
          available,
          probe,
          health,
          healthError,
          capacity: builtinMaxDocuments(),
        },
        index: check
          ? {
              provider: checked,
              ok: check.ok,
              problem: check.problem,
              model: check.info?.embeddingModel ?? null,
              dimension: check.info?.dimension ?? null,
              similarity: check.info?.similarity ?? null,
            }
          : null,
        configProblem: semantic.state === "not-configured" ? semantic.problem : configProblem,
        lexical,
        vector,
        thresholds: {
          minCoverage: LEXICAL_MIN_COVERAGE,
          minSimilarity: minSimilarityFor(settings),
        },
        lastEval: await readLastEval(kv),
      },
      { headers: NO_STORE }
    );
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/vault/semantic" });
  }
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await ctx.request.json()) as Record<string, unknown>;
  } catch {
    return bad("invalid_json", "Expected a JSON body.");
  }
  const kv = getContextKVStore();
  try {
    const settings = await readSemanticSettings(kv);
    switch (body.action) {
      case "enable": {
        const provider: SemanticProvider =
          body.provider === "workers-ai"
            ? "workers-ai"
            : body.provider === "upstash"
              ? "upstash"
              : body.provider === "redis"
                ? "redis"
                : defaultProvider();
        if (body.accept !== true) {
          return bad("notice_not_accepted", "Read and accept the notice first.");
        }
        if (provider === "redis") {
          // Creates the index and checks that this database can search by meaning.
          const probe = await probeBuiltin(kv);
          if (!probe.ok) {
            return Response.json(
              {
                ok: false,
                error: "builtin_unavailable",
                reason: probe.reason,
                message: probe.message ?? "Built-in search by meaning is not available.",
              },
              { status: 400, headers: NO_STORE }
            );
          }
        }
        let index;
        try {
          index = buildVectorIndex(provider);
        } catch (err) {
          if (err instanceof SemanticConfigError) return bad("not_configured", err.message);
          throw err;
        }
        const check = await checkVectorIndex(provider, index);
        if (!check.ok) return bad("index_unsuitable", check.problem ?? "Unsuitable index.");
        const changed = settings.provider !== provider;
        await writeSemanticSettings(kv, {
          enabled: true,
          provider,
          acceptedAt: new Date().toISOString(),
          // A threshold measured for another provider does not apply.
          minSimilarity: changed ? null : (settings.minSimilarity ?? null),
        });
        return Response.json({ ok: true, enabled: true, provider }, { headers: NO_STORE });
      }
      case "probe": {
        const probe = await probeBuiltin(kv);
        return Response.json({ ok: true, probe }, { headers: NO_STORE });
      }
      case "disable": {
        // Off first: whatever happens next, nothing more is sent to the provider.
        await writeSemanticSettings(kv, { ...settings, enabled: false });
        let forgotten = false;
        let message: string | null = null;
        if (body.forget === true) {
          try {
            await buildVectorIndex(settings.provider).deleteNamespace(vectorNamespace());
            forgotten = true;
            const keys = await kv.list("vsearch:vec:");
            await Promise.all(keys.map((k) => kv.delete(k)));
          } catch (err) {
            message =
              settings.provider === "redis"
                ? "Upstash Redis could not be reached: the stored data was not deleted. Try again later."
                : err instanceof SemanticConfigError
                  ? "The vector database is not configured any more: delete its data from the Upstash console."
                  : "The vector database could not be reached: its data was not deleted. Try again later, or delete it from the Upstash console.";
          }
        }
        return Response.json(
          { ok: true, enabled: false, forgotten, ...(message ? { message } : {}) },
          { headers: NO_STORE }
        );
      }
      case "credentials": {
        const vars = (body.vars ?? {}) as Record<string, unknown>;
        const allowed = new Set<string>(Object.values(VECTOR_ENV));
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(vars)) {
          if (!allowed.has(k)) return bad("invalid_key", `Unknown setting: ${k.slice(0, 60)}`);
          if (typeof v !== "string" || v.length > 2000) return bad("invalid_value", `Invalid ${k}`);
          if (v.trim()) clean[k] = v.trim();
        }
        if (clean[VECTOR_ENV.url] && !/^https:\/\/[^\s/]+/i.test(clean[VECTOR_ENV.url]!)) {
          return bad("invalid_url", "The Upstash Vector URL must start with https://");
        }
        if (Object.keys(clean).length === 0) return bad("empty", "Nothing to save.");
        const saved = await saveDashboardCredentials(clean);
        if (!saved.ok) return bad(saved.error, saved.message, saved.status);
        return Response.json(
          { ok: true, saved: Object.keys(clean), storage: saved.storage },
          { headers: NO_STORE }
        );
      }
      case "threshold": {
        const v = body.minSimilarity;
        if (v !== null && (typeof v !== "number" || !(v > 0 && v < 1))) {
          return bad("invalid_threshold", "The threshold is a number between 0 and 1.");
        }
        await writeSemanticSettings(kv, { ...settings, minSimilarity: v });
        return Response.json({ ok: true, minSimilarity: v }, { headers: NO_STORE });
      }
      default:
        return bad(
          "invalid_action",
          'Expected action "enable", "probe", "disable", "credentials" or "threshold".'
        );
    }
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/vault/semantic" });
  }
}

export const GET = composeRequestPipeline(
  [rehydrateStep, authStep("admin"), hydrateCredentialsStep],
  getHandler
);
export const POST = composeRequestPipeline(
  [rehydrateStep, browserSessionStep, authStep("admin"), hydrateCredentialsStep],
  postHandler
);
