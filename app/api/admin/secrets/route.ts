/**
 * S1 (secrets encrypted at rest) — Settings → Health → "Protect your secrets".
 *
 * GET  /api/admin/secrets → where the secret store stands:
 *   { state, plaintext, sealed, unreadable[], message?, host }
 *   `state`: "off" (no master key: saved secrets are in clear — a warning),
 *   "on", or a locked state ("missing-key" | "wrong-key" | "bad-key").
 *   Never a secret value, never the master key.
 *
 * POST /api/admin/secrets  { action }
 *   - "migrate": encrypt the values still in clear now (the next requests do
 *     it anyway); idempotent.
 *   - "install-vercel": on Vercel with VERCEL_TOKEN + VERCEL_PROJECT_ID, set
 *     a new DOGGYBRAIN_MASTER_KEY in the project's environment variables and
 *     redeploy. Returns the key ONCE so the owner can keep a copy. Only while
 *     no key is in use ("off").
 *   - "reset" (+ confirm: "start over"): the master key was lost and a new
 *     one is set ("wrong-key") — drop the values nobody can open any more
 *     and create a new data key. The connectors then need reconnecting.
 *
 * Admin only (CSRF-checked by authStep('admin')).
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import type { PipelineContext } from "@/core/pipeline";
import {
  encryptPlaintextCredentials,
  getSecretStoreStatus,
  resetCredentialHydration,
  resetSecretStore,
} from "@/core/credential-store";
import { generateMasterKey, lockedMessage, MASTER_KEY_ENV } from "@/core/secret-box";
import { getEnvStore, isVercelAutoMagicAvailable, triggerVercelRedeploy } from "@/core/env-store";
import { getConfig } from "@/core/config-facade";
import { errorResponse } from "@/core/error-response";

const NO_STORE = { "Cache-Control": "no-store" };

/** Vercel's dashboard deep link: it asks for the team and project, then opens their env vars. */
const VERCEL_ENV_SETTINGS_URL =
  "https://vercel.com/d?to=%2F%5Bteam%5D%2F%5Bproject%5D%2Fsettings%2Fenvironment-variables&title=Open+environment+variables";

function hostInfo() {
  const onVercel = getConfig("VERCEL") === "1";
  return {
    platform: onVercel ? ("vercel" as const) : ("self-hosted" as const),
    envVar: MASTER_KEY_ENV,
    vercelEnvSettingsUrl: onVercel ? VERCEL_ENV_SETTINGS_URL : null,
    /** A hint to find the right project in the Vercel dashboard. */
    vercelProject:
      (onVercel &&
        (getConfig("VERCEL_PROJECT_PRODUCTION_URL") || getConfig("VERCEL_GIT_REPO_SLUG"))) ||
      null,
    canInstallOnVercel: onVercel && isVercelAutoMagicAvailable(),
  };
}

async function getHandler(): Promise<Response> {
  try {
    const status = await getSecretStoreStatus();
    const locked = status.state !== "off" && status.state !== "on";
    return NextResponse.json(
      {
        ok: true,
        ...status,
        ...(locked ? { message: lockedMessage(status.state) } : {}),
        host: hostInfo(),
      },
      { headers: NO_STORE }
    );
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/secrets" });
  }
}

async function postHandler(ctx: PipelineContext): Promise<Response> {
  let body: { action?: unknown; confirm?: unknown };
  try {
    body = (await ctx.request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    if (body.action === "migrate") {
      const r = await encryptPlaintextCredentials();
      resetCredentialHydration();
      return NextResponse.json({ ok: true, ...r }, { headers: NO_STORE });
    }

    if (body.action === "reset") {
      if (body.confirm !== "start over") {
        return NextResponse.json(
          { ok: false, error: 'Type "start over" to confirm.' },
          { status: 400 }
        );
      }
      const status = await getSecretStoreStatus();
      if (status.state !== "wrong-key") {
        return NextResponse.json(
          {
            ok: false,
            error: "Only possible when a new master key is set and the old one is lost.",
          },
          { status: 409 }
        );
      }
      const r = await resetSecretStore();
      return NextResponse.json({ ok: true, removed: r.removed }, { headers: NO_STORE });
    }

    if (body.action === "install-vercel") {
      const host = hostInfo();
      if (!host.canInstallOnVercel) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "This instance cannot edit its Vercel settings (VERCEL_TOKEN / VERCEL_PROJECT_ID not set). Add the key by hand.",
          },
          { status: 422 }
        );
      }
      const status = await getSecretStoreStatus();
      if (status.state !== "off") {
        return NextResponse.json(
          { ok: false, error: "A master key is already in use on this instance." },
          { status: 409 }
        );
      }
      const store = getEnvStore();
      if (store.kind !== "vercel") {
        return NextResponse.json({ ok: false, error: "Not a Vercel instance." }, { status: 422 });
      }
      const key = generateMasterKey();
      await store.write({ [MASTER_KEY_ENV]: key });
      const redeploy = await triggerVercelRedeploy();
      return NextResponse.json(
        {
          ok: true,
          // Shown once, for the owner's own copy (password manager).
          key,
          redeployed: redeploy.ok,
          ...(redeploy.ok ? {} : { redeployError: redeploy.error }),
        },
        { headers: NO_STORE }
      );
    }

    return NextResponse.json({ ok: false, error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return errorResponse(err, { status: 500, route: "admin/secrets" });
  }
}

export const GET = withAdminAuth(getHandler);
export const POST = withAdminAuth(postHandler);
