/**
 * MEM-05 — the recall evaluation, shared by `npm run eval:recall`
 * (tests/evals/recall/run.ts) and the CI test (recall.test.ts).
 *
 * recall@5: for each question, is the expected note among the notes of the
 * first 5 facts returned? Two ways to answer a question:
 *   - `localRecaller`: the sample vault on disk, ranked by the same
 *     function as the `memory_recall` tool (src/connectors/memory/lib/recall.ts);
 *   - `instanceRecaller`: a real instance, through its MCP endpoint
 *     (`memory_recall`, as any client would call it).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { recallFacts, type MemorySource } from "@/connectors/memory/lib/recall";
import { sameSubject } from "@/connectors/memory/lib/format";

export interface RecallQuestion {
  question: string;
  /** The note that answers it: a vault path (`Memory/x.md`) or a subject name. */
  expected: string;
}

export interface RecalledRef {
  path: string;
  subject: string;
}

/** The facts returned for a question, best first. */
export type Recaller = (question: string, k: number) => Promise<RecalledRef[]>;

export interface RecallReport {
  k: number;
  hits: number;
  total: number;
  rows: { question: string; expected: string; hit: boolean; rank: number | null; got: string[] }[];
}

export const SAMPLE_DIR = join(__dirname, "vault");
export const SAMPLE_QUESTIONS = join(__dirname, "questions.json");
/** CI threshold on the sample (spec MEM-05: 16 of 20). */
export const SAMPLE_THRESHOLD = 16;

export function loadQuestions(file: string): RecallQuestion[] {
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(raw))
    throw new Error(`${file}: expected a JSON array of {question, expected}`);
  return raw.map((q, i) => {
    const o = q as Record<string, unknown>;
    if (typeof o.question !== "string" || typeof o.expected !== "string") {
      throw new Error(`${file}: entry ${i} needs "question" and "expected" strings`);
    }
    return { question: o.question, expected: o.expected };
  });
}

/** Every Markdown note under a directory, with vault-relative paths. */
export function loadVaultDir(dir: string): MemorySource[] {
  const out: MemorySource[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith(".md")) {
        out.push({
          path: relative(dir, full).split(sep).join("/"),
          content: readFileSync(full, "utf8"),
        });
      }
    }
  };
  walk(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

export function localRecaller(notes: readonly MemorySource[]): Recaller {
  return async (question, k) =>
    recallFacts(notes, { query: question, k }).map((f) => ({ path: f.path, subject: f.subject }));
}

function matches(expected: string, ref: RecalledRef): boolean {
  if (expected.toLowerCase().endsWith(".md")) return ref.path === expected;
  return sameSubject(expected, ref.subject);
}

export async function evaluateRecall(
  questions: readonly RecallQuestion[],
  recall: Recaller,
  k = 5
): Promise<RecallReport> {
  const rows: RecallReport["rows"] = [];
  for (const q of questions) {
    const got = (await recall(q.question, k)).slice(0, k);
    const idx = got.findIndex((r) => matches(q.expected, r));
    rows.push({
      question: q.question,
      expected: q.expected,
      hit: idx !== -1,
      rank: idx === -1 ? null : idx + 1,
      got: got.map((r) => r.path),
    });
  }
  return { k, hits: rows.filter((r) => r.hit).length, total: rows.length, rows };
}

// ── A real instance ─────────────────────────────────────────────────────

interface JsonRpcResponse {
  id?: number;
  result?: { content?: { type: string; text?: string }[]; isError?: boolean };
  error?: { message: string };
}

function parseRpc(body: string, contentType: string | null, id: number): JsonRpcResponse {
  if (contentType?.includes("text/event-stream")) {
    const messages = body
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => JSON.parse(l.slice(5).trim()) as JsonRpcResponse);
    const found = messages.find((m) => m.id === id);
    if (!found) throw new Error("No JSON-RPC response in the event stream");
    return found;
  }
  return JSON.parse(body) as JsonRpcResponse;
}

/** Facts in the text of a memory_recall result, in order (framed blocks included). */
export function refsFromRecallText(texts: readonly string[]): RecalledRef[] {
  const out: RecalledRef[] = [];
  for (const t of texts) {
    const re = /"subject":\s*("(?:[^"\\]|\\.)*")[\s\S]*?"path":\s*("(?:[^"\\]|\\.)*")/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t)) !== null) {
      out.push({ subject: JSON.parse(m[1]!) as string, path: JSON.parse(m[2]!) as string });
    }
  }
  return out;
}

/**
 * `memory_recall` on a real instance. `url` is its MCP endpoint
 * (https://<host>/api/mcp), `token` a device token allowed to read Memory/.
 */
export function instanceRecaller(url: string, token: string): Recaller {
  let id = 0;
  const call = async (method: string, params: unknown): Promise<JsonRpcResponse> => {
    const reqId = ++id;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: reqId, method, params }),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status} ${body.slice(0, 200)}`);
    return parseRpc(body, res.headers.get("content-type"), reqId);
  };
  let ready: Promise<unknown> | null = null;
  return async (question, k) => {
    ready ??= call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "kebab-eval-recall", version: "1" },
    });
    await ready;
    const r = await call("tools/call", {
      name: "memory_recall",
      arguments: { query: question, k },
    });
    if (r.error) throw new Error(`memory_recall: ${r.error.message}`);
    const texts = (r.result?.content ?? []).map((c) => c.text ?? "");
    if (r.result?.isError) throw new Error(`memory_recall: ${texts.join(" ")}`);
    return refsFromRecallText(texts);
  };
}

export function formatReport(report: RecallReport): string {
  const lines = report.rows.map(
    (r) =>
      `${r.hit ? "HIT " : "MISS"} ${r.rank === null ? "-" : `#${r.rank}`}  ${r.question}  → ${r.expected}` +
      (r.hit ? "" : `\n       got: ${r.got.join(", ") || "(nothing)"}`)
  );
  lines.push("", `recall@${report.k}: ${report.hits}/${report.total}`);
  return lines.join("\n");
}
