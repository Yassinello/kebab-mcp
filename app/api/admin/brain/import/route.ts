/**
 * /api/admin/brain/import — "Bring your brain" (src/core/brain-import.ts).
 *
 * GET  → the import in progress (or the last one), the next file it needs,
 *        the storage in use here, and the AI clients waiting to be connected
 *        again.
 * POST → `{ action, … }`, one data file per request (the browser reads the
 *        `.dbrain` file; a large brain never travels in one request):
 *   inspect  { manifest, path?, content?, passphrase? }  checks the manifest,
 *            then one file against its checksum → what it would add, keep
 *            or change here. Writes nothing.
 *   start    { manifest, strategy: "keep" | "replace", confirmRights?, confirmStorage? }
 *            starts (or resumes, same file) the import job. A profile of
 *            the file that gives an existing profile's clients more rights
 *            (the inspect report's `rights`) is written only with
 *            `confirmRights: true` (B-04). A setting that changes where
 *            the notes are stored or sent (the report's `storage`) is
 *            written only with `confirmStorage: true` (2026-12 review).
 *   apply    { path, content, passphrase?, skip? }  applies the next file.
 *   step                                              rebuilds the search index.
 *   cancel                                            forgets the job (what is
 *            imported stays).
 *   reconnect-clear                                   empties the list of AI
 *            clients to reconnect.
 *
 * Admin only; every POST is a browser-session write (no app key).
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
import { getContextKVStore } from "@/core/request-context";
import { RECONNECT_KEY, readReconnectList } from "@/core/brain-file";
import {
  applyImportFile,
  BrainImportError,
  cancelImport,
  inspectFile,
  MAX_DATA_FILE_BYTES,
  nextFile,
  readImportJob,
  startImport,
  stepImport,
  validateManifest,
  type BrainImportJob,
} from "@/core/brain-import";
import { resolveVaultBackendKind } from "@/connectors/vault/lib/select";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
/** Leaves room for the response within maxDuration. */
const STEP_BUDGET_MS = 40_000;
/** A data file (≤ 3 MB) plus the manifest and JSON escaping. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

function bad(error: string, message: string, status = 400): Response {
  return Response.json({ ok: false, error, message }, { status, headers: NO_STORE });
}

/** The job as the page shows it (the manifest's checksums stay on the server). */
function publicJob(job: BrainImportJob | null) {
  if (!job) return null;
  const { manifest, ...rest } = job;
  return {
    ...rest,
    manifest: {
      id: manifest.id,
      createdAt: manifest.createdAt,
      app: manifest.app,
      notes: manifest.notes,
      secrets: manifest.secrets,
      counts: manifest.counts,
    },
    next: nextFile(job),
  };
}

async function getHandler(): Promise<Response> {
  try {
    const kv = getContextKVStore();
    return Response.json(
      {
        ok: true,
        job: publicJob(await readImportJob(kv)),
        storage: resolveVaultBackendKind().kind,
        reconnect: await readReconnectList(kv),
      },
      { headers: NO_STORE }
    );
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/brain/import" });
  }
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  const declared = Number(ctx.request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return bad("too_large", "This part of the file is too large to send at once.", 413);
  }
  let body: Record<string, unknown>;
  try {
    const text = await ctx.request.text();
    if (text.length > MAX_BODY_BYTES) {
      return bad("too_large", "This part of the file is too large to send at once.", 413);
    }
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return bad("invalid_json", "Expected a JSON body.");
  }
  try {
    switch (body.action) {
      case "inspect": {
        const manifest = validateManifest(body.manifest);
        const path = str(body.path);
        const content = str(body.content);
        const report =
          path && content !== null
            ? await inspectFile(manifest, path, content, { passphrase: str(body.passphrase) })
            : null;
        return Response.json(
          {
            ok: true,
            manifest: { id: manifest.id, createdAt: manifest.createdAt, app: manifest.app },
            report,
          },
          { headers: NO_STORE }
        );
      }
      case "start": {
        const strategy = body.strategy === "replace" ? "replace" : "keep";
        // B-04: the owner confirmed the rights the file's profiles add.
        const job = await startImport(body.manifest, strategy, {
          confirmRights: body.confirmRights === true,
          // 2026-12 review: the owner confirmed the storage changes of the file.
          confirmStorage: body.confirmStorage === true,
        });
        return Response.json({ ok: true, job: publicJob(job) }, { headers: NO_STORE });
      }
      case "apply": {
        const path = str(body.path);
        if (!path) return bad("invalid", "Which file?");
        const content = str(body.content);
        if (content !== null && Buffer.byteLength(content, "utf8") > MAX_DATA_FILE_BYTES) {
          return bad("too_large", `${path} is too large to import.`, 413);
        }
        const job = await applyImportFile(path, content, {
          passphrase: str(body.passphrase),
          skip: body.skip === true,
          budgetMs: STEP_BUDGET_MS,
        });
        return Response.json({ ok: true, job: publicJob(job) }, { headers: NO_STORE });
      }
      case "step": {
        const job = await stepImport({ budgetMs: STEP_BUDGET_MS });
        return Response.json({ ok: true, job: publicJob(job) }, { headers: NO_STORE });
      }
      case "cancel":
        return Response.json({ ok: true, cancelled: await cancelImport() }, { headers: NO_STORE });
      case "reconnect-clear":
        await getContextKVStore().delete(RECONNECT_KEY);
        return Response.json({ ok: true }, { headers: NO_STORE });
      default:
        return bad("invalid_action", "Unknown action.");
    }
  } catch (err) {
    if (err instanceof BrainImportError) return bad(err.code, err.message, err.status);
    return errorResponse(err, { status: 500, route: "admin/brain/import" });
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
