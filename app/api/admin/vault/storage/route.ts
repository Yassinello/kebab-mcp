/**
 * /api/admin/vault/storage — Memory spec v2, lot 2 (MST-01..03):
 * Memory → Storage.
 *
 * GET  → the storage in use and why (setting, environment), the
 *        environment variable that overrides the setting (if any), each
 *        storage's setup (GitHub repository, branch, folder, whether a token
 *        is saved — never its value; Drive account and folder), the Google
 *        accounts of the Google connector, and the copy in progress.
 * POST → `{ action, … }`:
 *   github-repos   { token? }               repositories the token (or the saved one) reaches
 *   github-save    { token?, repo, root? }  saves the repository (token → credential store)
 *   github-test                             reads the repository, checks write access
 *   drive-folders  { account, parent? }     folders of a Drive folder ("root" = My Drive)
 *   drive-create   { account, parent?, name } creates a folder
 *   drive-save     { account, folderId }    saves the Drive folder
 *   drive-test                              lists the folder, checks the Drive access granted
 *   use            { kind }                 switches without copying (then reindexes)
 *   move-report    { from, to, switchAfter? } lists both storages → the report
 *   move-start                              starts copying after the report
 *   move-step                               continues the copy (≈ 40 s)
 *   move-cancel                             forgets the copy (nothing is deleted)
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
import { McpToolError } from "@/core/errors";
import { getContextKVStore } from "@/core/request-context";
import {
  DEFAULT_VAULT_STORAGE,
  readVaultStorageSettings,
  writeVaultStorageSettings,
  VAULT_GITHUB_TOKEN_ENV,
} from "@/core/vault-storage";
import type { VaultBackendKind } from "@/connectors/vault/lib/backend";
import { normalizeRoot } from "@/connectors/vault/lib/github-target";
import { kvVaultBackend } from "@/connectors/vault/lib/kv-backend";
import { DriveApiError } from "@/connectors/vault/lib/drive-api";
import { getVaultSearchEngine, resolveVaultBackendKind } from "@/connectors/vault/lib/select";
import {
  checkDriveStorage,
  checkGithubStorage,
  configuredStorages,
  createDriveFolder,
  driveAccess,
  driveFolderName,
  githubRepoInfo,
  googleAccountsForStorage,
  listDriveFolders,
  listGithubRepos,
  loadStorageSettings,
  savedGithubToken,
  storageEnvOverride,
  storageMoveDeps,
  StorageSetupError,
  switchStorage,
} from "@/connectors/vault/lib/storage-admin";
import {
  cancelStorageMove,
  planStorageMove,
  readStorageMoveJob,
  startStorageMove,
  stepStorageMove,
  StorageMoveError,
} from "@/connectors/vault/lib/storage-move";
import { saveDashboardCredentials } from "@/connectors/vault/lib/search/credentials";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
/** Leaves room for the response within maxDuration. */
const STEP_BUDGET_MS = 40_000;
const KINDS: readonly VaultBackendKind[] = ["kv", "github", "drive"];

function bad(error: string, message: string, status = 400): Response {
  return Response.json({ ok: false, error, message }, { status, headers: NO_STORE });
}

function ok(body: Record<string, unknown>): Response {
  return Response.json({ ok: true, ...body }, { headers: NO_STORE });
}

function kindOf(v: unknown): VaultBackendKind | null {
  return typeof v === "string" && (KINDS as readonly string[]).includes(v)
    ? (v as VaultBackendKind)
    : null;
}

function str(v: unknown, max = 300): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

async function statusBody(tokenJustSaved = false) {
  const stored = await readVaultStorageSettings();
  const settings = stored ?? DEFAULT_VAULT_STORAGE;
  const choice = resolveVaultBackendKind(stored);
  const kvTree = await kvVaultBackend.tree().catch(() => []);
  const tokenSaved = tokenJustSaved || Boolean(savedGithubToken());
  return {
    active: { kind: choice.kind, reason: choice.reason },
    envOverride: storageEnvOverride(),
    setting: {
      kind: settings.kind,
      updatedAt: settings.updatedAt,
      github: settings.github
        ? { ...settings.github, tokenSaved }
        : { repo: null, branch: null, root: "", tokenSaved },
      drive: settings.drive,
    },
    configured: configuredStorages(settings),
    kv: {
      notes: kvTree.length,
      totalBytes: kvTree.reduce((n, f) => n + f.size, 0),
    },
    google: { accounts: await googleAccountsForStorage() },
    job: await readStorageMoveJob(getContextKVStore()),
  };
}

async function getHandler(): Promise<Response> {
  try {
    return ok(await statusBody());
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/vault/storage" });
  }
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await ctx.request.json()) as Record<string, unknown>;
  } catch {
    return bad("invalid_json", "Expected a JSON body.");
  }
  try {
    switch (body.action) {
      case "github-repos": {
        const token = str(body.token, 500) || savedGithubToken();
        if (!token) return bad("token_missing", "Paste a GitHub token first.");
        return ok({ repos: await listGithubRepos(token) });
      }
      case "github-save": {
        const pasted = str(body.token, 500);
        const token = pasted || savedGithubToken();
        if (!token) return bad("token_missing", "Paste a GitHub token first.");
        const repo = str(body.repo, 200);
        let root: string;
        try {
          root = normalizeRoot(str(body.root, 300));
        } catch (err) {
          return bad("invalid_folder", err instanceof Error ? err.message : "Invalid folder");
        }
        const info = await githubRepoInfo(token, repo);
        if (pasted) {
          const saved = await saveDashboardCredentials({ [VAULT_GITHUB_TOKEN_ENV]: pasted });
          if (!saved.ok) return bad(saved.error, saved.message, saved.status);
        }
        const current = await loadStorageSettings();
        await writeVaultStorageSettings({
          kind: current.kind,
          drive: current.drive,
          github: { repo, branch: info.defaultBranch, root },
        });
        return ok({ saved: true, canWrite: info.canWrite, ...(await statusBody(Boolean(pasted))) });
      }
      case "github-test":
        return ok({ check: await checkGithubStorage(await loadStorageSettings()) });
      case "drive-folders": {
        const account = str(body.account, 100);
        return ok({ ...(await listDriveFolders(account, str(body.parent, 200))) });
      }
      case "drive-create": {
        const account = str(body.account, 100);
        return ok({
          folder: await createDriveFolder(account, str(body.parent, 200), str(body.name)),
        });
      }
      case "drive-save": {
        const account = str(body.account, 100);
        const folderId = str(body.folderId, 200);
        if (!folderId) return bad("folder_missing", "Choose a folder first.");
        const folderName = await driveFolderName(account, folderId);
        const current = await loadStorageSettings();
        await writeVaultStorageSettings({
          kind: current.kind,
          github: current.github,
          drive: { account, folderId, folderName },
        });
        return ok({ saved: true, access: await driveAccess(account), ...(await statusBody()) });
      }
      case "drive-test":
        return ok({ check: await checkDriveStorage(await loadStorageSettings()) });
      case "use": {
        const kind = kindOf(body.kind);
        if (!kind) return bad("invalid_kind", "Unknown storage.");
        const override = storageEnvOverride();
        if (override) {
          return bad(
            "env_override",
            `Your host's ${override.variable} environment variable decides the storage. Remove it and redeploy to choose here.`,
            409
          );
        }
        const settings = await loadStorageSettings();
        if (!configuredStorages(settings)[kind]) {
          return bad("not_configured", "Set this storage up first.");
        }
        await switchStorage(kind);
        // The search index now follows the new storage (resumable; searches keep it going).
        const progress = await getVaultSearchEngine()
          .reindex(undefined, { budgetMs: 20_000, restart: true })
          .catch(() => null);
        return ok({ switched: kind, index: progress, ...(await statusBody()) });
      }
      case "move-report": {
        const from = kindOf(body.from);
        const to = kindOf(body.to);
        if (!from || !to) return bad("invalid_kind", "Unknown storage.");
        const switchAfter = body.switchAfter !== false;
        const settings = await loadStorageSettings();
        const configured = configuredStorages(settings);
        if (!configured[from] || !configured[to]) {
          return bad("not_configured", "Set both storages up first.");
        }
        const override = storageEnvOverride();
        if (switchAfter && override) {
          return bad(
            "env_override",
            `Your host's ${override.variable} environment variable decides the storage: Doggybrain can copy the notes but not switch. Untick "Use it once copied", or remove the variable and redeploy.`,
            409
          );
        }
        const deps = storageMoveDeps();
        const job = await planStorageMove(
          deps,
          { from, to, switchAfter },
          { budgetMs: STEP_BUDGET_MS }
        );
        return ok({
          job: job.phase === "compare" ? await stepStorageMove(deps, { budgetMs: 15_000 }) : job,
        });
      }
      case "move-start":
        return ok({ job: await startStorageMove(storageMoveDeps(), { budgetMs: STEP_BUDGET_MS }) });
      case "move-step":
        return ok({ job: await stepStorageMove(storageMoveDeps(), { budgetMs: STEP_BUDGET_MS }) });
      case "move-cancel":
        return ok({ cancelled: await cancelStorageMove(storageMoveDeps()) });
      default:
        return bad("invalid_action", "Unknown action.");
    }
  } catch (err) {
    if (err instanceof StorageSetupError) return bad(err.code, err.message, err.status);
    if (err instanceof StorageMoveError) {
      return bad(err.code, err.message, err.code === "busy" ? 409 : 400);
    }
    if (err instanceof DriveApiError) {
      const status = err.status === 401 || err.status === 403 ? 400 : 502;
      const message =
        err.reason === "no_account"
          ? err.message
          : err.status === 401 || err.status === 403
            ? "Google refused the request. Reconnect Google with storage access (see the link on this page)."
            : err.message;
      return bad("google_drive", message, status);
    }
    // Typed connector errors (Google sign-in, vault) carry a message safe to show.
    if (err instanceof McpToolError) return bad("storage_error", err.userMessage, 502);
    return errorResponse(err, { status: 502, route: "admin/vault/storage" });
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
