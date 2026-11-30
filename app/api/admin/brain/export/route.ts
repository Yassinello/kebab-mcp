/**
 * /api/admin/brain/export — "Take your brain to go".
 *
 * GET  → what the file would hold, counted per category (shown before the
 *        download), where the notes are, how many secrets "Include
 *        secrets" would add (their names, never their values).
 * POST → `{ notes: "include" | "reference", includeSecrets?, passphrase? }`
 *        streams the `.dbrain` file (src/core/brain-file.ts). With
 *        `includeSecrets` the secrets are encrypted with the passphrase
 *        (scrypt + AES-256-GCM); the passphrase is never stored.
 *
 * Admin only; the download is a browser-session request (no app key in an
 * `Authorization` header can pull the brain out, secrets or not).
 */
import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  browserSessionStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { errorResponse } from "@/core/error-response";
import { brainFileName, exportSummary, streamBrainExport } from "@/core/brain-file";
import { checkPassphrase, SecretsError } from "@/core/brain-crypto";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

async function getHandler(): Promise<Response> {
  try {
    return Response.json({ ok: true, summary: await exportSummary() }, { headers: NO_STORE });
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/brain/export" });
  }
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await ctx.request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { ok: false, error: "invalid_json", message: "Expected a JSON body." },
      { status: 400, headers: NO_STORE }
    );
  }
  const notes = body.notes === "reference" ? "reference" : "include";
  let passphrase: string | null = null;
  if (body.includeSecrets === true) {
    try {
      passphrase = checkPassphrase(body.passphrase);
    } catch (err) {
      const message = err instanceof SecretsError ? err.message : "Invalid passphrase.";
      return Response.json(
        { ok: false, error: "weak_passphrase", message },
        { status: 400, headers: NO_STORE }
      );
    }
  }
  try {
    const stream = streamBrainExport({ notes, passphrase });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${brainFileName()}"`,
        ...NO_STORE,
      },
    });
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/brain/export" });
  }
}

export const GET = composeRequestPipeline(
  [rehydrateStep, authStep("admin"), hydrateCredentialsStep],
  getHandler
);
export const POST = composeRequestPipeline(
  [rehydrateStep, browserSessionStep, authStep("admin"), hydrateCredentialsStep],
  postHandler
);
