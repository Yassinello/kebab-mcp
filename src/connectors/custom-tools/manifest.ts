import { z } from "zod";
import type { ConnectorManifest, ToolDefinition, ToolResult } from "@/core/types";
import { listCustomToolsSync, primeCustomToolsCache } from "./store";
import { CALLABLE_FROM_CUSTOM_TOOLS, runCustomTool } from "./runner";
import type { CustomTool, CustomToolInput } from "./types";
import { toMsg } from "@/core/error-utils";
import { getEnabledPacksLazy } from "@/core/registry";
import { TenantCache } from "@/core/tenant-cache";
import { assistClassOf } from "@/core/tool-access";

/**
 * Custom Tools connector — always-on. Tools array is computed fresh on
 * every access so tools added through the dashboard appear without a
 * process restart, mirroring skills + api-connections.
 *
 * `core: false` keeps the connector visible in `/config → Connectors`
 * (operators want to see "you have N composed tools" and toggle it like
 * any other), and `requiredEnvVars: []` means no credentials are needed
 * — the runner reuses whatever the underlying step tools require.
 */

function buildSchema(tool: CustomTool): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const input of tool.inputs) {
    let field: z.ZodTypeAny;
    switch (input.type) {
      case "number":
        field = z.number();
        break;
      case "boolean":
        field = z.boolean();
        break;
      case "enum":
        field = z.enum(input.values as [string, ...string[]]);
        break;
      case "string":
      default:
        field = z.string();
        break;
    }
    field = field.describe(input.description || input.name);
    if (!input.required) field = field.optional();
    shape[input.name] = field;
  }
  return shape;
}

const CUSTOM_TOOLS_ID = "custom-tools";

/**
 * AGT-03 — per tenant, what each tool a step may call is for an `assist`
 * device: a read (plain or egress) or a write. Rebuilt by `refresh()` from
 * the enabled connectors, so it follows the live registry rather than the
 * `destructive` flag frozen in a stored Custom Tool. Never built (cold) =
 * unknown: a Custom Tool with tool steps is then `open` (fail closed).
 */
const _stepFacts = new TenantCache<Map<string, "read" | "write">>();

async function primeStepFacts(): Promise<void> {
  try {
    const facts = new Map<string, "read" | "write">();
    for (const p of await getEnabledPacksLazy()) {
      // Custom Tools calling Custom Tools are resolved from the store below.
      if (p.manifest.id === CUSTOM_TOOLS_ID) continue;
      if (!CALLABLE_FROM_CUSTOM_TOOLS.has(p.manifest.id)) continue;
      // A callable connector with dynamic tools (API connections) reads its
      // own cache: prime it first so its tools are classified on a cold start.
      if (p.manifest.refresh) await p.manifest.refresh();
      for (const t of p.manifest.tools) {
        facts.set(t.name, assistClassOf(t).effect === null ? "read" : "write");
      }
    }
    _stepFacts.set(facts);
  } catch (err) {
    // Keep the previous snapshot; none at all = every tool step is unknown.
    console.error(`[Doggybrain] custom tools step classification failed: ${toMsg(err)}`);
  }
}

/** Test-only — drop the step classification so tests don't leak state. */
export function _resetCustomToolStepFactsForTests(): void {
  _stepFacts.clear();
}

/**
 * AGT-03 — true when a step of the tool calls something that is not a read
 * for an `assist` device, or something that cannot be classified. Nested
 * Custom Tools are followed; a cycle counts as a write.
 */
function hasWriteStep(tool: CustomTool, seen: ReadonlySet<string>): boolean {
  const facts = _stepFacts.get();
  for (const step of tool.steps) {
    if (step.kind !== "tool") continue;
    const nested = listCustomToolsSync().find((t) => t.id === step.toolName);
    if (nested) {
      if (seen.has(nested.id) || nested.destructive) return true;
      if (hasWriteStep(nested, new Set([...seen, nested.id]))) return true;
      continue;
    }
    if (facts?.get(step.toolName) !== "read") return true;
  }
  return false;
}

export function buildCustomToolDefinition(tool: CustomTool): ToolDefinition {
  // AGT-03: for an `assist` device a Custom Tool is `open` when it is
  // destructive or when any of its steps is; otherwise a read that leaves
  // the instance. Derived here, each time the manifest is built — the stored
  // tool is not rewritten, and the other access levels keep reading
  // `destructive` only. Whatever this says, the runner sends every step back
  // through the access gate with the caller's context.
  const open = tool.destructive || hasWriteStep(tool, new Set([tool.id]));
  return {
    name: tool.id,
    description: tool.description || `Custom Tool — ${tool.id}`,
    // HI-03 — `tool.destructive` is the AGGREGATED flag, force-set true
    // at write time when any composed step calls a destructive tool. The
    // author can still opt-IN to destructive without composing destructive
    // steps; they just can't opt-OUT when the composition demands it.
    destructive: tool.destructive,
    dynamicEffect: open ? "open" : "read",
    ...(open ? {} : { egress: true }),
    schema: buildSchema(tool),
    handler: async (params): Promise<ToolResult> => {
      try {
        const result = await runCustomTool(tool, params ?? {});
        if (!result.ok) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `[custom-tool-error] ${result.error ?? "unknown error"}`,
              },
            ],
          };
        }
        return {
          content: [{ type: "text", text: result.result }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `[custom-tool-crash] ${toMsg(err)}`,
            },
          ],
        };
      }
    },
  };
}

export const customToolsConnector: ConnectorManifest = {
  id: CUSTOM_TOOLS_ID,
  label: "Custom Tools",
  core: false,
  description:
    "User-defined tools composed from existing Doggybrain tools via a declarative JSON spec. Build them in /config → Custom Tools.",
  requiredEnvVars: [],
  get tools(): ToolDefinition[] {
    try {
      return listCustomToolsSync().map((t) => buildCustomToolDefinition(t));
    } catch {
      return [];
    }
  },
  refresh: async () => {
    await primeCustomToolsCache();
    await primeStepFacts();
  },
  diagnose: async () => {
    try {
      await primeCustomToolsCache();
      const tools = listCustomToolsSync();
      return {
        ok: true,
        message:
          tools.length === 0
            ? "Custom Tools pack active — 0 tools defined yet"
            : `Custom Tools pack active — ${tools.length} tool(s)`,
      };
    } catch (err) {
      return { ok: false, message: toMsg(err) };
    }
  },
};

// Re-export the input type so the dashboard tab can typecheck without
// reaching into types.ts itself.
export type { CustomToolInput };
