/**
 * Checks an `assist` call goes through AFTER the access gate allowed the
 * tool (personal brain spec §7.2), shared by the transport and each step of
 * a Custom Tool:
 *
 *   - AGT-15 — parameter restrictions inside tools that are otherwise
 *     allowed: `gmail_label` cannot add TRASH or SPAM; `notion_update`
 *     cannot `replace_content` nor `archive`.
 *   - AGT-14 — the browser tools refuse `context_name` (the owner's
 *     persistent, possibly logged-in browser contexts); `linkedin_feed`,
 *     which always runs in the owner's LinkedIn context, is refused; every
 *     egress call counts against the device's daily `egress` budget (fail
 *     closed). The hostnames reached are recorded by src/core/egress.ts.
 *   - AGT-06b — every call of an `external` tool counts against the daily
 *     `external` budget (fail closed).
 *
 * Other levels are unchanged: every function returns `null` for them.
 */
import { assistBudgetLimit, budgetRefusalText, consumeBudget, type BudgetOutcome } from "./budgets";
import type { CallerMeta } from "./token-scope";
import { assistClassOf, type AccessGatedTool } from "./tool-access";

/** Browser tools that take a `context_name` (src/connectors/browser/schemas.ts). */
export const BROWSER_CONTEXT_TOOLS: ReadonlySet<string> = new Set([
  "web_browse",
  "web_extract",
  "web_act",
  "web_observe",
  "web_agent",
  "extract_links",
]);

/** Browser tools that only run in the owner's logged-in context. */
const OWNER_CONTEXT_TOOLS: ReadonlySet<string> = new Set(["linkedin_feed"]);

const GMAIL_FORBIDDEN_ADD = new Set(["TRASH", "SPAM"]);

function labelsOf(v: unknown): string[] {
  if (typeof v !== "string") return [];
  return v
    .split(",")
    .map((l) => l.trim().toUpperCase())
    .filter(Boolean);
}

/**
 * AGT-14 / AGT-15 — why an `assist` device may not call `toolName` with
 * these arguments, or `null`. Pure.
 */
export function assistParameterRefusal(
  toolName: string,
  args: Record<string, unknown> | null | undefined
): string | null {
  const a = args ?? {};
  if (toolName === "gmail_label") {
    const bad = labelsOf(a.add).filter((l) => GMAIL_FORBIDDEN_ADD.has(l));
    if (bad.length > 0) {
      return `Tool "gmail_label" cannot add ${bad.join(" or ")} for a client whose profile is Asks first: it would delete or hide the email. Use gmail_label for other labels; only a client with full access can trash an email.`;
    }
  }
  if (toolName === "notion_update") {
    if (a.replace_content !== undefined) {
      return `Tool "notion_update" cannot replace a page body (replace_content) for a client whose profile is Asks first: it deletes every existing block. Use append_content instead.`;
    }
    if (a.archive === true) {
      return `Tool "notion_update" cannot archive a page for a client whose profile is Asks first. Only a client with full access can.`;
    }
  }
  if (BROWSER_CONTEXT_TOOLS.has(toolName) && a.context_name !== undefined) {
    return `Tool "${toolName}" cannot use context_name for a client whose profile is Asks first: browser contexts hold the owner's sessions. Call it again without context_name (a fresh, anonymous context).`;
  }
  if (OWNER_CONTEXT_TOOLS.has(toolName)) {
    return `Tool "${toolName}" browses in the owner's logged-in context, which a client whose profile is Asks first can never use.`;
  }
  return null;
}

/** Hooks, for tests. */
export interface AssistCallDeps {
  consumeEgress?: (deviceId: string, limit: number) => Promise<BudgetOutcome>;
  consumeExternal?: (deviceId: string, limit: number) => Promise<BudgetOutcome>;
}

/**
 * The refusal text for an `assist` call the gate allowed, or `null` when it
 * may run. Counts one `egress` use for an egress tool, and (AGT-06b) one
 * `external` use for a tool that changes a connected app; a use is spent
 * even if the tool then fails.
 */
export async function assistCallRefusal(
  tool: AccessGatedTool & { name: string },
  args: Record<string, unknown> | null | undefined,
  meta: CallerMeta | null | undefined,
  deps: AssistCallDeps = {}
): Promise<string | null> {
  if (!meta || meta.access !== "assist") return null;
  const param = assistParameterRefusal(tool.name, args);
  if (param) return param;
  const { effect, egress } = assistClassOf(tool);
  const deviceId = meta.deviceId ?? meta.tokenId ?? "unknown";
  if (effect === "external") {
    const limit = assistBudgetLimit(meta.budgets, "external");
    const outcome = await (deps.consumeExternal
      ? deps.consumeExternal(deviceId, limit)
      : consumeBudget({ deviceId, kind: "external", limit }));
    if (!outcome.ok) return budgetRefusalText("external", outcome);
  }
  if (!egress) return null;
  const limit = assistBudgetLimit(meta.budgets, "egress");
  const outcome = await (deps.consumeEgress
    ? deps.consumeEgress(deviceId, limit)
    : consumeBudget({ deviceId, kind: "egress", limit }));
  return outcome.ok ? null : budgetRefusalText("egress", outcome);
}
