# Recall evaluations

Two evaluations live here:

- **`memory_recall`** (MEM-05) — facts from `Memory/` notes, below.
- **`vault_search`** (Memory spec v2, MSR-00) — notes and passages from the
  whole vault, in the next section.

## vault_search — the bilingual sample (MSR-00)

```bash
npm run eval:search             # the table below
npm run eval:search -- --misses # plus the questions each engine misses at 5
```

- `search/vault/` — 71 fictional notes, French and English: long meeting
  notes (comité produit, board, rétro, customer call, atelier pricing,
  journée stratégie, all-hands…), LinkedIn-style posts, people, projects,
  journal, clippings under `Raw/` (`provenance: external`), an agent's note,
  and distractors that mention every topic in passing (weekly reviews, a
  todo list). Since v0.1.34 also a `Wiki/` (a person's page, a project's
  page) and two series of near-identical meetings (four EN customer syncs,
  three FR weekly points) that mention that person and project again and
  again.
- `search/questions.json` — 117 questions: 68 same-language, 4 paraphrases,
  36 cross-language (FR question → EN note or the reverse) and 9 negatives
  (the answer is not in the vault). Two categories target known misses of
  real vaults: `entity hub` (6: "who is <person>", "what is <project>" —
  the person's or project's own page must beat the meeting notes that
  mention it) and `meeting series` (7: one specific meeting among similar
  ones, asked in the other language). `expected` is a path, a list of
  acceptable paths, or `null`.
- `search-eval.test.ts` runs in `npm test`: the index must not regress
  against the legacy engines (by more than two questions on a recall figure;
  the overall MRR must not drop) and must clearly beat the GitHub baseline on
  same-language questions.

Engines compared, each over the whole sample:

- **legacy GitHub** — `vault_search` on a GitHub vault before the index:
  GitHub code search (which does not answer for the owner's repository, as in
  the fake used here), then the tree grep that reads the content of the first
  20 files only and ranks the rest by file name;
- **legacy KV** — `vault_search` on a KV vault before the index: every note
  scanned (up to 2 000), distinct terms counted, title counting double;
- **index** — the lexical index (MSR-01): BM25 over passages, FR/EN stems,
  half-weight prefix matches, modest title/path boost.

### Baseline (recorded before the index, 30/11/2026)

| Engine        | Scope          | n   | R@1   | R@5   | R@10  | MRR  |
| ------------- | -------------- | --- | ----- | ----- | ----- | ---- |
| legacy GitHub | all positives  | 95  | 47 %  | 71 %  | 73 %  | 0.58 |
| legacy GitHub | same language  | 64  | 53 %  | 72 %  | 73 %  | 0.62 |
| legacy GitHub | paraphrase     | 4   | 0 %   | 0 %   | 25 %  | 0.03 |
| legacy GitHub | cross-language | 27  | 41 %  | 78 %  | 78 %  | 0.56 |
| legacy KV     | all positives  | 95  | 83 %  | 93 %  | 96 %  | 0.88 |
| legacy KV     | same language  | 64  | 95 %  | 100 % | 100 % | 0.98 |
| legacy KV     | paraphrase     | 4   | 100 % | 100 % | 100 % | 1.00 |
| legacy KV     | cross-language | 27  | 52 %  | 74 %  | 85 %  | 0.63 |

Negatives answered anyway: GitHub 6/8, KV 7/8 (no threshold yet).

### With the index (MSR-01)

| Engine | Scope          | n   | R@1   | R@5   | R@10  | MRR  |
| ------ | -------------- | --- | ----- | ----- | ----- | ---- |
| index  | all positives  | 95  | 88 %  | 94 %  | 96 %  | 0.91 |
| index  | same language  | 64  | 97 %  | 100 % | 100 % | 0.98 |
| index  | paraphrase     | 4   | 100 % | 100 % | 100 % | 1.00 |
| index  | cross-language | 27  | 67 %  | 78 %  | 85 %  | 0.72 |

Negatives answered anyway: 7/8 (the "nothing relevant" threshold is MSR-04).

Reading: against the owner's setup (GitHub), same-language R@5 goes from
72 % to 100 % and MRR from 0.62 to 0.98; every note is now read. The legacy
KV scan was already good on a vault this small — the index matches it on
same-language questions, ranks better (R@1 88 % vs 83 %) and keeps working
past 2 000 notes. Cross-language stays weak with words alone (78 % at 5,
helped only by shared names and cognates): that is what the multilingual
vectors of MSR-03 are for.

### The relevance threshold (MSR-04)

A question is answered with confidence when the best keywords match covers
at least 0.35 of its words (weighted by rarity) or, with search by meaning
on, a passage is close enough in meaning. Below that:

- **keywords + meaning**: `"Nothing relevant found."` plus at most 3 weak
  leads;
- **keywords only** (search by meaning off — the default —, not set up or
  failing): the results anyway, flagged `confidence: "low"` with a note
  suggesting to rephrase in the notes' language — never an empty answer
  when notes match.

On this sample, keywords only (low-confidence results count in the recall
figures, since the client sees them):

| Engine               | R@1  | R@5  | R@10 | MRR  | Negatives: confident / low / none |
| -------------------- | ---- | ---- | ---- | ---- | --------------------------------- |
| index (no threshold) | 88 % | 94 % | 96 % | 0.91 | 7 / – / 1                         |
| keywords + threshold | 88 % | 94 % | 96 % | 0.91 | 0 / 7 / 1                         |

Best-note coverage: 0.00–0.32 on the negatives, 0.13–1.00 on the positives;
14 positives (mostly cross-language) fall under the threshold and come back
flagged low confidence, the right note at ranks 1–3. With the fake vector
engine (meaning "on"), the 8 negatives answer "Nothing relevant found.".

CI also fuses the index with a vector engine fed by a deterministic fake
embedder (bag of stems, no meaning: plumbing only) and checks that recall
and the threshold hold.

### v0.1.34: meaning decides, score fusion, entity boost

Three changes (`hybrid.ts`, `fusion.ts`):

- **Relevance gate**: with search by meaning on and answering, the best
  similarity decides; keywords coverage only rescues a near-quote
  (≥ 0.8). Keywords only: unchanged (coverage ≥ 0.35, else low confidence).
- **Fusion**: a 50/50 combination of the two engines' scores normalised
  within the query (keywords: BM25 / best; meaning: min–max of the
  similarities), at note level, instead of RRF k = 60 (ranks only).
- **Entity boost**: +0.15 (on a 0–1 scale) for a note whose file name or
  title the question names in full (half for a capitalised partial match).

`npm run eval:search` (117 questions) — before (v0.1.33) → after. "toy
bilingual" is the fake embedder plus a small FR/EN lexicon
(`bilingualEmbedder`): a stand-in for a multilingual model, so CI can see
the fusion work on cross-language questions; its numbers say nothing about
a real model. Thresholds: 0.65 before, 0.665 after (recalibrated like
Measure does, just above the best negative, since meaning now decides).

| Engine              | R@1         | R@5         | MRR         | entity hub R@1 | meeting series R@1 | Negatives answered |
| ------------------- | ----------- | ----------- | ----------- | -------------- | ------------------ | ------------------ |
| keywords            | 82 % → 84 % | 93 % → 94 % | 0.87 → 0.88 | 67 % → 100 %   | 29 % → 29 %        | 0 / 9 (low: 8)     |
| keywords + fake     | 75 % → 81 % | 91 % → 89 % | 0.81 → 0.85 | 50 % → 100 %   | 29 % → 29 %        | 1 → 0 / 9          |
| keywords + toy bil. | 80 % → 86 % | 94 % → 94 % | 0.86 → 0.90 | 50 % → 100 %   | 71 % → 86 %        | 1 → 0 / 9          |

Reading: RRF made the hybrid *worse* than keywords alone at rank 1 (75 %
and 80 % vs 82 %); the score fusion makes meaning count (toy: 86 % at
rank 1). With meaning deciding, positives whose similarity is under the
threshold come back as "Nothing relevant found." with three weak leads
(57 of 117 with the toy embedder, whose similarities barely separate
answers from non-answers; the fake loses 4 points of R@5 that way) — a
real model separates far better, but the threshold must be checked on
real questions: Measure now shows each question's similarity and
coverage.

### Bake-off of the embedding providers (MSR-08)

```bash
# your own questions and vault (keep the questions file outside the repo)
UPSTASH_VECTOR_REST_URL=… UPSTASH_VECTOR_REST_TOKEN=… \
WORKERS_AI_ACCOUNT_ID=… WORKERS_AI_API_TOKEN=… \
npm run eval:bakeoff -- --questions ~/questions.json --vault ~/my-vault [--qwen]
# a GitHub vault: GITHUB_PAT=… GITHUB_REPO=owner/repo … --vault github
# this sample, without keys: npm run eval:bakeoff -- --fake
```

Engines: keywords alone; Upstash hosted `text-embedding-3-small` (an index
created with that model; vectors go to namespace `bakeoff`, one update per
passage, so a run costs as many updates as your vault has passages);
Workers AI bge-m3 and, with `--qwen`, Qwen3-Embedding-0.6B (exact search in
memory: no Upstash index needed). Each is fused with the keywords by RRF and
judged with the threshold. The script prints R@1/5/10 and MRR overall and
per category (`category` field, or `kind` + `lang`), the negatives answered
with confidence (and with low confidence, keywords only), latency p50/p95, the similarity threshold calibrated on the
negatives, and the rank of the expected note per question — never note
content. `--json <file>` saves the figures.

From a deployed instance, without a terminal: Memory → Search → *Measure on
your own questions* (the configured provider only).

`KEBAB_SEMANTIC_EVAL=1` with the keys above also runs
`search-semantic-eval.test.ts` (this sample, each available provider).

## memory_recall (MEM-05)

Does `memory_recall` find the right note? For each question, the evaluation
asks for 5 facts and checks that the expected note is among the notes they
come from (recall@5).

## The sample (CI)

```bash
npm run eval:recall
```

- `vault/Memory/` — 22 fictional notes in the memory format (people,
  projects, home, health, money), the format of `src/connectors/memory/lib/format.ts`.
- `questions.json` — 20 questions, each with the note that answers it.
- The run fails under 16/20. `recall.test.ts` asserts the same threshold in
  `npm test`.

The sample is ranked by the same function as the `memory_recall` tool
(`src/connectors/memory/lib/recall.ts`), with no server and no KV.

## Against your own instance

The same script runs against a real instance, through its MCP endpoint, with
your own questions:

1. Write a questions file **outside this repository** (it describes your
   memory), for example `~/kebab-recall.json`:

   ```json
   [
     { "question": "When does Maria prefer meetings?", "expected": "Memory/maria-dupont.md" },
     { "question": "Is Tom vegetarian?", "expected": "Tom Becker" }
   ]
   ```

   `expected` is a vault path, or a subject name (compared ignoring case and
   accents).

2. Create a device token in the dashboard (Devices) that can read `Memory/`
   (`read` level is enough), and run:

   ```bash
   KEBAB_EVAL_TOKEN=<the device token> npm run eval:recall -- \
     --url https://<your-instance>/api/mcp --questions ~/kebab-recall.json --min 16
   ```

The token is read from the environment only (never from the command line or
from a file of the repository). `--min` is the number of hits required for a
zero exit code (default 16, capped at the number of questions). Revoke the
token afterwards if you created it only for this.

If recall stays low on your real questions, the spec (lot C) says when to
reopen what was left out on purpose: embeddings, a KV write cache, grouped
Git commits.
