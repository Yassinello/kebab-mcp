/**
 * AGT-02 (personal brain spec §7.3) — contract on the whole static
 * registry: every `outbound` tool is under approval for an `assist` device,
 * either by its own gate (`approval: "own"`) or by the transport's generic
 * gate. None reaches another person directly. For the other levels the
 * transport gate never applies (they execute as before).
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { ConnectorManifest, ToolDefinition } from "@/core/types";
import {
  assistClassOf,
  decideToolAccess,
  needsTransportApproval,
  type ToolGateContext,
} from "@/core/tool-access";

let tools: (ToolDefinition & { pack: string })[] = [];

beforeAll(async () => {
  const { ALL_CONNECTOR_LOADERS } = await import("@/core/registry");
  const manifests: ConnectorManifest[] = await Promise.all(
    ALL_CONNECTOR_LOADERS.map((e) => e.loader())
  );
  tools = manifests.flatMap((m) => m.tools.map((t) => ({ ...t, pack: m.id })));
}, 60_000);

const transport: ToolGateContext = {
  access: "assist",
  tools: null,
  approvalMode: "link",
  transportApproval: true,
};

describe("AGT-02 — every outbound tool is under approval (contract)", () => {
  it("AGT-02 — each outbound tool is approval 'own' or covered by the transport gate", () => {
    const outbound = tools.filter((t) => assistClassOf(t).effect === "outbound");
    expect(outbound.length).toBeGreaterThanOrEqual(24);
    const uncovered = outbound
      .filter((t) => t.approval !== "own" && !needsTransportApproval(t, "assist"))
      .map((t) => t.name);
    expect(uncovered).toEqual([]);
    // And the transport only allows them under one of the two gates.
    for (const t of outbound) {
      expect(decideToolAccess(t, transport, t.pack).allowed, t.name).toBe(true);
      expect(t.approval === "own" || needsTransportApproval(t, "assist"), t.name).toBe(true);
    }
  });

  it("AGT-02 — the transport-gated tools are the calendar, GitHub and Linear writes", () => {
    const gated = tools
      .filter((t) => needsTransportApproval(t, "assist"))
      .map((t) => t.name)
      .sort();
    expect(gated).toEqual(
      [
        "calendar_create",
        "calendar_update",
        "calendar_delete",
        "calendar_rsvp",
        "github_create_issue",
        "github_update_issue",
        "github_add_comment",
        "linear_create_issue",
        "linear_update_issue",
      ].sort()
    );
  });

  it("AGT-02 — never for read, memory or full; never in confirm mode; never outside the transport", () => {
    for (const t of tools) {
      for (const level of ["read", "memory", "full"] as const) {
        expect(needsTransportApproval(t, level), `${t.name}:${level}`).toBe(false);
      }
      if (needsTransportApproval(t, "assist")) {
        expect(
          decideToolAccess(t, { ...transport, approvalMode: "confirm" }, t.pack).allowed,
          t.name
        ).toBe(false);
        // A Custom Tools step has no generic gate: refused there.
        expect(decideToolAccess(t, { ...transport, transportApproval: false }, t.pack)).toEqual({
          allowed: false,
          reason: "assist_outbound",
        });
      }
    }
  });
});
