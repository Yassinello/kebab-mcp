<!-- Recherche du 30/11/2026 pour le CDC Mémoire v2. Faits vérifiés sur sources primaires quand indiqué ; "(s)" = extrait de recherche web ; "nv" = non vérifié. -->

# Embedding options for Kebab's FR/EN hybrid search (checked 2026-11-30)

**Method.** Vendor sites, Hugging Face and arXiv were blocked by the session proxy. Primary sources were read via raw.githubusercontent.com: the Upstash docs, the Cloudflare docs, the Qwen3-Embedding README and the BGE-M3 paper PDF. Everything else comes from web-search extracts and is marked **(s)**. **nv** means not verified.

**Assumptions.** Indexing uses 2.5M tokens. Queries: 1,000/day × ~25 tokens ≈ **0.75M tokens/month**.

## 1. Comparison

Two quality columns:

- **MMTEB R / Mean**: the MTEB(Multilingual) Retrieval / Mean(Task) score, from the leaderboard snapshot of **2025-06-05/06** as printed in the Qwen3-Embedding README. Some rows cite a different source, as noted.
- **FR**: French scores from the BGE-M3 paper. MIRACL-fr is nDCG@10. MKQA-fr is Recall@100 for **French queries → English corpus**, so it is a cross-lingual measure.

| Option                                             | MMTEB R / Mean                                     | FR evidence                                | Dims (MRL)                           | Max tokens              | $/1M tok · free tier                                        | Index 2.5M / month of queries             | Privacy                                                                                                            |
| -------------------------------------------------- | -------------------------------------------------- | ------------------------------------------ | ------------------------------------ | ----------------------- | ----------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **bge-m3 @ Cloudflare Workers AI**                 | 54.60 / 59.56                                      | MIRACL-fr **57.8**; MKQA-fr **76.2**       | 1024 (no MRL)                        | 8,192 (model)           | $0.012 · 10k neurons/day ≈ 9M tok/day                       | **$0 / $0** (≈2.7k neurons once, ≈27/day) | **Zero data retention + no training** (CF data-usage doc)                                                          |
| **Qwen3-Embedding-0.6B @ Workers AI**              | **64.64 / 64.33**                                  | nv                                         | 1024 (MRL yes)                       | 8,192 on CF (32K model) | $0.012 · same free tier                                     | **$0 / $0**                               | same as above                                                                                                      |
| Qwen3-Embedding-8B @ DeepInfra (s)                 | **70.88 / 70.58**                                  | nv                                         | 4096 (MRL)                           | 32K                     | ~$0.01 (s)                                                  | $0.03 / $0.01                             | nv                                                                                                                 |
| OpenAI text-embedding-3-small                      | nv; MIRACL avg 44.0 (OpenAI)                       | nv                                         | 1536 (MRL)                           | 8,191                   | $0.02 (s) · none                                            | $0.05 / $0.02                             | No training; 30-day abuse logs; ZDR only on approval (s)                                                           |
| OpenAI text-embedding-3-large                      | 59.27 / 58.93                                      | MKQA-fr 74.1; MIRACL avg 54.9              | 3072 (MRL)                           | 8,191                   | $0.13 (s)                                                   | $0.33 / $0.10                             | same                                                                                                               |
| Upstash-hosted 3-small                             | as 3-small                                         | —                                          | 1536                                 | 8,191                   | **embedding price nv**                                      | nv                                        | Text transits Upstash → OpenAI (nv)                                                                                |
| Voyage voyage-4-lite / voyage-4 (s)                | nv (one secondary source gives voyage-3.5 R 64.01) | nv                                         | 256–2048 (MRL)                       | 32K                     | $0.02 / $0.06 · **200M free tokens** (voyage-3.5 gets none) | $0 / $0 within free tokens                | **Trains on data by default; opt-out** via MongoDB Atlas (s)                                                       |
| Cohere embed-v4.0 (s)                              | nv (multilingual-v3: 59.16 / 61.12)                | nv                                         | 256–1536 (MRL)                       | 128K                    | $0.12 · trial key 1,000 calls/month, not for production     | $0.30 / $0.09                             | Training opt-out in dashboard; retention nv                                                                        |
| Google gemini-embedding-001 (s)                    | 67.71 / 68.37 (exp-03-07)                          | nv                                         | 128–3072 (MRL; 768/1536 recommended) | **2,048**               | $0.15 · free quota ~1k requests/day (forum)                 | $0.38 / $0.11                             | **Free quota = content used to improve products + human review**; paid = not. EEA apps: paid only (archived terms) |
| Mistral mistral-embed (s)                          | nv                                                 | nv                                         | 1024                                 | 8K                      | $0.10 · Experiment plan free                                | $0.25 / $0.08                             | EU vendor. **Experiment plan trains by default**, opt-out available; Scale plan opted out                          |
| Jina v5-text-small (s)                             | MMTEB mean 67.0–67.7 (vendor)                      | nv                                         | 1024 (MRL)                           | 32K                     | ~$0.05 · 10M free tokens, non-commercial                    | ≈$0                                       | Weights CC-BY-NC; v4 under the Qwen research licence; policy nv                                                    |
| multilingual-e5-small in-process (transformers.js) | e5-large-instruct 57.12 / 63.22                    | MIRACL-fr e5-large 54.5; e5-small 47.1 (s) | 384                                  | **512**                 | $0                                                          | $0 (Vercel CPU)                           | Nothing leaves the function                                                                                        |

**Latency:** no credible published p50 for any API (only "~100–400 ms per hosted call" (s)) → measure (§5). Upstash Vector regions: AWS us-east-1, eu-west-1, GCP us-central1 → pin the Vercel function next to the index (e.g. dub1).

**Local model on Vercel:** functions are capped at 250 MB (5 GB "Large Functions" = Fluid compute, public beta) (s). e5-small int8 ONNX ≈118 MB (nv) fits, but cold starts must load it (seconds, nv), the window is 512 tokens and French is weaker → feasible, not recommended.

**Lock-in:** any switch = full re-index, < $0.40 everywhere, so the cost is time. Open weights (bge-m3, Qwen3, e5) are the most portable (Cloudflare, DeepInfra, local give the same vectors). The Upstash-hosted model is the least portable: Upstash already withdrew bge-m3 and the other BGE models for new indexes, now hosts only `openai/text-embedding-3-small` for dense, and its BM25 is English-only.

## 2. Vector stores

- **Upstash Vector free tier:** 10k queries and 10k updates per day; 200M vectors×dims; 1,536 dims max; 10 indexes; ~1 GB of data (s). One vector upserted = one update, so a first index of ~20k chunks takes 2 days (or ~$0.08). Pay-as-you-go: $0.40 per 100k operations + $0.25/GB, 3,072 dims max.
- **Cloudflare Vectorize:** the free tier stores 5M dims, about 4.9k vectors at 1024 → too small.
- **Turso/libSQL, Neon/Supabase + pgvector:** viable, nothing extra at this size (Neon adds cold starts).

## 3. Native hybrid vs Mem0 and similar

The engines add an LLM at write time:

- **Mem0:** fact extraction (add-only since April 2026), entity/temporal boosts, decay; graph is platform-only. Free plan = 30 days, then your own LLM key; only "Custom" is sold besides (s). LLM cost ≈ $3.55–5.34 per 1,000 adds. Data goes to Mem0 + the LLM vendor; BM25 in the TS SDK is English-only.
- **Supermemory:** free tier $5/month in credits, Pro $19 (s).
- **Zep/Graphiti:** bi-temporal graph; Zep free 10k credits/month, Flex ~$125 (s).

Kebab's facts are already atomic and validated, so extraction adds little. Native hybrid search covers retrieval at $0 with a single processor, and Markdown stays the source of truth.

## 4. Shortlist

1. **bge-m3 on Workers AI** (default): the only French evidence found, and it beats 3-large on FR→EN (MKQA-fr 76.2 vs 74.1). $0, zero retention + no training documented, open weights. Catch: a Cloudflare account.
2. **Qwen3-Embedding-0.6B on Workers AI** (challenger): same account, same $0. MMTEB retrieval +10 points (64.6 vs 54.6), MRL, instruction-aware queries; French unverified, so the bake-off decides.
3. **text-embedding-3-small hosted by Upstash** (single-vendor baseline): simplest, but weaker multilingual evidence, embedding price nv, model chosen by Upstash. Optional ceiling: gemini-embedding-001 paid (~$0.50 in total; 2,048-token limit).

Not shortlisted: Voyage and Mistral (train on data by default), Cohere (trial capped, paid in production).

## 5. Bake-off on the 30 questions

1. **Gold set:** 1–3 relevant notes per question, plus a category (FR→FR, EN→EN, FR→EN, EN→FR, paraphrase, negative). Translate each question into the other language → 60 queries.
2. **Identical pipeline:** heading-based chunks of 300–500 tokens with the title prepended; one Upstash index per model; Qwen gets an English instruction prefix; same BM25 + RRF (k=60). Run vector-only and hybrid, plus the current engine as a control.
3. **Metrics:** Recall@5, MRR@10, nDCG@10 per category; false positives on negatives at the threshold; p50/p95 over 100 calls from the deployed Vercel function (warm and cold); re-index time; monthly cost.
4. **Decision:** 1 question ≈ 3.3 points, so judge on paired per-question wins with a bootstrap CI. Keep the single-vendor baseline unless a challenger wins hybrid Recall@5 by **≥2 questions on the FR↔EN subset**, with no more false positives and p95 ≤ 800 ms.

## Sources

- https://raw.githubusercontent.com/upstash/docs/main/vector/features/embeddingmodels.mdx
- https://raw.githubusercontent.com/upstash/docs/main/vector/help/faq.mdx
- https://upstash.com/docs/vector/limits (s)
- https://raw.githubusercontent.com/cloudflare/cloudflare-docs/production/src/content/docs/workers-ai/platform/pricing.mdx
- https://raw.githubusercontent.com/cloudflare/cloudflare-docs/production/src/content/docs/workers-ai/platform/data-usage.mdx
- https://raw.githubusercontent.com/cloudflare/cloudflare-docs/production/src/content/workers-ai-models/ (`bge-m3.json`, `qwen3-embedding-0.6b.json`)
- https://raw.githubusercontent.com/QwenLM/Qwen3-Embedding/main/README.md (MMTEB table, snapshot 2025-06-05/06)
- https://raw.githubusercontent.com/FlagOpen/FlagEmbedding/master/research/BGE_M3/BGE_M3.pdf (Tables 2 and 3)
- https://raw.githubusercontent.com/microsoft/unilm/master/e5/README.md
- (s) https://developers.openai.com/api/docs/guides/your-data
- (s) https://openai.com/index/new-embedding-models-and-api-updates
- (s) https://docs.voyageai.com/docs/pricing
- (s) https://www.mongodb.com/docs/voyageai/management/model-training-data/
- (s) https://www.mongodb.com/docs/voyageai/models/text-embeddings/
- (s) https://docs.cohere.com/docs/rate-limits
- (s) https://docs.cohere.com/changelog/embed-multimodal-v4
- (s) https://cohere.com/data-usage-policy
- (s) https://developers.googleblog.com/en/gemini-embedding-available-gemini-api/
- (s) https://ai.google.dev/gemini-api/terms-archive/terms_09_25_25
- (s) https://help.mistral.ai/en/articles/455207
- (s) https://docs.mistral.ai/models/model-cards/mistral-embed-23-12
- (s) https://jina.ai/models/jina-embeddings-v3/
- (s) https://huggingface.co/jinaai/jina-embeddings-v5-text-small
- (s) https://deepinfra.com/Qwen/Qwen3-Embedding-8B
- (s) https://vercel.com/docs/functions/limitations
- (s) https://vercel.com/changelog/vercel-functions-can-now-be-up-to-5-gb-in-package-size
- (s) https://developers.cloudflare.com/vectorize/platform/pricing/
- (s) https://docs.mem0.ai/platform/pricing
- (s) https://supermemory.ai/pricing
- (s) https://getzep.com/pricing
- (s) https://milvus.io/blog/we-benchmarked-20-embedding-apis-with-milvus-7-insights-that-will-surprise-you.md

**Not verified:**

- Upstash's hosted-embedding price, and whether its free tier now includes a 1 GB data cap and namespaces.
- Any French or cross-lingual score for Qwen3, Voyage, Cohere v4, Mistral, Gemini or Jina.
- Published p50 latencies.
- The data policies of DeepInfra and Jina.
- The size and cold start of e5-small ONNX on Vercel.
- The Workers Paid subscription price.
- Cloudflare's model metadata gives bge-m3 a 60,000-token context, which contradicts the 8,192 in the model's README.
