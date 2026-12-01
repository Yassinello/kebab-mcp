/**
 * A-04 (2026-11 audit) — one right per channel, derived from the access
 * gate.
 *
 * A connector reaches a caller through its tools AND through other
 * channels: MCP resources (`vault://`, `skill://`), prompts, protocol
 * extensions, its part of the server instructions, and HTTP endpoints that
 * serve the same content (`/api/skills/bundle`, `/api/projections/*`).
 * Before, a profile rule only cut the tools: a profile that blocked
 * `vault_read` still read every note through `vault://`.
 *
 * Rule: a channel is open to a caller only when the gate
 * (`decideToolAccess`, the same function as `tools/list` and `tools/call`)
 * lets it call EVERY tool the connector names for that channel
 * (`ConnectorManifest.channelGates`), directly:
 *   - a tool the gate refuses (blocked by the profile, not on its tool
 *     list, above its mode) closes the channel;
 *   - a tool under the owner's approval closes it too: a resource read or a
 *     prompt has no approval step, so it cannot carry one;
 *   - a tool turned off on the instance closes it;
 *   - a tool the connector does not offer closes it (fail closed).
 *
 * Read zones still apply inside an open channel: the `vault://` provider
 * reads through the caller's scoped vault (src/connectors/vault/lib/scoped.ts).
 *
 * Pure module: the caller resolves the gate context and the turned-off
 * tools once per request.
 */
import { decideToolAccess, type ToolGateContext } from "./tool-access";
import type { ConnectorChannel, ConnectorManifest, ToolDefinition } from "./types";

/** The slice of a manifest the channel gate reads. */
export type ChannelGatedManifest = Pick<ConnectorManifest, "id" | "channelGates"> & {
  readonly tools: readonly Pick<
    ToolDefinition,
    | "name"
    | "destructive"
    | "memoryWrite"
    | "adminOnly"
    | "effect"
    | "egress"
    | "approval"
    | "dynamicEffect"
  >[];
};

/** Why a channel is closed (for logs and refusals), or null when open. */
export function channelRefusal(
  manifest: ChannelGatedManifest,
  channel: ConnectorChannel,
  gate: ToolGateContext,
  disabled: ReadonlySet<string> = new Set()
): string | null {
  const names = manifest.channelGates?.[channel];
  if (!names || names.length === 0) return null;
  // Read the tools once: some manifests compute them on access.
  const tools = manifest.tools;
  for (const name of names) {
    const tool = tools.find((t) => t.name === name);
    if (!tool) return `${name} is not offered`;
    if (disabled.has(name)) return `${name} is turned off`;
    const decision = decideToolAccess(tool, gate, manifest.id);
    if (!decision.allowed) return `${name} is not allowed for this client (${decision.reason})`;
    if (decision.approval) return `${name} needs the owner's approval for this client`;
  }
  return null;
}

/** Whether the caller may use `channel` of this connector. */
export function isChannelAllowed(
  manifest: ChannelGatedManifest,
  channel: ConnectorChannel,
  gate: ToolGateContext,
  disabled: ReadonlySet<string> = new Set()
): boolean {
  return channelRefusal(manifest, channel, gate, disabled) === null;
}
