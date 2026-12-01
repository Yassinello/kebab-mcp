import { createMcpHandler } from "mcp-handler";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { getCurrentTenantId, runWithRequestOrigin } from "@/core/request-context";
import { publicOrigin } from "@/core/oauth";
import { z } from "zod";
import { withLogging } from "@/core/logging";
import { getEnabledPacksLazy, logRegistryState } from "@/core/registry";
import { on } from "@/core/events";
import { VERSION } from "@/core/version";
import { BRAND, LEGACY_BRAND, PRODUCT } from "@/core/constants/brand";
import { getDisabledTools } from "@/core/tool-toggles";
import { getConfigRevision } from "@/core/config-revision";
import {
  resolveTokenAccess,
  isConnectorAllowed,
  runWithToolAccess,
  type TokenAccess,
  resolveTokenSkillScope,
  runWithSkillScope,
  resolveCallerMeta,
  runWithCallerMeta,
  getCallerMeta,
  CallerMetaUnavailableError,
  callerMetaUnavailableResponse,
  type CallerMeta,
} from "@/core/token-scope";
import { accessRefusalText, decideToolAccess } from "@/core/tool-access";
import { isChannelAllowed } from "@/core/channel-access";
import type { ConnectorChannel, ConnectorManifest } from "@/core/types";
import { toolGateContext } from "@/core/tool-gate-context";
import { refuseHiddenTools, type HiddenToolRefusal } from "@/core/hidden-tool-refusal";
import { assistCallRefusal } from "@/core/assist-guards";
import { isGatedCall, proposalIdOf, runGatedToolCall } from "@/core/assist-transport";
import { recordToolCallAudit } from "@/core/call-audit";
import { identifyRequestClient, noteClientRequest, toolCallCount } from "@/core/client-seen";
import { TRANSPORT_APPROVAL_HINT, transportPreviewIdField } from "@/core/approval-gate";
import { runInClientCall } from "@/core/in-client-approval";
import { deviceRefusalMessage } from "@/core/access-levels";
import { addsNote, isFailedResult, recordToolCall, skillForUsage } from "@/core/usage";
import { noteAdminTokenMcpUse } from "@/core/admin-token-use";
import { profileRoleLine } from "@/core/profile-role";
import {
  composeRequestPipeline,
  rehydrateStep,
  firstRunGateStep,
  authStep,
  rateLimitStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { toMsg } from "@/core/error-utils";
import { registerResources, type ResourceProvider } from "@/core/resources";
import { toolAnnotations } from "@/core/tool-annotations";
import { frameUntrustedResult } from "@/core/untrusted-content";
import {
  getProtocolGeneration,
  protocolGenerationOf,
  runWithProtocolGeneration,
} from "@/core/protocol-generation";

// NIT-03: Log the registry state once at module load, then re-log only
// when env.changed fires. Previous behavior logged on every MCP request,
// which dominated dev console output and produced log spam in production.
// v0.6 MED-2: guard the subscription with a globalThis flag so Next.js
// HMR re-evaluating this module doesn't accumulate listeners on each
// hot reload during development.
const TRANSPORT_SUBSCRIBED = Symbol.for("mymcp.transport.subscribed");
type GlobalWithFlag = typeof globalThis & { [TRANSPORT_SUBSCRIBED]?: boolean };
{
  const g = globalThis as GlobalWithFlag;
  if (!g[TRANSPORT_SUBSCRIBED]) {
    g[TRANSPORT_SUBSCRIBED] = true;
    // PERF-01: logRegistryState() is now async (awaits resolveRegistryAsync
    // internally to honor the lazy connector loaders). Fire-and-forget is
    // intentional — startup log ordering is not a hot-path constraint.
    // fire-and-forget OK: startup log; failure is logged below and does not affect transport correctness
    void logRegistryState().catch((err) =>
      console.info(`[Doggybrain] initial logRegistryState failed: ${toMsg(err)}`)
    );
    on("env.changed", () => {
      // fire-and-forget OK: re-log after env change; observational only
      void logRegistryState().catch((err) =>
        console.info(`[Doggybrain] logRegistryState on env.changed failed: ${toMsg(err)}`)
      );
      // PERF-A-03: env edit may have changed the connector list and any
      // tool-store contents; force the next transport request to re-prime.
      primeCache.clear();
    });
  }
}

// PERF-A-03 — manifest.refresh() cache.
// Each connector's refresh() typically does at least one KV roundtrip
// (Skills + API Connections both load user-defined tool lists from the
// store). On a warm lambda serving sequential MCP requests, repeating
// these on every call wastes 10–30ms per request. Cache for 30s; events
// (env.changed, skill/tool CRUD) reset the cache to keep dashboard
// edits visible on the next request.
const PRIME_CACHE_TTL_MS = 30_000;
// REL-01 / REL-02 (2026-11 audit): one entry per tenant (a prime done for
// tenant A must never satisfy tenant B), invalidated as soon as the shared
// config revision moves (a skill / API tool / custom tool was edited on ANY
// lambda) or env.changed fires locally.
const primeCache = new Map<string, { at: number; rev: string; promise: Promise<void> }>();

async function primeDynamicCaches(
  packs: { manifest: { refresh?: (() => Promise<void>) | undefined } }[]
): Promise<void> {
  const key = getCurrentTenantId() ?? "__root__";
  const now = Date.now();
  const rev = await getConfigRevision();
  const hit = primeCache.get(key);
  if (hit && hit.rev === rev && now - hit.at < PRIME_CACHE_TTL_MS) {
    return hit.promise;
  }
  // The per-connector refresh() is wrapped in .catch() so individual failures
  // never reject the Promise.all. Outer .catch() is defense-in-depth: if
  // the whole pipeline somehow throws (e.g. a connector with a bad manifest
  // shape), invalidate the cache so the next request retries instead of
  // forever holding a rejected promise.
  const promise = Promise.all(
    packs.map((p) =>
      p.manifest.refresh?.().catch(() => {
        // refresh failure should not block transport startup; the connector
        // will simply expose whatever the cached sync view sees.
      })
    )
  )
    .then(() => undefined)
    .catch(() => {
      primeCache.delete(key);
    });
  primeCache.set(key, { at: now, rev, promise });
  return promise;
}

/** Test-only: reset the prime cache. */
export function __resetPrimeCacheForTests(): void {
  primeCache.clear();
}

/**
 * Build a fresh MCP handler that reflects the current registry state.
 * Called per-request so that hot-env edits (via /api/config/env) are
 * picked up without needing a restart.
 *
 * The transport is connector-agnostic: it iterates enabled connectors
 * and registers their tools + optional prompts generically. Individual
 * connectors that need non-tool primitives (e.g., Skills exposing MCP
 * prompts) implement `ConnectorManifest.registerPrompts` — the transport
 * never imports from specific connector modules.
 *
 * Cost: a few ms to re-scan process.env + rebuild the tool list.
 *
 * v0.11 Phase 41: the credentials snapshot + requestContext wrapping are
 * now owned by the pipeline (`hydrateCredentialsStep` seeds the snapshot
 * and runs the chain under `runWithCredentials`). This function reads
 * `getHydratedCredentialSnapshot()` only for the per-tool handler's
 * inner `requestContext.run` wrap — the pipeline's credentials are the
 * authoritative source but legacy tool-handler code that reads from
 * ambient process.env still works (SEC-02 fallback).
 */
async function buildHandler(
  callerTokenId: string | null | undefined,
  tenantId: string | null | undefined,
  requestId: string | null | undefined,
  access: TokenAccess
) {
  // PERF-01: resolve lazily. buildHandler() is invoked per request by the
  // transport pipeline, so awaiting getEnabledPacksLazy() here is safe — the
  // async frame is already established. After the first call the registry
  // cache is warm and subsequent resolves are O(1).
  const enabledPacks = await getEnabledPacksLazy();

  // v0.20 per-token connector scoping: resolve the caller token's connector
  // allowlist ONCE per request. `null` = no filter (full access). Applied
  // both at listing (skip out-of-scope packs below) and at invocation
  // (defense-in-depth check inside each tool handler). Core connectors are
  // always in-scope (resolved inside token-scope.ts). See
  // src/core/token-scope.ts + src/core/devices.ts.
  const connectorScope =
    access.kind === "full"
      ? null
      : access.kind === "scoped"
        ? access.connectors
        : new Set<string>();

  // Prime dynamic tool caches (user-defined Skills, Custom API Tools) before
  // we iterate `manifest.tools`. Without this priming step, connectors that
  // back `tools` with a KV-persisted store return [] on cold lambdas — they
  // cannot await inside the synchronous `tools` getter. See
  // ConnectorManifest.refresh in src/core/types.ts.
  //
  // PERF-A-03: cache the refresh result for 30s per process so warm lambdas
  // skip the KV roundtrip on every transport request. Skills/API edits emit
  // env.changed which already invalidates the cache below.
  await primeDynamicCaches(enabledPacks);

  // TRU-05 / audit 2026-11 / AGT-01: what the access gate knows about the
  // caller — level, tool list, approval mode — resolved once per request.
  // No caller meta (loopback, tests) = full access.
  const gate = toolGateContext(getCallerMeta(), { transport: true });
  // PRF-13: the role line of the caller's profile (none without a role).
  const roleLine = await profileRoleLine(getCallerMeta());
  // A-04: one right per channel, derived from the same gate — a connector's
  // resources, prompts, extensions and instructions reach this caller only
  // when it may call the tools that gate them (src/core/channel-access.ts).
  const disabledTools = await getDisabledTools();
  const channelOpen = (manifest: ConnectorManifest, channel: ConnectorChannel): boolean =>
    isChannelAllowed(manifest, channel, gate, disabledTools);

  return createMcpHandler(
    (server) => {
      // Profiles v3 (§1.4): tools the gate hides from this caller. A call
      // for one of them gets the gate's refusal (it names the profile and
      // says why) instead of the SDK's "not found" — see below.
      const hidden = new Map<string, HiddenToolRefusal>();
      const registered = new Set<string>();
      for (const pack of enabledPacks) {
        // v0.20: connectors outside this token's scope are not registered —
        // their tools/prompts/resources never appear in tools/list. A `null`
        // scope (full access) allows every pack.
        if (!isConnectorAllowed(connectorScope, pack.manifest.id)) continue;

        for (const tool of pack.manifest.tools) {
          // TRU-05 / audit 2026-11 / AGT-01: a device only sees the tools the
          // gate allows (and is refused below if it calls another one).
          // Profiles v3: the profile's rules included.
          const listing = decideToolAccess(tool, gate, pack.manifest.id);
          if (!listing.allowed) {
            const meta = getCallerMeta();
            hidden.set(tool.name, {
              text: accessRefusalText(
                tool.name,
                listing.reason,
                gate.access,
                meta?.profileName ?? meta?.profileId
              ),
              onRefused: (params) =>
                recordToolCallAudit({
                  meta: getCallerMeta(),
                  tool,
                  params,
                  outcome: "refused",
                  reason: listing.reason,
                }),
            });
            continue;
          }
          registered.add(tool.name);
          const desc = tool.deprecated
            ? `[DEPRECATED: ${tool.deprecated}] ${tool.description}`
            : tool.description;

          const loggedHandler = withLogging<Record<string, unknown>>(
            tool.name,
            async (params) => {
              const startedAt = Date.now();
              // AI clients (2026-11): every call of every key is audited
              // (after the response); the `assist` path audits its own.
              const auditCall = (
                outcome: "executed" | "proposed" | "failed" | "refused",
                extra: { reason?: string; proposalId?: string | null } = {}
              ) =>
                recordToolCallAudit({
                  meta: getCallerMeta(),
                  tool,
                  params,
                  outcome,
                  durationMs: Date.now() - startedAt,
                  ...extra,
                });
              // HIGH-2: Check per-tool disable at invocation time (not
              // registration time) so toggles take effect immediately
              // even on long-lived sessions.
              const currentDisabled = await getDisabledTools();
              if (currentDisabled.has(tool.name)) {
                auditCall("refused", { reason: "tool_disabled" });
                return {
                  content: [
                    {
                      type: "text" as const,
                      text: JSON.stringify({
                        error: `Tool "${tool.name}" is currently disabled`,
                      }),
                    },
                  ],
                  isError: true,
                };
              }
              // v0.20: defense-in-depth — re-check the connector scope at
              // invocation. buildHandler runs per HTTP request, so a
              // `tools/call` re-resolves `connectorScope` fresh for that
              // request (mirrors the getDisabledTools re-check above): a
              // client invoking an out-of-scope tool by name — without a
              // matching tools/list, or after the operator tightened the
              // token's scope — is rejected here. A `null` scope allows all.
              if (!isConnectorAllowed(connectorScope, pack.manifest.id)) {
                auditCall("refused", { reason: "connector_scope" });
                return {
                  content: [
                    {
                      type: "text" as const,
                      text: JSON.stringify({
                        error: `Tool "${tool.name}" is not in this token's connector scope`,
                      }),
                    },
                  ],
                  isError: true,
                };
              }
              // Defense in depth (same request, same ambient caller meta):
              // re-read the gate context at invocation like the connector scope.
              const callMeta = getCallerMeta();
              const callGate = callMeta?.access
                ? toolGateContext(callMeta, { transport: true })
                : gate;
              // AGT-02 / AGT-06b / AGT-07: an `assist` device goes through
              // its own path — gate, budgets, audit written before any
              // non-read tool runs, and the generic approval gate.
              // Profiles v3 (§2): so does every call the gate puts under the
              // owner's approval, at any level.
              let assistRaw: Awaited<ReturnType<typeof tool.handler>> | null = null;
              if (callMeta && isGatedCall(callMeta, tool, callGate, pack.manifest.id)) {
                const r = await runGatedToolCall({
                  tool,
                  connectorId: pack.manifest.id,
                  connectorLabel: pack.manifest.label,
                  params,
                  meta: callMeta,
                  gate: callGate,
                  execute: (args) =>
                    runWithToolAccess({ connectorScope }, () => tool.handler(args)),
                });
                if (!r.executed) return r.result;
                assistRaw = r.result;
              } else {
                const decision = decideToolAccess(tool, callGate, pack.manifest.id);
                if (!decision.allowed) {
                  auditCall("refused", { reason: decision.reason });
                  return {
                    content: [
                      {
                        type: "text" as const,
                        text: JSON.stringify({
                          error: accessRefusalText(
                            tool.name,
                            decision.reason,
                            callGate.access,
                            callMeta?.profileName ?? callMeta?.profileId
                          ),
                        }),
                      },
                    ],
                    isError: true,
                  };
                }
                // AGT-14 / AGT-15: no-op outside `assist` (kept as the
                // historical defense in depth).
                const assistRefusal = await assistCallRefusal(tool, params, callMeta);
                if (assistRefusal) {
                  auditCall("refused", { reason: "assist_guard" });
                  return {
                    content: [
                      { type: "text" as const, text: JSON.stringify({ error: assistRefusal }) },
                    ],
                    isError: true,
                  };
                }
              }
              // v0.11 Phase 41: the pipeline wraps the whole request in
              // `runWithCredentials` (hydrateCredentialsStep) and the
              // outer / authStep's nested `requestContext.run` already
              // carries tenantId. The AsyncLocalStorage closure covers
              // the mcp-handler tool invocation, so no additional wrap
              // is needed here. The extra run below is kept as a
              // defense in depth for tool handlers that may execute
              // outside the closure (e.g. through fire-and-forget
              // timers), and it is idempotent — runWithCredentials
              // merges creds, and the outer tenantId is preserved.
              void tenantId; // silence unused (kept for signature compatibility)
              // SEC-05: expose the caller's connector scope to code that
              // invokes other tools on its behalf (Custom Tools runner).
              // TRU-02: third-party content is framed as untrusted data.
              let raw: Awaited<ReturnType<typeof tool.handler>>;
              if (assistRaw !== null) {
                raw = assistRaw;
              } else {
                try {
                  raw = await runWithToolAccess({ connectorScope }, () => tool.handler(params));
                } catch (err) {
                  auditCall("failed");
                  throw err;
                }
                const proposalId = isFailedResult(raw) ? null : proposalIdOf(raw);
                auditCall(isFailedResult(raw) ? "failed" : proposalId ? "proposed" : "executed", {
                  proposalId,
                });
              }
              const result = frameUntrustedResult(tool.name, raw, {
                externalContent: tool.externalContent,
              });
              // Kebab House phase 0 (USE-01): weekly usage counters —
              // names only, recorded after the response is sent. Audit
              // 2026-11 (A6): failures (isError or a JSON `error` body) are
              // not counted; skills and notes are counted from the result.
              if (!isFailedResult(raw)) {
                const meta = getCallerMeta();
                recordToolCall({
                  tool: tool.name,
                  client: meta?.label || meta?.tokenId || callerTokenId || "local",
                  skill: skillForUsage(tool.name, pack.manifest.id, raw),
                  note: addsNote(tool.name, raw),
                });
              }
              return result;
            },
            callerTokenId,
            pack.manifest.id,
            requestId
          );

          // TRU-01: every tool goes through registerTool() with a readable
          // title and annotations derived from the manifest. The input schema
          // is the same Zod shape wrapped in z.object() (the SDK v2 Standard
          // Schema form — the raw-shape overload is deprecated); the JSON
          // Schema published in tools/list is unchanged.
          //
          // outputSchema: stored as a plain JSON Schema on the manifest; we
          // pass z.record(z.string(), z.unknown()) as the Standard-Schema
          // outputSchema so the client receives structuredContent alongside
          // content[] while any JSON object validates. Only tools that
          // declare one (custom API tools) get it.
          const annotations = toolAnnotations(tool, pack.manifest);
          // AGT-02 / Profiles v3 (§2.2): for this caller only, a tool the
          // transport puts under approval takes a `preview_id` (the manifest
          // — and the contract snapshot — are unchanged).
          const transportGated = listing.approval;
          server.registerTool(
            tool.name,
            {
              title: annotations.title,
              description: transportGated ? `${desc}\n\n${TRANSPORT_APPROVAL_HINT}` : desc,
              inputSchema: z.object(
                transportGated
                  ? { ...tool.schema, preview_id: transportPreviewIdField }
                  : tool.schema
              ),
              ...(tool.outputSchema ? { outputSchema: z.record(z.string(), z.unknown()) } : {}),
              annotations,
              ...(tool.meta ? { _meta: tool.meta } : {}),
            },
            // The SDK passes (args, ctx). In-client approval (profiles-cdc
            // §2.4): the ctx tells whether the client can be asked through
            // elicitation (2026-07-28 MRTR) and carries its answer on retry.
            (args, ctx) =>
              runInClientCall(ctx, () =>
                loggedHandler(args as Record<string, unknown>)
              ) as Promise<CallToolResult>
          );
        }

        // Non-tool primitives (MCP prompts, resources) — optional per
        // connector. Each connector handles its own registration logic.
        if (pack.manifest.registerPrompts && channelOpen(pack.manifest, "prompts")) {
          try {
            const maybePromise = pack.manifest.registerPrompts(server);
            // Fire and forget if async — the transport is synchronous at
            // this level; per-request rebuild tolerates late promise resolution.
            if (maybePromise && typeof (maybePromise as Promise<void>).then === "function") {
              (maybePromise as Promise<void>).catch((err) =>
                console.info(
                  `[Doggybrain] ${pack.manifest.id}.registerPrompts rejected: ${toMsg(err)}`
                )
              );
            }
          } catch (err) {
            console.info(`[Doggybrain] ${pack.manifest.id}.registerPrompts threw: ${toMsg(err)}`);
          }
        }
      }

      // Profiles v3 (§1.4): a hidden tool is "blocked by the profile" (or
      // hidden by its mode), not "not found". A name another pack registered
      // stays with that pack; unknown names keep the SDK's answer.
      for (const name of registered) hidden.delete(name);
      refuseHiddenTools(server, hidden);

      // Phase 50 / MCP-01: collect every enabled connector's optional
      // resources provider and wire up the resources/list + resources/read
      // handlers. Empty array → zero overhead (registerResources returns
      // early). See src/core/resources.ts for the registry logic.
      const resourceProviders: ResourceProvider[] = [];
      for (const pack of enabledPacks) {
        // v0.20: skip resources of out-of-scope connectors (mirror of the
        // tools/prompts listing filter above).
        if (!isConnectorAllowed(connectorScope, pack.manifest.id)) continue;
        if (pack.manifest.resources && channelOpen(pack.manifest, "resources")) {
          resourceProviders.push(pack.manifest.resources);
        }
      }
      if (resourceProviders.length > 0) {
        try {
          registerResources(server, resourceProviders);
        } catch (err) {
          console.info(`[Doggybrain] registerResources failed: ${toMsg(err)}`);
        }
      }

      // SKX-01: protocol extensions (io.modelcontextprotocol/skills) exist
      // only in the 2026-07-28 generation. They are never declared for a
      // 2025 request, whose `initialize` result stays as it was.
      if (getProtocolGeneration() === "2026") {
        for (const pack of enabledPacks) {
          if (!isConnectorAllowed(connectorScope, pack.manifest.id)) continue;
          if (!channelOpen(pack.manifest, "extensions")) continue;
          try {
            pack.manifest.registerExtensions?.(server);
          } catch (err) {
            console.info(
              `[Doggybrain] ${pack.manifest.id}.registerExtensions threw: ${toMsg(err)}`
            );
          }
        }
      }
    },
    {
      serverInfo: {
        name: PRODUCT.name,
        version: VERSION,
      },
      // Each request builds its own server and nothing pushes list-change
      // notifications across serverless instances. Advertising listChanged
      // made 2026-era clients hold a `subscriptions/listen` stream open until
      // the 90 s function limit, then reconnect, in a loop (kebab-mcp-yass,
      // 16 Nov 2026). Without it the SDK acknowledges and closes the stream
      // at once; clients re-list on reconnect as before.
      capabilities: {
        tools: { listChanged: false },
        prompts: { listChanged: false },
        resources: { listChanged: false },
      },
      // Skills v2 (spec §5): connectors may contribute to the MCP server
      // instructions (the skills connector publishes the caller's catalogue
      // so any client knows when to call skill_load). Out-of-scope
      // connectors contribute nothing.
      ...(() => {
        const parts: string[] = [];
        for (const pack of enabledPacks) {
          if (!pack.manifest.instructions) continue;
          if (!isConnectorAllowed(connectorScope, pack.manifest.id)) continue;
          if (!channelOpen(pack.manifest, "instructions")) continue;
          try {
            const text = pack.manifest.instructions();
            if (text) parts.push(text);
          } catch {
            // A broken contributor never blocks the transport.
          }
        }
        if (roleLine) parts.unshift(roleLine);
        return parts.length ? { instructions: parts.join("\n\n") } : {};
      })(),
    }
  );
}

/** The only `[transport]` value served: `/api/mcp`. */
const MCP_TRANSPORT_SEGMENT = "mcp";

/**
 * The `[transport]` route segment of this request. Read from Next's route
 * params when present, else from the URL (`/api/<segment>`) — callers that
 * invoke the exported handler without a route context (tests, scripts)
 * still get the right answer.
 */
async function resolveTransportSegment(ctx: PipelineContext): Promise<string | null> {
  const params = (ctx.routeParams as { params?: Promise<{ transport?: unknown }> } | undefined)
    ?.params;
  if (params) {
    const transport = (await params)?.transport;
    return typeof transport === "string" ? transport : null;
  }
  const segments = new URL(ctx.request.url).pathname.split("/").filter(Boolean);
  return segments.length === 2 && segments[0] === "api" ? (segments[1] ?? null) : null;
}

/**
 * Pipeline handler for the MCP transport. The pipeline steps above have
 * already: rehydrated bootstrap state, gated first-run mode, verified
 * MCP auth (and written tokenId + tenantId into ctx + requestContext),
 * enforced rate-limit quotas, and hydrated KV credentials into the
 * ambient `runWithCredentials` closure. This handler just builds and
 * invokes the mcp-handler, then echoes x-request-id.
 *
 * Note: legacy tool handlers that read connector credentials via
 * `process.env` / `getCredential()` work unchanged — the ambient
 * credentials snapshot carries them through AsyncLocalStorage. See
 * credential-store.ts SEC-02 for the resolution order.
 */
/**
 * One log line per MCP request: the JSON-RPC method(s) and tool name, never
 * the arguments. Without it a request that runs into the 90 s limit leaves
 * no trace of what it was (kebab-mcp-yass, 16 Nov 2026).
 */
async function logRpcCall(request: Request, requestId: string): Promise<unknown> {
  if (request.method !== "POST") return undefined;
  try {
    const body: unknown = JSON.parse(await request.clone().text());
    const calls = (Array.isArray(body) ? body : [body]) as {
      method?: unknown;
      params?: { name?: unknown };
    }[];
    const parts = calls
      .map((c) =>
        typeof c?.method === "string"
          ? c.method === "tools/call" && typeof c.params?.name === "string"
            ? `tools/call ${c.params.name.slice(0, 80)}`
            : c.method.slice(0, 80)
          : null
      )
      .filter(Boolean);
    if (parts.length) console.info(`[Doggybrain] rpc ${parts.join(", ")} (${requestId})`);
    return body;
  } catch {
    // not JSON — mcp-handler answers the parse error itself
    return undefined;
  }
}

/**
 * A-08 — refuse a key that does not come in the Authorization header: a
 * `token` query parameter (any value), or the dashboard cookie without an
 * Authorization header. Every supported client sends a header (OAuth
 * clients, `mcp-remote --header`, Cursor and Claude Desktop `headers`).
 */
function hasDashboardCookie(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  return cookieHeader
    .split(";")
    .map((c) => c.trim().split("=")[0])
    .some((name) => name === BRAND.cookieName || name === LEGACY_BRAND.cookieName);
}

function keyTransportRefusal(request: Request): Response | null {
  const headers = { "Content-Type": "text/plain; charset=utf-8", "WWW-Authenticate": "Bearer" };
  if (new URL(request.url).searchParams.has("token")) {
    return new Response(
      "The key must be sent as an Authorization: Bearer <key> header. A key in the URL (?token=) is not accepted: remove it from the URL.",
      { status: 401, headers }
    );
  }
  if (!request.headers.get("authorization") && hasDashboardCookie(request.headers.get("cookie"))) {
    return new Response(
      "The MCP endpoint takes an AI client key in an Authorization: Bearer <key> header, not the dashboard session.",
      { status: 401, headers }
    );
  }
  return null;
}

async function transportHandler(ctx: PipelineContext): Promise<Response> {
  const body = await logRpcCall(ctx.request, ctx.requestId);
  // SKX-01: classify the request once (2025 or 2026-07-28 generation) from
  // the body parsed above and the protocol headers.
  const generation = protocolGenerationOf(ctx.request, body);
  // Contract 5 (2026-11 audit): tool handlers that hand the model an
  // absolute link (dashboard, approval page) read this instance's origin.
  return runWithRequestOrigin(publicOrigin(ctx.request), () =>
    runWithProtocolGeneration(generation, () => serveTransport(ctx, body))
  );
}

async function serveTransport(ctx: PipelineContext, body: unknown): Promise<Response> {
  // PRO-02: mcp-handler 2.x serves every request it receives — it no longer
  // inspects the pathname (1.x answered only `<basePath>/mcp` and 404'd the
  // rest). Only `/api/mcp` is the MCP endpoint, so every other value of the
  // dynamic `[transport]` segment keeps the 1.x answer: 404 "Not found"
  // (text/plain), after the same auth / rate-limit steps as before. This
  // includes the retired HTTP+SSE paths `/api/sse` and `/api/message`.
  if ((await resolveTransportSegment(ctx)) !== MCP_TRANSPORT_SEGMENT) {
    const res = new Response("Not found", { status: 404 });
    res.headers.set("x-request-id", ctx.requestId);
    return res;
  }
  // A-08 (2026-11 audit): the MCP endpoint takes its key from the
  // Authorization header only. A key in the URL (`?token=`) ends up in
  // access logs, proxies and Referer headers; the dashboard cookie is the
  // admin key and belongs to the browser, not to an AI client.
  const keyRefusal = keyTransportRefusal(ctx.request);
  if (keyRefusal) {
    keyRefusal.headers.set("x-request-id", ctx.requestId);
    return keyRefusal;
  }
  // SEC-04 / SEC-06: resolve the caller token's access once per request.
  // A rotated/revoked token is refused outright — on Vercel it can still
  // be present in the env until the next deploy.
  // AGT-04 / AGT-06a: so is a suspended or expired device, and a managed
  // token whose entry is gone (the auth step already refuses them; this is
  // the transport's own check).
  const managed = ctx.tokenManaged === true;
  const access = await resolveTokenAccess(ctx.tokenId, { managed });
  if (access.kind === "revoked") {
    const res = new Response(deviceRefusalMessage(access.reason), {
      status: 401,
    });
    res.headers.set("x-request-id", ctx.requestId);
    return res;
  }
  // Audit 2026-11 (contract 2): remember (throttled, after the response)
  // that an AI client uses the key that also opens the dashboard.
  noteAdminTokenMcpUse(ctx.tokenId);
  // Skills v2 §6: resolve the token's skill tag scope once, and keep it
  // ambient for the whole request (tools getter, tool handlers, prompts,
  // resources and the instructions block all read it).
  let skillScope: string[] | null;
  let callerMeta: CallerMeta;
  try {
    [skillScope, callerMeta] = await Promise.all([
      resolveTokenSkillScope(ctx.tokenId),
      // Kebab House phase 0: the caller's bound profile (my_context) and
      // device label (usage counters), resolved once per request.
      resolveCallerMeta(ctx.tokenId, { managed }),
    ]);
  } catch (err) {
    // Fail closed: settings that cannot be read are never replaced by
    // partial ones (no profile rules, folders or account limits) — 503,
    // like the auth step for an unreadable entry.
    if (!(err instanceof CallerMetaUnavailableError)) throw err;
    console.error(`[Doggybrain] caller settings unreadable for ${ctx.tokenId}: ${err.message}`);
    const res = callerMetaUnavailableResponse();
    res.headers.set("x-request-id", ctx.requestId);
    return res;
  }
  // AGT-06b: once the level is known, an `assist` device is rate limited
  // per request even when the instance's limiter is off.
  if (callerMeta.access === "assist") {
    // Loaded on demand: only an `assist` request needs the limiter here.
    const { enforceAssistRateLimit, jsonRpcMessageCountOf } =
      await import("@/core/pipeline/rate-limit-step");
    const limited = await enforceAssistRateLimit(ctx.tokenId, jsonRpcMessageCountOf(body));
    if (limited) {
      limited.headers.set("x-request-id", ctx.requestId);
      return limited;
    }
  }
  // AI clients (2026-11): which client calls (clientInfo, else User-Agent),
  // kept on the caller meta for the audit and remembered per key after the
  // response (src/core/client-seen.ts).
  const keyId = callerMeta.deviceId ?? ctx.tokenId ?? null;
  const client = identifyRequestClient(keyId, ctx.request.headers, body);
  noteClientRequest({ keyId, client, toolCalls: toolCallCount(body) });
  return runWithCallerMeta({ ...callerMeta, client }, () =>
    runWithSkillScope(skillScope, async () => {
      const mcpHandler = await buildHandler(ctx.tokenId, ctx.tenantId, ctx.requestId, access);
      const response = await mcpHandler(ctx.request);
      response.headers.set("x-request-id", ctx.requestId);
      return response;
    })
  );
}

const pipeline = composeRequestPipeline(
  [
    rehydrateStep,
    firstRunGateStep,
    authStep("mcp"),
    // Every message of a JSON-RPC batch counts against the limit.
    rateLimitStep({ scope: "mcp", keyFrom: "token", countJsonRpcBatch: true }),
    hydrateCredentialsStep,
  ],
  transportHandler
);

export { pipeline as GET, pipeline as POST, pipeline as DELETE };

// Vercel Pro lambdas default to 10s, max 300s. Some tools (linkedin_feed,
// web_extract on heavy pages, web_agent) routinely need >30s because they
// boot a remote Stagehand session, navigate, scroll, and run an LLM extract
// over the result. 90s gives those tools comfortable headroom while still
// failing fast for genuinely stuck handlers (the in-process
// KEBAB_TOOL_TIMEOUT cap should fire before this hard ceiling).
// Hobby plans cap at 60s — this declaration is silently clamped there.
export const maxDuration = 90;
