import { NextResponse } from "next/server";
import { saveOwnerCredentials } from "@/core/credential-save";
import { checkAdminAuth } from "@/core/auth";
import { isLoopbackRequest } from "@/core/request-utils";
import { composeRequestPipeline, rehydrateStep, type PipelineContext } from "@/core/pipeline";
import { getConfig } from "@/core/config-facade";
import { toMsg } from "@/core/error-utils";

/**
 * POST /api/setup/save
 * Saves settings during first-time setup (local / Docker only), into the
 * KV credential store (D-02).
 *
 * Auth model:
 * - On Vercel: blocked — use /api/config/env with VERCEL_TOKEN, or set env in dashboard.
 * - Local, no MCP_AUTH_TOKEN yet: open (first-run).
 * - Local, MCP_AUTH_TOKEN present: caller must provide it via Authorization header
 *   (same as admin auth). Typically used by the wizard for the second write
 *   (pack credentials) after the first write established the token.
 */
async function postHandler(ctx: PipelineContext) {
  const request = ctx.request;
  const isFirstRun = !getConfig("MCP_AUTH_TOKEN");

  if (getConfig("VERCEL") === "1") {
    // On Vercel, first-run via this endpoint is disabled entirely: operators
    // must set MCP_AUTH_TOKEN in the Vercel dashboard first, then use
    // /api/config/env with admin auth for subsequent writes.
    return NextResponse.json(
      {
        error:
          "First-run setup via /api/setup/save is disabled on Vercel. Set MCP_AUTH_TOKEN in the Vercel dashboard first, then use /api/config/env (requires VERCEL_TOKEN + VERCEL_PROJECT_ID).",
      },
      { status: 403 }
    );
  }

  if (isFirstRun) {
    // No token yet — only accept local/loopback requests to prevent remote
    // attackers from seizing the admin token on a 0.0.0.0-bound dev server.
    if (!isLoopbackRequest(request)) {
      return NextResponse.json(
        {
          error:
            "First-run setup only accepts loopback (localhost) requests. Open the setup wizard on the machine running Doggybrain.",
        },
        { status: 403 }
      );
    }
  } else {
    // Post first-run: standard admin auth.
    const authError = await checkAdminAuth(request);
    if (authError) return authError;
  }

  const body = (await request.json().catch(() => null)) as {
    envVars?: Record<string, string>;
  } | null;
  if (!body || !body.envVars || typeof body.envVars !== "object") {
    return NextResponse.json({ error: "Missing envVars object" }, { status: 400 });
  }

  // Validate keys
  for (const k of Object.keys(body.envVars)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) {
      return NextResponse.json({ error: `Invalid env var key: ${k}` }, { status: 400 });
    }
  }

  // D-02: the one owner-settings write path — the KV, never `.env` nor
  // `process.env`. The instance's own keys (MCP_AUTH_TOKEN,
  // ADMIN_AUTH_TOKEN) and the KV location are refused: they are read at
  // boot (set them in the environment) and the main key is minted by
  // /welcome into the bootstrap / KV.
  try {
    const saved = await saveOwnerCredentials(body.envVars);
    if (!saved.ok) {
      return NextResponse.json({ error: saved.message }, { status: saved.status });
    }
    return NextResponse.json({
      ok: true,
      message: saved.note,
      written: saved.written,
    });
  } catch (err) {
    return NextResponse.json({ error: toMsg(err) }, { status: 500 });
  }
}

export const POST = composeRequestPipeline([rehydrateStep], postHandler);
