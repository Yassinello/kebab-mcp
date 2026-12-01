/**
 * /api/admin/vault/search-test — Memory spec v2 (MSR-07): the "Test a
 * search" box of Memory → Search.
 *
 * GET ?q=<query> → the first 10 notes as vault_search ranks them for the
 * owner (every note: no read zone), each with the engine(s) that found it,
 * its section and a short passage; below the threshold, "nothing
 * relevant" with the weak leads (keywords + meaning) or the results flagged
 * low confidence (keywords only); and the two relevance signals (keywords coverage, meaning
 * similarity) against their thresholds — with meaning on, meaning decides
 * and coverage only rescues a near-quote (`COVERAGE_RESCUE`).
 *
 * Admin only (a read: no browser-session requirement, like the other GETs).
 * When search by meaning is on, the query is sent to its provider.
 */
import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { errorResponse } from "@/core/error-response";
import { getVaultSearchEngine, getVaultSemantic } from "@/connectors/vault/lib/select";
import {
  answerMode,
  hybridSearch,
  COVERAGE_RESCUE,
  LEXICAL_MIN_COVERAGE,
  type HybridHit,
} from "@/connectors/vault/lib/search/hybrid";
import { SearchIndexNotReadyError } from "@/connectors/vault/lib/search/lexical";
import { minSimilarityFor } from "@/connectors/vault/lib/search/semantic";

export const maxDuration = 30;

const NO_STORE = { "Cache-Control": "no-store" };

function row(h: HybridHit) {
  return {
    path: h.path,
    title: h.title,
    heading: h.passage?.heading ?? null,
    passage: h.passage ? h.passage.text.slice(0, 280) : null,
    foundBy: h.foundBy,
    provenance: h.provenance,
    agent: h.agent,
  };
}

async function getHandler(ctx: PipelineContext): Promise<Response> {
  const q = (new URL(ctx.request.url).searchParams.get("q") ?? "").trim().slice(0, 300);
  if (!q) {
    return Response.json(
      { ok: false, error: "empty_query", message: "Type a question." },
      { status: 400, headers: NO_STORE }
    );
  }
  try {
    const semantic = await getVaultSemantic();
    const minSimilarity = minSimilarityFor(semantic.settings);
    const t0 = Date.now();
    const r = await hybridSearch(
      {
        lexical: getVaultSearchEngine(),
        vector: semantic.state === "on" ? semantic.engine : null,
        minSimilarity,
      },
      q,
      { k: 10 }
    );
    return Response.json(
      {
        ok: true,
        relevant: r.relevant,
        // "relevant", "nothing" (keywords + meaning: weak leads only) or
        // "low" (keywords only: the results, flagged low confidence).
        mode: answerMode(r),
        engine: r.vector === "on" ? "keywords+meaning" : "keywords",
        vector: r.vector,
        vectorError: r.vectorError ?? null,
        ms: Date.now() - t0,
        results: r.hits.map(row),
        weakLeads: r.weakLeads.map(row),
        // v0.1.34: which signal decided ("meaning" when it is on and answering).
        gate: r.gate,
        signals: {
          coverage: r.signals.coverage,
          minCoverage: r.gate === "meaning" ? COVERAGE_RESCUE : LEXICAL_MIN_COVERAGE,
          similarity: r.signals.similarity,
          minSimilarity,
          threshold: r.signals.threshold,
        },
      },
      { headers: NO_STORE }
    );
  } catch (err) {
    if (err instanceof SearchIndexNotReadyError) {
      return Response.json(
        {
          ok: false,
          error: "index_not_ready",
          message: "The keywords index is not built yet. Press Reindex, then try again.",
        },
        { status: 409, headers: NO_STORE }
      );
    }
    return errorResponse(err, { status: 500, route: "admin/vault/search-test" });
  }
}

export const GET = composeRequestPipeline(
  [rehydrateStep, authStep("admin"), hydrateCredentialsStep],
  getHandler
);
