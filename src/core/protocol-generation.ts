/**
 * SKX-01 — which MCP protocol generation the current request speaks.
 *
 * `/api/mcp` serves two generations from one URL (ADR 0005): the 2025 one
 * (`initialize` handshake) and the 2026-07-28 one (per-request `_meta`
 * envelope, `server/discover`). Some things exist only in the newer one —
 * protocol extensions such as `io.modelcontextprotocol/skills` — and must
 * not leak into a 2025 `initialize` result.
 *
 * The transport classifies each request once, with the SDK's own
 * classifier (the one `mcp-handler` routes with, so both always agree),
 * and keeps the answer ambient for the request: the server initializer
 * and the resource providers read it.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { classifyInboundRequest } from "@modelcontextprotocol/server";

export type ProtocolGeneration = "2025" | "2026";

/**
 * Classify an inbound MCP request. `body` is the parsed JSON body
 * (`undefined` when there is none or it is not JSON). Anything that is not
 * a valid 2026-07-28 request — 2025 traffic, GET / DELETE, a request the
 * SDK will reject — is "2025": nothing generation-specific is declared for
 * it.
 */
export function protocolGenerationOf(request: Request, body: unknown): ProtocolGeneration {
  const header = (name: string) => request.headers.get(name) ?? undefined;
  const protocolVersionHeader = header("mcp-protocol-version");
  const mcpMethodHeader = header("mcp-method");
  const mcpNameHeader = header("mcp-name");
  const outcome = classifyInboundRequest({
    httpMethod: request.method,
    ...(protocolVersionHeader !== undefined ? { protocolVersionHeader } : {}),
    ...(mcpMethodHeader !== undefined ? { mcpMethodHeader } : {}),
    ...(mcpNameHeader !== undefined ? { mcpNameHeader } : {}),
    ...(body !== undefined ? { body } : {}),
  });
  // "modern" is the routing outcome for any request carrying an envelope;
  // its claimed revision decides the generation.
  return outcome.kind === "modern" && outcome.classification.era === "modern" ? "2026" : "2025";
}

const generationStore = new AsyncLocalStorage<ProtocolGeneration>();

/** Run `fn` with the request's protocol generation ambient. */
export function runWithProtocolGeneration<T>(generation: ProtocolGeneration, fn: () => T): T {
  return generationStore.run(generation, fn);
}

/** The current request's generation. Outside an MCP request: "2025". */
export function getProtocolGeneration(): ProtocolGeneration {
  return generationStore.getStore() ?? "2025";
}
