import {
  composeRequestPipeline,
  rehydrateStep,
  authStep,
  rateLimitStep,
  type PipelineContext,
} from "@/core/pipeline";
import { primeSkillsCache } from "@/connectors/skills/store";
import { exportLibraryZip, zipResponse } from "@/connectors/skills/lib/exporter";
import {
  resolveTokenAccess,
  resolveTokenSkillScope,
  isConnectorAllowed,
  resolveCallerMeta,
  CallerMetaUnavailableError,
  callerMetaUnavailableResponse,
  type CallerMeta,
} from "@/core/token-scope";
import { deviceRefusalMessage } from "@/core/access-levels";
import { channelRefusal } from "@/core/channel-access";
import { toolGateContext } from "@/core/tool-gate-context";
import { getDisabledTools } from "@/core/tool-toggles";
import { skillsConnector } from "@/connectors/skills/manifest";

/**
 * Skills v2 §7 / channel C — the whole skills library (scoped to the
 * caller's MCP token tags) as an Agent Skills zip, for native installs:
 *
 *   curl -fsS -H "Authorization: Bearer $KEBAB_TOKEN" https://<host>/api/skills/bundle -o skills.zip
 *
 * MCP-token auth (Authorization header only — a query-string token would
 * leak into access logs). Rate-limited like the MCP endpoint.
 */
async function handler(ctx: PipelineContext): Promise<Response> {
  // authStep also accepts ?token= and the admin cookie; this endpoint is for
  // scripts and must not encourage tokens in URLs (access logs) — header only.
  const authz = ctx.request.headers.get("authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authz)) {
    return new Response("Use the Authorization: Bearer <MCP token> header.", {
      status: 401,
      headers: { "WWW-Authenticate": "Bearer" },
    });
  }
  // AGT-04 / AGT-06a: the MCP auth step already refused a revoked, suspended
  // or expired device and a managed token without an entry; this is the
  // route's own check, like the transport's.
  const access = await resolveTokenAccess(ctx.tokenId, { managed: ctx.tokenManaged === true });
  if (access.kind === "revoked") {
    return new Response(deviceRefusalMessage(access.reason), {
      status: 401,
      headers: { "WWW-Authenticate": "Bearer" },
    });
  }
  const connectorScope = access.kind === "full" ? null : access.connectors;
  if (!isConnectorAllowed(connectorScope, "skills")) {
    return new Response("Forbidden", { status: 403 });
  }
  let meta: CallerMeta;
  try {
    meta = await resolveCallerMeta(ctx.tokenId, { managed: ctx.tokenManaged === true });
  } catch (err) {
    // Fail closed (503), like the transport and the auth step.
    if (err instanceof CallerMetaUnavailableError) return callerMetaUnavailableResponse();
    throw err;
  }
  await primeSkillsCache();
  // A-04: the bundle is the skills library in one file — only for a client
  // whose profile lets it list and load skills and read their files.
  const closed = channelRefusal(
    skillsConnector,
    "bundle",
    toolGateContext(meta),
    await getDisabledTools()
  );
  if (closed) {
    return new Response(`Forbidden: ${closed}. The owner can change it in Doggybrain → Profiles.`, {
      status: 403,
    });
  }
  const scope = await resolveTokenSkillScope(ctx.tokenId);
  const { zip, count } = await exportLibraryZip(scope);
  return zipResponse(zip, "kebab-skills.zip", { "X-Kebab-Skill-Count": String(count) });
}

export const GET = composeRequestPipeline(
  [rehydrateStep, authStep("mcp"), rateLimitStep({ scope: "mcp", keyFrom: "token" })],
  handler
);
