/**
 * AGT-01 (personal brain spec §7.1) — what every tool declares.
 *
 * The access gate decides what an unattended agent (`assist`) may call from
 * three declarations: `effect`, `egress`, `approval`. This contract pins
 * them for the whole static registry:
 *   - every `destructive: true` tool declares an `effect`, no other tool does;
 *   - `memoryWrite` is exactly `effect === "memory"`;
 *   - the effect of each destructive tool is the one of the spec table (an
 *     explicit map, so reclassifying a tool is a visible diff here);
 *   - the tools that load a model-chosen URL or spend a paid quota are
 *     `egress`, and only those;
 *   - `approval: "own"` is only declared by tools that wrap themselves in
 *     the out-of-band approval gate.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ConnectorManifest, ToolDefinition, ToolEffect } from "@/core/types";

/**
 * Spec §7.1 — the 43 destructive tools of the default registry, plus
 * `skill_propose` (lot B, PRP-03: a memory tool that only proposes), and
 * `memory_remember` / `memory_forget` (lot C, MEM-02 / MEM-04).
 */
const EXPECTED_EFFECT: Record<string, ToolEffect> = {
  // memory — writes or replaces a part of the brain; never deletes.
  my_context_update: "memory",
  skill_template_install: "memory",
  skill_propose: "memory",
  memory_remember: "memory",
  vault_write: "memory",
  vault_append: "memory",
  vault_move: "memory",
  save_article: "memory",
  // outbound — reaches another person, or changes what others see.
  gmail_send: "outbound",
  gmail_reply: "outbound",
  google_chat_send_message: "outbound",
  slack_send: "outbound",
  slack_send_dm: "outbound",
  linkedin_send_connection: "outbound",
  linkedin_send_message: "outbound",
  linkedin_send_inmail: "outbound",
  linkedin_engage: "outbound",
  linkedin_reply: "outbound",
  linkedin_react_post: "outbound",
  linkedin_comment_post: "outbound",
  linkedin_create_post: "outbound",
  linkedin_cancel_invitation: "outbound",
  whatsapp_send_message: "outbound",
  calendar_create: "outbound",
  calendar_update: "outbound",
  calendar_delete: "outbound",
  calendar_rsvp: "outbound",
  github_create_issue: "outbound",
  github_update_issue: "outbound",
  github_add_comment: "outbound",
  linear_create_issue: "outbound",
  linear_update_issue: "outbound",
  // external — changes a third-party workspace without notifying anyone.
  gmail_draft: "external",
  gmail_label: "external",
  notion_create: "external",
  notion_update: "external",
  airtable_create_record: "external",
  airtable_update_record: "external",
  // open — unbounded or irreversible.
  gmail_trash: "open",
  vault_delete: "open",
  web_act: "open",
  web_agent: "open",
  composio_action: "open",
  apify_run_actor: "open",
  mcp_cache_evict: "open",
  memory_forget: "open",
};

/** Opt-in tool (KEBAB_MCP_BACKUP_TOOLS=1), listed in the spec table too. */
const OPT_IN_EFFECT: Record<string, ToolEffect> = { mcp_backup_import: "open" };

/** Tools that wrap themselves in the approval gate (spec §7.3). */
const OWN_APPROVAL = [
  "gmail_send",
  "gmail_reply",
  "google_chat_send_message",
  "slack_send",
  "slack_send_dm",
  "linkedin_send_connection",
  "linkedin_send_message",
  "linkedin_send_inmail",
  "linkedin_engage",
  "linkedin_reply",
  "linkedin_react_post",
  "linkedin_comment_post",
  "linkedin_create_post",
  "linkedin_cancel_invitation",
  "whatsapp_send_message",
].sort();

/** Tools that load a model-chosen URL or spend a paid quota (spec §7.1). */
const EXPECTED_EGRESS = [
  // browser (Browserbase sessions, model-chosen URL)
  "web_browse",
  "web_extract",
  "web_observe",
  "extract_links",
  "linkedin_feed",
  "web_act",
  "web_agent",
  // article readers
  "read_paywalled",
  "save_article",
  // Apify (paid actors, documentation fetch)
  "apify_linkedin_profile",
  "apify_linkedin_company",
  "apify_linkedin_profile_posts",
  "apify_linkedin_company_posts",
  "apify_linkedin_post",
  "apify_linkedin_company_insights",
  "apify_search_actors",
  "apify_run_actor",
  "apify_search_docs",
  "apify_fetch_doc",
  // Unipile
  "linkedin_get_profile",
].sort();

let manifests: ConnectorManifest[] = [];
let tools: (ToolDefinition & { pack: string })[] = [];

beforeAll(async () => {
  const { ALL_CONNECTOR_LOADERS } = await import("@/core/registry");
  manifests = await Promise.all(ALL_CONNECTOR_LOADERS.map((e) => e.loader()));
  tools = manifests.flatMap((m) => m.tools.map((t) => ({ ...t, pack: m.id })));
}, 60_000);

describe("AGT-01 — tool effects (contract)", () => {
  it("AGT-01 — every destructive tool declares an effect, no other tool does", () => {
    const missing = tools.filter((t) => t.destructive && t.effect === undefined).map((t) => t.name);
    const extra = tools.filter((t) => !t.destructive && t.effect !== undefined).map((t) => t.name);
    expect(missing, "destructive tools without an effect").toEqual([]);
    expect(extra, "non-destructive tools with an effect").toEqual([]);
  });

  it("AGT-01 — memoryWrite is exactly effect === 'memory'", () => {
    for (const t of tools) {
      expect(t.memoryWrite === true, t.name).toBe(t.effect === "memory");
    }
  });

  it("AGT-01 / PRP-03 / MEM-02 / MEM-04 — the 46 destructive tools have the effect of the spec table", () => {
    const actual = Object.fromEntries(
      tools.filter((t) => t.destructive).map((t) => [t.name, t.effect])
    );
    expect(Object.keys(EXPECTED_EFFECT)).toHaveLength(46);
    expect(actual).toEqual(EXPECTED_EFFECT);
  });

  it("AGT-01 — the opt-in backup import tool is open", async () => {
    vi.stubEnv("KEBAB_MCP_BACKUP_TOOLS", "1");
    vi.resetModules();
    const { adminConnector } = await import("@/connectors/admin/manifest");
    for (const [name, effect] of Object.entries(OPT_IN_EFFECT)) {
      const tool = adminConnector.tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.destructive).toBe(true);
      expect(tool!.effect).toBe(effect);
      expect(tool!.adminOnly).toBe(true);
    }
  });

  it("AGT-01 — egress is declared by the URL-loading and paid-quota tools, and only them", () => {
    const actual = tools
      .filter((t) => t.egress === true)
      .map((t) => t.name)
      .sort();
    expect(actual).toEqual(EXPECTED_EGRESS);
  });

  it("AGT-01 — the paywall reader that needs the browser connector is egress too", () => {
    // Only registered when the browser connector is configured; checked in
    // the manifest source so the test does not depend on the environment.
    const src = readFileSync(resolve(process.cwd(), "src/connectors/paywall/manifest.ts"), "utf-8");
    const block = src.slice(src.indexOf('name: "read_paywalled_hard"'));
    expect(block.slice(0, block.indexOf("})"))).toMatch(/egress: true/);
  });

  it("AGT-01 — approval 'own' is declared exactly by the self-gated send tools", () => {
    const actual = tools
      .filter((t) => t.approval === "own")
      .map((t) => t.name)
      .sort();
    expect(actual).toEqual(OWN_APPROVAL);
    for (const t of tools.filter((x) => x.approval === "own")) {
      expect(t.effect, t.name).toBe("outbound");
      // A self-gated tool takes the approved preview back.
      expect(Object.keys(t.schema), t.name).toContain("preview_id");
    }
  });

  it("AGT-01 — no static tool carries a dynamic effect", () => {
    expect(tools.filter((t) => t.dynamicEffect !== undefined).map((t) => t.name)).toEqual([]);
  });
});
