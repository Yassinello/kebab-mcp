# Recall evaluation (MEM-05)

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
