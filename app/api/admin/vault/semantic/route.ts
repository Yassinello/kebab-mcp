/**
 * /api/admin/vault/semantic — Memory spec v2 (MSR-03, MSR-07): search by
 * meaning, the state the Memory → Search screen shows and the decisions it
 * sends.
 *
 * GET  → whether search by meaning is on, its provider, which credentials
 *        are set (yes / no only — never a value), whether the vector index
 *        fits the provider (hosted embedding model, dimension), the
 *        keywords index and vector index status (notes, passages, last
 *        sync, progress with ETA, today's updates), and the last evaluation.
 * POST → one of:
 *   { action: "enable", provider: "upstash" | "workers-ai", accept: true }
 *        turns it on after the notice (accept must be true); refused when
 *        the credentials are missing or the index does not fit.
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
  buildVectorIndex,
  checkVectorIndex,
  minSimilarityFor,
  readSemanticSettings,
  semanticCredentials,
  SemanticConfigError,
  VECTOR_ENV,
  vectorNamespace,
  writeSemanticSettings,
  type SemanticProvider,
} from "@/connectors/vault/lib/search/semantic";
import { LEXICAL_MIN_COVERAGE } from "@/connectors/vault/lib/search/hybrid";
import { readLastEval } from "@/connectors/vault/lib/search/eval-store";
import { saveDashboardCredentials } from "@/connectors/vault/lib/search/credentials";

export const maxDuration = 30;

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
    const usable =
      settings.provider === "upstash"
        ? credentials.upstash
        : credentials.upstash && credentials.workersAi;
    if (credentials.upstash) {
      try {
        check = await checkVectorIndex(settings.provider, buildVectorIndex(settings.provider));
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
        index: check
          ? {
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
          body.provider === "workers-ai" ? "workers-ai" : "upstash";
        if (body.accept !== true) {
          return bad("notice_not_accepted", "Read and accept the notice first.");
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
              err instanceof SemanticConfigError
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
          'Expected action "enable", "disable", "credentials" or "threshold".'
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
