/**
 * MSR-03 tests: a deterministic embedder with no network — each text is a
 * bag of its index terms (the lexical analyzer's stems), hashed into
 * `dims` buckets, square-root weighted. It has no notion of meaning or
 * language: it only lets CI exercise the vector plumbing (indexing,
 * fusion, threshold, read zones, failures) with stable numbers.
 */
import { analyze } from "@/connectors/vault/lib/search/analyze";
import type { Embedder } from "@/connectors/vault/lib/search/embedders";

function bucket(term: string, dims: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < term.length; i++) {
    h ^= term.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % dims;
}

export function fakeEmbed(text: string, dims = 256): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const t of analyze(text)) v[bucket(t, dims)]! += 1;
  for (let i = 0; i < dims; i++) v[i] = Math.sqrt(v[i]!);
  return v;
}

export interface FakeEmbedder extends Embedder {
  calls: number;
  texts: number;
  /** Make the next `n` calls throw. */
  failNext(n: number): void;
}

export function fakeEmbedder(dims = 256): FakeEmbedder {
  let failing = 0;
  const e: FakeEmbedder = {
    id: `fake:${dims}`,
    dims,
    batchSize: 32,
    calls: 0,
    texts: 0,
    failNext(n) {
      failing = n;
    },
    async embed(texts) {
      e.calls++;
      if (failing > 0) {
        failing--;
        throw new Error("fake embedder failure");
      }
      e.texts += texts.length;
      return texts.map((t) => fakeEmbed(t, dims));
    },
  };
  return e;
}
