/**
 * MSR-01: text analysis (FR/EN normalisation, stemming, stopwords), note
 * chunking, posting encoding and RRF fusion.
 */
import { describe, it, expect } from "vitest";
import { analyze, queryTermsOf, stemTerm } from "../analyze";
import { chunkNote, indexedText, MAX_WORDS } from "../chunk";
import { decodePostings, encodePostings, shardOf } from "../postings";
import { fuseRrf } from "../fusion";
import { passageWindow } from "../lexical";
import type { EngineHit } from "../types";

describe("analyze — FR/EN normalisation", () => {
  it("folds accents and case, drops stopwords", () => {
    expect(analyze("Le Café de l'Équipe")).toEqual(analyze("cafe equipe"));
    expect(analyze("the meeting with the team")).toEqual(["meet", "team"]);
    expect(analyze("Où est la réunion ?")).toEqual(["reunion"]);
  });

  it("stems French inflections to one term", () => {
    const one = (w: string) => analyze(w)[0];
    expect(one("lancement")).toBe(one("lancer"));
    expect(one("lancé")).toBe(one("lancer"));
    expect(one("lancements")).toBe(one("lancer"));
    expect(one("réunions")).toBe(one("réunion"));
    expect(one("bureaux")).toBe(one("bureau"));
    expect(one("employée")).toBe(one("employé"));
    expect(one("paiement")).toBe(one("paie"));
  });

  it("stems English inflections to one term", () => {
    const one = (w: string) => analyze(w)[0];
    expect(one("launched")).toBe(one("launch"));
    expect(one("launching")).toBe(one("launch"));
    expect(one("launches")).toBe(one("launch"));
    expect(one("companies")).toBe(one("company"));
    expect(one("meetings")).toBe(one("meeting"));
    expect(one("pricing")).toBe(one("prices"));
  });

  it("keeps short words, numbers and 'ss' endings intact", () => {
    expect(stemTerm("2027")).toBe("2027");
    expect(stemTerm("api")).toBe("api");
    expect(stemTerm("business")).toBe("business");
    expect(stemTerm("user")).toBe("user");
  });

  it("query terms are distinct", () => {
    expect(queryTermsOf("launch launched LAUNCH")).toEqual(["launch"]);
  });
});

describe("chunkNote — passages", () => {
  it("splits on headings, keeps heading and offset, title from H1", () => {
    const para = (w: string, n: number) => Array.from({ length: n }, () => w).join(" ");
    const content = `# Weekly sync\n\n## Budget\n\n${para("budget", 60)}\n\n## Hiring\n\n${para("hiring", 60)}\n`;
    const c = chunkNote("Meetings/sync.md", content);
    expect(c.title).toBe("Weekly sync");
    expect(c.passages.map((p) => p.heading)).toEqual(["Budget", "Hiring"]);
    for (const p of c.passages)
      expect(content.slice(p.start).startsWith(p.text.slice(0, 20))).toBe(true);
    expect(indexedText(c, 1)).toContain("Weekly sync");
    expect(indexedText(c, 1)).toContain("Hiring");
  });

  it("groups tiny sections with the next ones", () => {
    const content = "## A\nOne line.\n\n## B\nAnother line.\n\n## C\nThird line.";
    const c = chunkNote("x.md", content);
    expect(c.passages).toHaveLength(1);
    expect(c.passages[0]!.heading).toBe("A");
    expect(c.passages[0]!.text).toContain("Third line.");
  });

  it(`cuts long paragraphs into windows of at most ${MAX_WORDS} words`, () => {
    const words = Array.from({ length: 1000 }, (_, i) => `w${i}`).join(" ");
    const c = chunkNote("long.md", words);
    expect(c.passages.length).toBe(3);
    for (const p of c.passages) {
      expect(p.text.split(/\s+/).length).toBeLessThanOrEqual(MAX_WORDS);
    }
    expect(c.passages[1]!.text.startsWith("w400")).toBe(true);
  });

  it("frontmatter: title and tags are indexed, other keys are not body text", () => {
    const content =
      "---\ntitle: Pricing workshop\ntags: [atelier, tarifs]\nprovenance: external\n---\nBody text here.";
    const c = chunkNote("Notes/p.md", content);
    expect(c.title).toBe("Pricing workshop");
    expect(c.meta).toContain("atelier");
    expect(c.passages[0]!.text).toBe("Body text here.");
    expect(indexedText(c, 0)).toContain("tarifs");
  });

  it("a note without body still has one passage (its title)", () => {
    const c = chunkNote("Inbox/idea-zebra.md", "");
    expect(c.title).toBe("idea-zebra");
    expect(c.passages).toHaveLength(1);
  });

  it("headings inside code fences are not headings", () => {
    const c = chunkNote("c.md", "```\n# not a heading\n```\n\ntext");
    expect(c.passages.every((p) => p.heading === null)).toBe(true);
  });
});

describe("postings and shards", () => {
  it("round-trips gaps and term frequencies", () => {
    const pairs = [0, 1, 3, 2, 74, 1, 1000, 7];
    const enc = encodePostings(pairs);
    expect(enc).toBe("0,3:2,1z,pq:7");
    expect(decodePostings(enc)).toEqual(pairs);
    expect(decodePostings("")).toEqual([]);
  });

  it("shards are stable and in range", () => {
    expect(shardOf("budget", 64)).toBe(shardOf("budget", 64));
    for (const t of ["a", "budget", "réunion", "x".repeat(40)]) {
      const s = shardOf(t, 16);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(16);
    }
  });
});

describe("passageWindow (MSR-05)", () => {
  it("returns short passages whole and a ≤600-char window around the terms otherwise", () => {
    expect(passageWindow("short text", ["text"]).text).toBe("short text");
    const filler = "lorem ipsum dolor ".repeat(80);
    const long = `${filler}the zebra budget was approved ${filler}`;
    const w = passageWindow(long, analyze("zebra budget"));
    expect(w.text.length).toBeLessThanOrEqual(600);
    expect(w.text).toContain("zebra budget");
    expect(long.slice(w.offset)).toContain("zebra");
  });
});

describe("fuseRrf (MSR-04)", () => {
  const hit = (path: string, passage = true): EngineHit => ({
    path,
    title: path,
    score: 1,
    passage: passage ? { path, heading: null, text: `p-${path}`, start: 0 } : null,
    provenance: "user",
    agent: false,
  });

  it("sums reciprocal ranks across engines", () => {
    const lexical = [hit("a"), hit("b"), hit("c")];
    const vector = [hit("c"), hit("a"), hit("d")];
    const fused = fuseRrf([lexical, vector]);
    expect(fused.map((h) => h.path)).toEqual(["a", "c", "b", "d"]);
    expect(fused[0]!.rrf).toBeCloseTo(1 / 61 + 1 / 62);
    expect(fused[0]!.ranks).toEqual([1, 2]);
    expect(fused[3]!.ranks).toEqual([null, 3]);
  });

  it("one engine alone keeps its order; weights tilt the fusion", () => {
    expect(fuseRrf([[hit("x"), hit("y")]]).map((h) => h.path)).toEqual(["x", "y"]);
    const fused = fuseRrf(
      [
        [hit("a"), hit("b")],
        [hit("b"), hit("a")],
      ],
      { weights: [1, 2] }
    );
    expect(fused[0]!.path).toBe("b");
  });

  it("keeps a passage when the best-ranking engine had none", () => {
    const fused = fuseRrf([[hit("a", false)], [hit("a")]]);
    expect(fused[0]!.passage?.text).toBe("p-a");
  });
});
