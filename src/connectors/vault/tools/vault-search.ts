import { z } from "zod";
import type { SearchResult, VaultBackend } from "../lib/backend";
import {
  getCallerVaultBackend,
  vaultReadFilter,
  vaultScopeOf,
  VaultZoneError,
} from "../lib/scoped";
import { getVaultSearchEngine, getVaultSemantic } from "../lib/select";
import { SearchIndexNotReadyError } from "../lib/search/lexical";
import {
  answerMode,
  hybridSearch,
  LOW_CONFIDENCE_NOTE,
  type HybridHit,
} from "../lib/search/hybrid";
import { minSimilarityFor } from "../lib/search/semantic";
import { noteProvenance, type Provenance } from "../lib/provenance";
import { bestSnippet, queryTerms } from "../lib/search-rank";
import { validateVaultPath } from "../lib/paths";
import { getCallerMeta } from "@/core/token-scope";
import { toMsg } from "@/core/error-utils";
import { VaultZonePathError } from "@/core/vault-zones";

export const vaultSearchSchema = {
  query: z.string().describe("Search terms"),
  folder: z.string().optional().describe("Filter by folder, e.g. Veille/"),
  limit: z.number().int().min(1).max(100).optional().describe("Max results per page (default: 10)"),
  page: z.number().int().min(1).optional().describe("Page number for pagination (default: 1)"),
};

/**
 * TRU-03: at most this many extra note reads per search to resolve the
 * provenance of results whose content the search did not already fetch
 * (GitHub code search and filename matches return no content). Results
 * beyond the cap report `provenance: "unknown"`; vault_read gives the
 * frontmatter.
 */
const PROVENANCE_LOOKUP_CAP = 20;

async function resolveProvenance(
  vault: VaultBackend,
  results: SearchResult[]
): Promise<Array<Provenance | "unknown">> {
  let budget = PROVENANCE_LOOKUP_CAP;
  return Promise.all(
    results.map(async (r): Promise<Provenance | "unknown"> => {
      if (r.provenance) return r.provenance;
      if (budget <= 0) return "unknown";
      budget--;
      try {
        const file = await vault.read(r.path);
        return noteProvenance(file.content);
      } catch {
        return "unknown";
      }
    })
  );
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

function textResult(body: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] };
}

interface SearchParams {
  query: string;
  folder?: string | undefined;
  limit?: number | undefined;
  page?: number | undefined;
}

/** Why the index did not answer (the legacy search does). */
type Fallback = { fallback: "building" | "unavailable" | "query" };

/** What vault_search says about each note it returns (MSR-05, MSR-06 framing). */
function resultOf(h: HybridHit, terms: ReturnType<typeof queryTerms>, weak = false) {
  return {
    name: h.path.split("/").pop() || h.path,
    path: h.path,
    provenance: h.provenance,
    // AGT-08: a note written by an unattended agent is framed as untrusted.
    ...(h.agent ? { agent: true } : {}),
    ...(weak ? { weak: true } : {}),
    matches: [h.passage ? bestSnippet(h.passage.text, terms) : `Title match: ${h.title}`],
    // MSR-05 (additive): the best passage of the note and its section.
    heading: h.passage?.heading ?? null,
    passage: h.passage?.text ?? null,
    // MSR-04 (additive): which engine found the note.
    foundBy: h.foundBy,
  };
}

/**
 * MSR-01 / MSR-03 / MSR-04 / MSR-05 / MSR-06: the search index — keywords,
 * plus meaning when it is on — and the relevance gate: below it,
 * "Nothing relevant found." with ≤ 3 weak leads when meaning decides, or
 * the results flagged `confidence: "low"` with keywords only. Every index
 * answer carries `signals: { coverage, similarity, threshold }` (numbers;
 * similarity and threshold null when meaning does not decide).
 * Returns a `Fallback` when the index cannot answer (not built yet,
 * unavailable, or a query of stopwords only) — the caller then uses the
 * legacy search.
 */
async function searchIndex(params: SearchParams, limit: number, page: number) {
  const engine = getVaultSearchEngine();
  // Keep the index fresh: a background sync (or the first build) when due.
  try {
    await engine.refreshIfDue();
  } catch (err) {
    console.warn(`[Doggybrain] search index refresh skipped: ${toMsg(err)}`);
  }
  if (queryTerms(params.query).length === 0) return { fallback: "query" } satisfies Fallback;
  if (params.folder) validateVaultPath(params.folder);
  const filter = vaultReadFilter(vaultScopeOf(getCallerMeta()));
  let folder: { arg: string | undefined; ok: boolean };
  try {
    folder = filter.folder(params.folder);
  } catch (err) {
    if (err instanceof VaultZonePathError) throw new VaultZoneError(err.message);
    throw err;
  }
  if (!folder.ok) {
    return { totalCount: 0, page, count: 0, method: "index" as const, results: [] };
  }
  const semantic = await getVaultSemantic();
  const vector = semantic.state === "on" ? semantic.engine : null;
  if (vector) {
    try {
      await vector.refreshIfDue();
    } catch (err) {
      console.warn(`[Doggybrain] vector index refresh skipped: ${toMsg(err)}`);
    }
  }
  let found;
  try {
    found = await hybridSearch(
      {
        lexical: engine,
        vector,
        minSimilarity: minSimilarityFor(semantic.settings),
      },
      params.query,
      {
        k: limit,
        offset: (page - 1) * limit,
        folder: folder.arg,
        readZones: filter.visible,
        readPrefixes: filter.readPrefixes,
      }
    );
  } catch (err) {
    if (err instanceof SearchIndexNotReadyError) return { fallback: "building" } satisfies Fallback;
    console.warn(`[Doggybrain] search index unavailable, legacy search used: ${toMsg(err)}`);
    return { fallback: "unavailable" } satisfies Fallback;
  }
  if (found.vectorError) {
    console.warn(`[Doggybrain] search by meaning failed, keywords only: ${found.vectorError}`);
  }
  const terms = queryTerms(params.query);
  const engineLabel = found.vector === "on" ? "keywords+meaning" : "keywords";
  const note =
    found.vector === "failed"
      ? "Search by meaning is unavailable right now: these results come from keywords only."
      : semantic.state === "not-configured"
        ? "Search by meaning is on but not set up: these results come from keywords only."
        : null;
  const mode = answerMode(found);
  // v0.1.34 (additive): the numbers behind the relevance decision, to calibrate from a client.
  const signals = {
    coverage: round3(found.signals.coverage),
    similarity: found.signals.similarity === null ? null : round3(found.signals.similarity),
    threshold: found.signals.threshold,
  };
  if (mode === "low" && found.hits.length > 0) {
    // Keywords only, below the threshold: the results anyway (never an empty
    // answer when notes match), flagged low confidence.
    return {
      totalCount: found.total,
      page,
      count: found.hits.length,
      method: "index" as const,
      engine: engineLabel,
      confidence: "low" as const,
      note: note ? `${LOW_CONFIDENCE_NOTE} ${note}` : LOW_CONFIDENCE_NOTE,
      signals,
      results: found.hits.map((h) => resultOf(h, terms, true)),
    };
  }
  if (mode === "nothing") {
    return {
      totalCount: 0,
      page,
      count: 0,
      method: "index" as const,
      engine: engineLabel,
      ...(note ? { note } : {}),
      relevant: false,
      message: "Nothing relevant found.",
      signals,
      results: [],
      // Owner decision 4: at most 3 weak leads, labelled as such.
      ...(page === 1 && found.weakLeads.length
        ? {
            weakLeads: found.weakLeads.map((h) => resultOf(h, terms, true)),
            weakLeadsNote:
              "Weak leads: these notes share a few words or ideas with the question but probably do not answer it.",
          }
        : {}),
    };
  }
  return {
    totalCount: found.total,
    page,
    count: found.hits.length,
    method: "index" as const,
    engine: engineLabel,
    ...(note ? { note } : {}),
    signals,
    results: found.hits.map((h) => resultOf(h, terms)),
  };
}

export async function handleVaultSearch(params: SearchParams) {
  const limit = params.limit || 10;
  const page = params.page || 1;
  const indexed = await searchIndex(params, limit, page);
  if (!("fallback" in indexed)) return textResult(indexed);

  const vault = getCallerVaultBackend();
  const { results, totalCount, method, truncated } = await vault.search(params.query, {
    folder: params.folder,
    limit,
    page,
  });
  const provenance = await resolveProvenance(vault, results);

  return textResult({
    totalCount,
    page,
    count: results.length,
    method,
    // KV backend only: the content scan hit its cap.
    ...(truncated ? { truncated } : {}),
    // MSR-01: the index could not answer; this answer comes from the slower search.
    ...(indexed.fallback === "query"
      ? {}
      : {
          index: indexed.fallback,
          note:
            indexed.fallback === "building"
              ? "The search index is being built: these results come from the slower search, which may miss notes. Search again in a minute."
              : "The search index is unavailable: these results come from the slower search, which may miss notes.",
        }),
    results: results.map((r, i) => ({
      name: r.name,
      path: r.path,
      provenance: provenance[i],
      matches: r.textMatches,
    })),
  });
}
