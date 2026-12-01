import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  rateLimitStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import {
  resolveTokenAccess,
  resolveCallerMeta,
  runWithCallerMeta,
  isConnectorAllowed,
  CallerMetaUnavailableError,
  callerMetaUnavailableResponse,
  type CallerMeta,
} from "@/core/token-scope";
import { deviceRefusalMessage } from "@/core/access-levels";
import { channelRefusal } from "@/core/channel-access";
import { toolGateContext } from "@/core/tool-gate-context";
import { getDisabledTools } from "@/core/tool-toggles";
import { contextConnector } from "@/connectors/context/manifest";
import {
  PROJECTION_FORMATS,
  buildProjection,
  isProjectionFormat,
} from "@/connectors/context/lib/projections";

/**
 * COS-02 (personal brain spec §8, lot E) — the device's profiles and the
 * Doggybrain contract, rendered as the file an agent runtime reads at
 * start:
 *
 *   curl -fsS -H "Authorization: Bearer $KEBAB_TOKEN" https://<host>/api/projections/claude-md
 *
 * Formats: `claude-md`, `agents-md`, `soul-md`, `user-md`
 * (src/connectors/context/lib/projections.ts).
 *
 * MCP-token auth, Authorization header only (a query-string token would
 * leak into access logs), like the skills bundle. The MCP auth step refuses
 * a revoked, suspended or expired device and a managed token without an
 * entry (§7.5 rule 3); the route checks again, like the transport.
 */
type RouteCtx = { params: Promise<{ format: string }> };

function unauthorized(message: string): Response {
  return new Response(message, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
}

async function handler(ctx: PipelineContext): Promise<Response> {
  const authz = ctx.request.headers.get("authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authz)) {
    return unauthorized("Use the Authorization: Bearer <MCP token> header.");
  }
  const { format } = await (ctx.routeParams as RouteCtx).params;
  if (!isProjectionFormat(format)) {
    return new Response(`Unknown format. Use one of: ${PROJECTION_FORMATS.join(", ")}.`, {
      status: 404,
    });
  }
  const managed = ctx.tokenManaged === true;
  const access = await resolveTokenAccess(ctx.tokenId, { managed });
  if (access.kind === "revoked") return unauthorized(deviceRefusalMessage(access.reason));
  const connectorScope = access.kind === "full" ? null : access.connectors;
  if (!isConnectorAllowed(connectorScope, "context")) {
    return new Response("Forbidden", { status: 403 });
  }
  let meta: CallerMeta;
  try {
    meta = await resolveCallerMeta(ctx.tokenId, { managed });
  } catch (err) {
    // Fail closed (503), like the transport and the auth step.
    if (err instanceof CallerMetaUnavailableError) return callerMetaUnavailableResponse();
    throw err;
  }
  // A-04: a projection carries what my_context returns — only for a client
  // whose profile lets it call my_context.
  const closed = channelRefusal(
    contextConnector,
    "projections",
    toolGateContext(meta),
    await getDisabledTools()
  );
  if (closed) {
    return new Response(`Forbidden: ${closed}. The owner can change it in Doggybrain → Profiles.`, {
      status: 403,
    });
  }
  // AGT-06b: an `assist` device is rate limited per request, like on the transport.
  if (meta.access === "assist") {
    const { enforceAssistRateLimit } = await import("@/core/pipeline/rate-limit-step");
    const limited = await enforceAssistRateLimit(ctx.tokenId);
    if (limited) return limited;
  }
  const body = await runWithCallerMeta(meta, () => buildProjection(format, meta));
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export const GET = composeRequestPipeline(
  [
    rehydrateStep,
    authStep("mcp"),
    rateLimitStep({ scope: "mcp", keyFrom: "token" }),
    hydrateCredentialsStep,
  ],
  handler
);
