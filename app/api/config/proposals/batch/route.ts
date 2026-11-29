/**
 * PRP-04 — POST /api/config/proposals/batch: accept several proposals at
 * once.
 *
 * Body: { items: [{ id, payloadDigest, base }] } (at most 50)
 *
 * Restricted by design: only proposal types that are pure additions
 * without conflict may be batched (facts, lot C). A profile or a skill
 * proposal is never accepted in a batch — today every batch is refused
 * with `batch_not_allowed` before anything is written. Same browser-session
 * rules as the single decision route.
 */
import { NextResponse } from "next/server";
import {
  authStep,
  browserSessionStep,
  composeRequestPipeline,
  rehydrateStep,
  type PipelineContext,
} from "@/core/pipeline";
import { assistSessionRefusal } from "@/core/admin-token-use";
import { acceptBatch, isProposalId } from "@/core/brain-proposals";

const MAX_BATCH = 50;

async function postHandler(ctx: PipelineContext): Promise<Response> {
  const refusal = await assistSessionRefusal(ctx.request);
  if (refusal) return refusal;
  let body: { items?: unknown };
  try {
    body = (await ctx.request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const raw = Array.isArray(body.items) ? body.items : null;
  if (!raw || raw.length === 0 || raw.length > MAX_BATCH) {
    return NextResponse.json({ ok: false, error: "invalid_items" }, { status: 400 });
  }
  const items: { id: string; payloadDigest: string; base: string }[] = [];
  for (const it of raw as Record<string, unknown>[]) {
    if (
      !it ||
      !isProposalId(it.id) ||
      typeof it.payloadDigest !== "string" ||
      typeof it.base !== "string"
    ) {
      return NextResponse.json({ ok: false, error: "invalid_items" }, { status: 400 });
    }
    items.push({ id: it.id, payloadDigest: it.payloadDigest, base: it.base });
  }
  const r = await acceptBatch(items);
  if (!r.ok) {
    return NextResponse.json(
      { ok: false, error: r.error, message: r.message, ...(r.id ? { id: r.id } : {}) },
      { status: r.error === "not_found" ? 404 : 400 }
    );
  }
  return NextResponse.json({
    ok: true,
    results: r.results.map(({ id, result }) =>
      result.ok
        ? { id, ok: true, status: result.status }
        : { id, ok: false, error: result.error, message: result.message }
    ),
  });
}

export const POST = composeRequestPipeline(
  [rehydrateStep, browserSessionStep, authStep("admin")],
  postHandler
);
