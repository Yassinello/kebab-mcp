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

- `search/vault/` — 62 fictional notes, French and English: long meeting
  notes (comité produit, board, rétro, customer call, atelier pricing,
  journée stratégie, all-hands…), LinkedIn-style posts, people, projects,
  journal, clippings under `Raw/` (`provenance: external`), an agent's note,
  and distractors that mention every topic in passing (weekly reviews, a
  todo list).
- `search/questions.json` — 103 questions: 64 same-language, 4 paraphrases,
  27 cross-language (FR question → EN note or the reverse) and 8 negatives
  (the answer is not in the vault). `expected` is a path, a list of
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
