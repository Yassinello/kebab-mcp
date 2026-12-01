/**
 * MSR-04 (v0.1.34): score fusion, the entity boost and the relevance gate,
 * on hand-made rankings (no index).
 */
import { describe, it, expect } from "vitest";
import { fuseScores, MEANING_WEIGHT } from "../fusion";
import {
  answerMode,
  COVERAGE_RESCUE,
  entityMatch,
  ENTITY_BOOST,
  hybridSearch,
  LEXICAL_MIN_COVERAGE,
} from "../hybrid";
import type { EngineHit, EngineSearchResult } from "../types";

function hit(path: string, score: number, extra: Partial<EngineHit> = {}): EngineHit {
  return {
    path,
    title: path.split("/").pop()!.replace(/\.md$/, ""),
    score,
    passage: { path, heading: null, text: `passage of ${path}`, start: 0 },
    provenance: "user",
    agent: false,
    ...extra,
  };
}

const engine = (hits: EngineHit[]) => ({
  search: async (): Promise<EngineSearchResult> => ({ hits, total: hits.length }),
});

describe("fuseScores", () => {
  it("keywords only: the keywords order, scores normalised to the best note", () => {
    const f = fuseScores([hit("a", 10), hit("b", 5)], null);
    expect(f.map((h) => h.path)).toEqual(["a", "b"]);
    expect(f[1]!.parts).toEqual({ keywords: 0.5, meaning: null, boost: 0 });
  });

  it("the gaps count: far ahead in meaning beats a small keywords lead (RRF would not)", () => {
    // Twenty meeting notes tie on keywords; the hub page is fourth in keywords but first in meaning.
    const lex = [hit("m1", 10), hit("m2", 9.9), hit("m3", 9.8), hit("hub", 9.5)];
    const vec = [
      hit("hub", 0.82, { similarity: 0.82 }),
      hit("m1", 0.7, { similarity: 0.7 }),
      hit("m2", 0.69, { similarity: 0.69 }),
      hit("m3", 0.68, { similarity: 0.68 }),
    ];
    const f = fuseScores(lex, vec);
    expect(f[0]!.path).toBe("hub");
    expect(f[0]!.ranks).toEqual([4, 1]);
    expect(f[0]!.similarity).toBe(0.82);
    expect(f[0]!.parts.meaning).toBe(1);
  });

  it("a note in one list only gets 0 from the other, and keeps that engine's passage", () => {
    const f = fuseScores(
      [hit("a", 4)],
      [hit("b", 0.8, { similarity: 0.8 }), hit("a", 0.6, { similarity: 0.6 })]
    );
    const b = f.find((h) => h.path === "b")!;
    expect(b.parts.keywords).toBeNull();
    expect(b.fused).toBeCloseTo(MEANING_WEIGHT, 6);
    expect(b.passage?.text).toBe("passage of b");
  });

  it("one entry per note even when an engine lists a note twice", () => {
    const f = fuseScores([hit("a", 4), hit("a", 3)], [hit("a", 0.8, { similarity: 0.8 })]);
    expect(f).toHaveLength(1);
  });

  it("the boost is added to the fused score", () => {
    const f = fuseScores([hit("a", 10), hit("b", 9)], null, {
      boost: (h) => (h.path === "b" ? 0.2 : 0),
    });
    expect(f[0]!.path).toBe("b");
  });
});

describe("entityMatch", () => {
  it("the file name or title in full → 1, a capitalised first name → 0.5, else 0", () => {
    const person = { path: "Wiki/people/margaux-lefevre.md", title: "Margaux Lefèvre" };
    expect(entityMatch("Who is Margaux Lefèvre?", person)).toBe(1);
    expect(entityMatch("Qui est Margaux Lefevre ?", person)).toBe(1);
    expect(entityMatch("What does Margaux think of the renewal?", person)).toBe(0.5);
    // Not capitalised: a common word, not a name.
    expect(entityMatch("margaux renewal", person)).toBe(0);
    expect(entityMatch("Who is Victor Hamel?", person)).toBe(0);
    // Dates do not count in a meeting's file name.
    expect(
      entityMatch("Quartzline sync", { path: "Meetings/2026-10-08-quartzline-sync.md", title: "x" })
    ).toBe(1);
    // A sentence used as a title never matches.
    expect(
      entityMatch("we decided to move the billing to annual for the renewal in June", {
        path: "n.md",
        title: "We decided to move the billing to annual for the renewal in June",
      })
    ).toBe(0);
  });
});

describe("the relevance gate (meaning decides)", () => {
  const lexHits = (coverage: number) => [hit("a", 10, { coverage }), hit("b", 5, { coverage })];

  it("meaning on: relevant iff the best similarity reaches the threshold", async () => {
    for (const [sim, expected] of [
      [0.72, "relevant"],
      [0.68, "nothing"],
    ] as const) {
      const r = await hybridSearch(
        {
          lexical: engine(lexHits(0.6)),
          vector: engine([hit("a", sim, { similarity: sim })]),
          minSimilarity: 0.7,
        },
        "q words",
        { k: 10 }
      );
      expect(r.gate).toBe("meaning");
      expect(answerMode(r)).toBe(expected);
      expect(r.signals).toEqual({ coverage: 0.6, similarity: sim, threshold: 0.7 });
    }
  });

  it("meaning on: coverage rescues only a near-quote (≥ COVERAGE_RESCUE)", async () => {
    const run = (coverage: number) =>
      hybridSearch(
        {
          lexical: engine(lexHits(coverage)),
          vector: engine([hit("a", 0.5, { similarity: 0.5 })]),
          minSimilarity: 0.7,
        },
        "q words",
        { k: 10 }
      );
    expect(answerMode(await run(COVERAGE_RESCUE))).toBe("relevant");
    expect(answerMode(await run(COVERAGE_RESCUE - 0.01))).toBe("nothing");
    // Before v0.1.34 coverage ≥ 0.35 alone was enough.
    expect(answerMode(await run(LEXICAL_MIN_COVERAGE))).toBe("nothing");
  });

  it("keywords only: unchanged (relevant at 0.35 coverage, else low confidence)", async () => {
    const at = async (coverage: number) =>
      answerMode(await hybridSearch({ lexical: engine(lexHits(coverage)) }, "q", { k: 10 }));
    expect(await at(LEXICAL_MIN_COVERAGE)).toBe("relevant");
    expect(await at(LEXICAL_MIN_COVERAGE - 0.01)).toBe("low");
  });

  it("foundBy names meaning only when the note is close enough", async () => {
    const r = await hybridSearch(
      {
        lexical: engine(lexHits(0.9)),
        vector: engine([hit("a", 0.75, { similarity: 0.75 }), hit("b", 0.6, { similarity: 0.6 })]),
        minSimilarity: 0.7,
      },
      "q",
      { k: 10 }
    );
    expect(r.hits.find((h) => h.path === "a")!.foundBy).toEqual(["keywords", "meaning"]);
    expect(r.hits.find((h) => h.path === "b")!.foundBy).toEqual(["keywords"]);
  });

  it("the entity boost lifts the page the question names (lightly)", async () => {
    const lexical = engine([
      hit("Meetings/2026-10-08-sync.md", 10, { coverage: 1, title: "Sync" }),
      hit("Wiki/people/margaux-lefevre.md", 9, { coverage: 1, title: "Margaux Lefèvre" }),
    ]);
    const r = await hybridSearch({ lexical }, "Who is Margaux Lefèvre?", { k: 10 });
    expect(r.hits[0]!.path).toBe("Wiki/people/margaux-lefevre.md");
    expect(r.hits[0]!.parts.boost).toBe(ENTITY_BOOST);
    const off = await hybridSearch({ lexical, entityBoost: 0 }, "Who is Margaux Lefèvre?", {
      k: 10,
    });
    expect(off.hits[0]!.path).toBe("Meetings/2026-10-08-sync.md");
  });
});
