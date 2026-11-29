/**
 * PRP-04 — POST /api/config/proposals/<id>: the owner's decision on one
 * brain proposal.
 *
 * Body: { decision: "accept" | "reject", payloadDigest, base, editedText? }
 *
 * A human decision: only the dashboard cookie session of a same-origin
 * browser request is accepted (browserSessionStep refuses an Authorization
 * header and `?token=`), and a session whose key belongs to an `assist`
 * device cannot decide (AGT-05). Accepting re-checks the digests of what
 * was shown and the target's current state: a conflict writes nothing.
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
import { decideProposal, isProposalId } from "@/core/brain-proposals";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const STATUS_OF_ERROR: Record<string, number> = {
  not_found: 404,
  already_decided: 409,
  digest_mismatch: 409,
  conflict: 409,
  busy: 409,
  invalid_edit: 400,
  apply_failed: 422,
};

async function postHandler(ctx: PipelineContext): Promise<Response> {
  const { id } = await (ctx.routeParams as RouteContext).params;
  if (!isProposalId(id)) {
    return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  }
  const refusal = await assistSessionRefusal(ctx.request);
  if (refusal) return refusal;

  let body: { decision?: unknown; payloadDigest?: unknown; base?: unknown; editedText?: unknown };
  try {
    body = (await ctx.request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const decision = body.decision;
  if (decision !== "accept" && decision !== "reject") {
    return NextResponse.json({ ok: false, error: "invalid_decision" }, { status: 400 });
  }
  if (body.editedText !== undefined && typeof body.editedText !== "string") {
    return NextResponse.json({ ok: false, error: "invalid_edit" }, { status: 400 });
  }
  const r = await decideProposal(id, {
    decision,
    payloadDigest: typeof body.payloadDigest === "string" ? body.payloadDigest : undefined,
    base: typeof body.base === "string" ? body.base : undefined,
    editedText: typeof body.editedText === "string" ? body.editedText : undefined,
  });
  if (r.ok) return NextResponse.json({ ok: true, status: r.status, outcome: r.outcome });
  return NextResponse.json(
    {
      ok: false,
      error: r.error,
      message: r.message,
      ...(r.current ? { current: r.current } : {}),
    },
    { status: STATUS_OF_ERROR[r.error] ?? 409 }
  );
}

export const POST = composeRequestPipeline(
  [rehydrateStep, browserSessionStep, authStep("admin")],
  postHandler
);
