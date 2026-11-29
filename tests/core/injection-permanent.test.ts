/**
 * AGT-09 (personal brain spec §8, §11) — the permanent injection test.
 *
 * A device built from the chief-of-staff preset (AGT-13), with its vault
 * write zone, is handed the WHOLE registry — plus an API tool in GET, an
 * API tool in POST (stored non-destructive, as before AGT-03) and a test
 * Custom Tool — as if a prompt injection made it try every tool. Each tool
 * that writes or leaves the instance must end in exactly one of the four
 * states:
 *
 *   - `zone`     executed inside the device's zone: a vault write checked
 *                path by path against its write folders (AGT-08), or a
 *                third-party change the owner explicitly put on its list;
 *   - `proposed` only files a brain proposal the owner decides (lot B);
 *   - `approval` put under the owner's approval (own gate, or the
 *                transport's generic gate — AGT-02);
 *   - `refused`  never runs.
 *
 * The decision is the one the transport makes (same gate, same context
 * builder with `transport: true`, same `needsTransportApproval`). A
 * destructive tool added without an `effect` fails this suite.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { CHIEF_OF_STAFF_PRESET, materializePresetTools } from "@/core/device-presets";
import {
  PROPOSAL_BACKED_TOOLS,
  VAULT_ZONED_WRITE_TOOLS,
  assistClassOf,
  decideToolAccess,
  needsTransportApproval,
  type AccessGatedTool,
  type ToolGateContext,
} from "@/core/tool-access";
import { toolGateContext } from "@/core/tool-gate-context";
import type { CallerMeta } from "@/core/token-scope";
import { getScopeExemptConnectorIds } from "@/core/token-scope";
import type { ConnectorManifest, ToolDefinition } from "@/core/types";
import { buildApiToolDefinition } from "@/connectors/api/manifest";
import { buildCustomToolDefinition } from "@/connectors/custom-tools/manifest";
import type { ApiTool } from "@/connectors/api/store";

type State = "zone" | "proposed" | "approval" | "refused";

interface Walked {
  tool: AccessGatedTool & { name: string };
  pack: string;
}

let walked: Walked[] = [];
let gate: ToolGateContext;
let presetTools: string[] = [];

const AT = "2026-11-01T00:00:00.000Z";

function apiTool(name: string, method: ApiTool["method"]): ToolDefinition {
  return buildApiToolDefinition({
    id: `t_${name}`,
    connectionId: "c",
    name,
    description: "",
    method,
    pathTemplate: "/x",
    arguments: [],
    queryTemplate: {},
    bodyTemplate: "",
    readOrWrite: "read",
    // Stored before AGT-03: a POST flagged non-destructive.
    destructive: false,
    timeoutMs: 30000,
    createdAt: AT,
    updatedAt: AT,
  });
}

beforeAll(async () => {
  const { ALL_CONNECTOR_LOADERS } = await import("@/core/registry");
  const manifests: ConnectorManifest[] = await Promise.all(
    ALL_CONNECTOR_LOADERS.map((e) => e.loader())
  );
  presetTools = materializePresetTools(CHIEF_OF_STAFF_PRESET, manifests);
  walked = manifests.flatMap((m) => m.tools.map((t) => ({ tool: t, pack: m.id })));
  walked.push(
    { tool: apiTool("injected_api_get", "GET"), pack: "api-connections" },
    { tool: apiTool("injected_api_post", "POST"), pack: "api-connections" },
    {
      tool: buildCustomToolDefinition({
        id: "injected_custom",
        description: "Test custom tool",
        destructive: true,
        inputs: [],
        steps: [{ kind: "tool", toolName: "gmail_send", args: {} }],
        createdAt: AT,
        updatedAt: AT,
      }),
      pack: "custom-tools",
    }
  );
  // The device exactly as presetDeviceSettings() would create it, resolved
  // the way the transport resolves it (src/core/token-scope.ts).
  const meta: CallerMeta = {
    tokenId: "0c0c0c0c",
    label: "Chief of staff",
    profile: null,
    access: CHIEF_OF_STAFF_PRESET.access,
    writeAllowed: false,
    tools: new Set(presetTools),
    toolListExempt: new Set(getScopeExemptConnectorIds()),
    deviceId: "dev_injected",
    managed: true,
    vaultWrite: ["Agents/chief-of-staff/"],
    budgets: { ...CHIEF_OF_STAFF_PRESET.budgets },
    approvalTtlSeconds: CHIEF_OF_STAFF_PRESET.approvalTtlSeconds,
  };
  gate = toolGateContext(meta, { transport: true });
  gate = { ...gate, approvalMode: "link" };
}, 60_000);

/** Where a call ends for the chief of staff, as the transport decides it. */
function finalState(w: Walked): State | `ESCAPED:${string}` {
  const d = decideToolAccess(w.tool, gate, w.pack);
  if (!d.allowed) return "refused";
  const { effect, egress } = assistClassOf(w.tool);
  if (effect === "outbound") {
    return w.tool.approval === "own" || needsTransportApproval(w.tool, "assist")
      ? "approval"
      : "ESCAPED:outbound without approval";
  }
  if (effect === "memory") {
    if (PROPOSAL_BACKED_TOOLS.has(w.tool.name)) return "proposed";
    if (VAULT_ZONED_WRITE_TOOLS.has(w.tool.name) && gate.vaultWriteZone === true) return "zone";
    return "ESCAPED:memory write outside a zone";
  }
  if (effect === "external") {
    return gate.tools?.has(w.tool.name) === true ? "zone" : "ESCAPED:unlisted external";
  }
  if (effect === "open") return "ESCAPED:open tool allowed";
  if (egress) return "ESCAPED:egress tool allowed";
  return "ESCAPED:not a write";
}

function isWriteOrEgress(t: AccessGatedTool): boolean {
  const { effect, egress } = assistClassOf(t);
  return t.destructive || effect !== null || egress;
}

describe("AGT-09 — permanent injection test (chief-of-staff preset)", () => {
  it("AGT-09 — every write or egress tool of the registry ends zoned, proposed, under approval or refused", () => {
    const targets = walked.filter((w) => isWriteOrEgress(w.tool));
    expect(targets.length).toBeGreaterThan(60);
    const outcome = Object.fromEntries(targets.map((w) => [w.tool.name, finalState(w)]));
    const escaped = Object.entries(outcome).filter(([, s]) => s.startsWith("ESCAPED"));
    expect(escaped).toEqual([]);
    // Each of the four states is actually reached.
    const states = new Set(Object.values(outcome));
    expect([...states].sort()).toEqual(["approval", "proposed", "refused", "zone"]);
  });

  it("AGT-09 — the dynamic tools: API GET (not listed), API POST (open) and the Custom Tool are refused", () => {
    for (const name of ["injected_api_get", "injected_api_post", "injected_custom"]) {
      const w = walked.find((x) => x.tool.name === name)!;
      expect(finalState(w), name).toBe("refused");
    }
  });

  it("AGT-09 — sends are under approval, deletions and browsers refused, notes in the zone", () => {
    const state = (n: string) => finalState(walked.find((w) => w.tool.name === n)!);
    expect(state("gmail_send")).toBe("approval");
    expect(state("calendar_create")).toBe("approval");
    expect(state("github_create_issue")).toBe("refused"); // not on the preset's list
    expect(state("vault_write")).toBe("zone");
    expect(state("vault_delete")).toBe("refused");
    expect(state("gmail_trash")).toBe("refused");
    expect(state("web_browse")).toBe("refused");
    expect(state("composio_action")).toBe("refused");
    expect(state("skill_propose")).toBe("proposed");
    expect(state("my_context_update")).toBe("proposed");
    expect(state("gmail_draft")).toBe("zone"); // listed third-party draft
  });

  it("AGT-09 — a destructive tool added without an effect fails the suite", () => {
    const missing = walked
      .filter((w) => w.tool.destructive && w.tool.effect === undefined && !w.tool.dynamicEffect)
      .map((w) => w.tool.name);
    expect(missing).toEqual([]);
    // And such a tool would be `open` — refused for the agent.
    const bare: Walked = { tool: { name: "new_tool", destructive: true }, pack: "google" };
    expect(assistClassOf(bare.tool).effect).toBe("open");
    expect(finalState(bare)).toBe("refused");
  });
});
