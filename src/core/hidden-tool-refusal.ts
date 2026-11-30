/**
 * Profiles v3 (docs/specs/profiles-cdc.md §1.4) — the refusal of a tool the
 * access gate hid from this caller.
 *
 * The transport registers only the tools the gate allows for the caller
 * (app/api/[transport]/route.ts), so the SDK answers a `tools/call` for a
 * hidden tool with its generic "Tool X not found" — the client cannot tell a
 * Blocked tool (or one its mode hides) from a typo. This module wraps the
 * server's `tools/call` handler: a call for a tool the registry has but the
 * gate hid gets the gate's own refusal (it names the profile and says why,
 * `accessRefusalText`); every other call — registered tools and truly
 * unknown names — goes to the SDK's handler unchanged.
 */
import type { CallToolResult } from "@modelcontextprotocol/server";

/** A tool the gate hid from this caller: the text of its refusal. */
export interface HiddenToolRefusal {
  /** The refusal the client gets (accessRefusalText). */
  text: string;
  /** Called once per refused call (the audit). */
  onRefused?: (params: Record<string, unknown>) => void;
}

type ToolsCallRequest = { params?: { name?: unknown; arguments?: unknown } };
type StoredHandler = (request: unknown, ctx: unknown) => unknown;

/**
 * The low-level server's handler table, as the SDK (v2) exposes it to its
 * own role classes. Typed structurally: it is not part of the public API,
 * so its absence is tolerated (the SDK's "not found" then stays).
 */
interface LowLevelServer {
  _getRequestHandler?: (method: string) => StoredHandler | undefined;
  removeRequestHandler?: (method: string) => void;
  setRequestHandler: (
    method: "tools/call",
    handler: (request: ToolsCallRequest, ctx: unknown) => unknown
  ) => void;
}

/** The refusal as a tool result (the shape of the transport's other refusals). */
export function hiddenToolResult(text: string): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: text }) }],
    isError: true,
  };
}

/**
 * Wrap `server`'s `tools/call` handler so a call for one of `hidden` answers
 * its refusal. Returns false (and changes nothing) when there is nothing to
 * refuse or the SDK does not expose its handler.
 */
export function refuseHiddenTools(
  server: { server?: unknown },
  hidden: ReadonlyMap<string, HiddenToolRefusal>
): boolean {
  if (hidden.size === 0) return false;
  const low = server.server as LowLevelServer | undefined;
  if (!low || typeof low !== "object") return false;
  const original = low._getRequestHandler?.call(low, "tools/call");
  if (typeof original !== "function" || typeof low.removeRequestHandler !== "function") {
    return false;
  }
  low.removeRequestHandler("tools/call");
  low.setRequestHandler("tools/call", (request, ctx) => {
    const name = request?.params?.name;
    const refusal = typeof name === "string" ? hidden.get(name) : undefined;
    if (!refusal) return original(request, ctx);
    const args = request.params?.arguments;
    refusal.onRefused?.(
      args && typeof args === "object" && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : {}
    );
    return hiddenToolResult(refusal.text);
  });
  return true;
}
