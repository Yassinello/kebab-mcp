import { z } from "zod";

/**
 * Core types for Doggybrain framework.
 * These are framework-level types — no instance-specific values.
 */

/** Result shape returned by all tool handlers — index signature for MCP SDK compatibility */
export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
  /** Machine-readable error code from McpToolError — present on error responses only */
  errorCode?: string;
  /**
   * If set, the transport will stream chunks to the client instead of
   * returning the full content at once. When the MCP SDK does not support
   * native streaming tool results, `withLogging` collects chunks into a
   * buffer and sends the full result when the stream ends. This still
   * allows tools to produce data progressively without holding everything
   * in memory.
   */
  stream?: AsyncIterable<string>;
  /**
   * Machine-readable structured output for tools that declare an outputSchema.
   * Populated by the api-connections connector handler when the response body
   * parses as valid JSON and result.truncated is false.
   * Passed through to the MCP client via server.registerTool().
   * Must be a plain JSON object to satisfy the MCP SDK CallToolResult contract.
   */
  structuredContent?: Record<string, unknown>;
}

/**
 * Personal brain spec §7.1 — what a tool that changes things does.
 *   - `memory`:   writes or replaces a part of the user's own brain (profile,
 *                 notes, skills). Never deletes.
 *   - `outbound`: reaches another person, or changes what others see and
 *                 receive (messages, invitations, issues, comments).
 *   - `external`: changes a third-party workspace without notifying anyone
 *                 (a draft, a label, a Notion page, an Airtable record).
 *   - `open`:     unbounded or irreversible (delete, browser actions, any
 *                 generic action runner). When in doubt, a tool is `open`.
 */
export type ToolEffect = "memory" | "outbound" | "external" | "open";

/** Single tool definition — the unit of functionality.
 *
 * Stored heterogeneously inside `ConnectorManifest.tools` so its handler takes
 * `Record<string, unknown>` and the schema is `z.ZodRawShape`. Tool authors
 * who want compile-time-typed `args` should reach for the generic
 * `defineTool()` helper below, which infers the exact args type from the
 * schema literal and widens back to this storage shape.
 */
export interface ToolDefinition {
  /** MCP tool name (e.g., "gmail_inbox") */
  name: string;
  /**
   * Human-readable display title (MCP `title` + `annotations.title`).
   * Optional — when omitted the transport derives one from `name`
   * ("vault_read" → "Vault read"). See `src/core/tool-annotations.ts`.
   */
  title?: string;
  /** MCP tool description shown to the LLM */
  description: string;
  /** Zod schema for input validation (shape passed to `z.object(...)`) */
  schema: z.ZodRawShape;
  /** Handler function */
  handler: (args: Record<string, unknown>) => Promise<ToolResult>;
  /**
   * Optional JSON Schema for the tool's structured output.
   * When present, the MCP transport registers the tool with an
   * `outputSchema` so the client receives `structuredContent` alongside
   * `content[]`. Only applies to custom API tools (api-connections connector).
   */
  outputSchema?: Record<string, unknown>;
  /**
   * TRU-01 — MCP `openWorldHint`. `true` when the tool interacts with an
   * open world of external entities (a third-party API, the web, someone's
   * inbox); `false` when its domain is closed (the user's own vault,
   * skills, profile, server-local state). Optional — when omitted the
   * transport defaults to `false` for local connectors and `true` for
   * every other connector. See `src/core/tool-annotations.ts`.
   */
  openWorld?: boolean;
  /**
   * Kebab House phase 3 (APP-02): tool `_meta`, e.g. the MCP Apps view
   * that renders its result (`ui.resourceUri`).
   */
  meta?: Record<string, unknown>;
  /**
   * Kebab House phase 1 (TRU-02): the tool returns content written by third
   * parties; its text output is framed as untrusted. Most tools are listed in
   * src/core/untrusted-content.ts instead.
   */
  externalContent?: boolean;
  /** Short one-line summary (optional, for docs/dashboard) */
  summary?: string;
  /** Usage example (optional, for docs/dashboard) */
  example?: string;
  /** Deprecation notice — if set, tool is marked deprecated in dashboard + MCP description */
  deprecated?: string;
  /**
   * Write-side-effect flag. REQUIRED — every tool must declare its intent
   * explicitly. When true, the sandbox and dashboard require confirmation
   * before invoking. When false, the tool is read-only / side-effect-free.
   * No name-based regex is used; tool authors opt in explicitly.
   *
   * Policy (as of v0.5):
   * - `true` when the tool MUTATES external state — creates, updates,
   *   deletes, sends messages, posts comments, moves files, etc.
   * - `false` when the tool reads / queries without modifying anything.
   *
   * NOT covered by this flag (future work, see TECH-IMPROVEMENTS report):
   * - Paid APIs that cost money per call but don't mutate state (e.g.
   *   Apify scrapers, Browserbase sessions). These are currently
   *   `destructive: false`. A separate `paid: boolean` or `cost: "free" |
   *   "paid"` flag is tracked for v0.6+.
   * - Rate-limited APIs where the risk is quota exhaustion rather than
   *   mutation — same bucket, same future work.
   */
  destructive: boolean;
  /**
   * Audit 2026-11 (access levels): the tool's ONLY effect is writing the
   * user's own profile, notes or skills (vault_write, my_context_update…).
   * Such tools stay available to devices at access level "memory". Never
   * set it on deletes, sends, posts or anything reaching a third party.
   * Always equal to `effect === "memory"` (contract test `tool-effects`).
   */
  memoryWrite?: boolean;
  /**
   * Audit 2026-11 (access levels): operator tooling (logs, caches,
   * backups). Only listed and callable for devices at access level "full".
   */
  adminOnly?: boolean;
  /**
   * AGT-01 — what the tool changes (see ToolEffect). REQUIRED on every
   * `destructive: true` tool, forbidden on the others. Read by the access
   * gate (src/core/tool-access.ts) for `assist` devices; `read`, `memory`
   * and `full` keep deciding on `destructive` / `memoryWrite` alone.
   */
  effect?: ToolEffect;
  /**
   * AGT-01 — the tool loads a URL chosen by the model, or spends a paid
   * quota (browser, article readers, scrapers). Destructive or not. A read
   * that opens a URL acts: it can confirm a link and carry data out in a
   * query string, so an `assist` device only gets it when it is on its
   * tool list.
   */
  egress?: boolean;
  /**
   * AGT-01 — `"own"`: the tool wraps itself in the out-of-band approval
   * gate (src/core/approval-gate.ts): nothing leaves before the owner
   * approved the exact message in the browser.
   */
  approval?: "own";
  /**
   * AGT-03 — dynamic tools only (API connections, Custom Tools): what the
   * tool is for an `assist` device, derived each time the manifest is built
   * from the store, whatever the stored `destructive` flag says. `"read"` is
   * a read that leaves the instance (treated as `egress`); `"open"` is
   * unbounded. Other access levels ignore it. Never set on a static tool.
   */
  dynamicEffect?: "read" | "open";
}

/**
 * Typed tool definition input — used by `defineTool()` to give handler
 * authors compile-time-checked `args` inferred from the schema literal.
 */
export interface TypedToolDefinition<TSchema extends z.ZodRawShape> {
  name: string;
  title?: string;
  description: string;
  schema: TSchema;
  handler: (args: z.infer<z.ZodObject<TSchema>>) => Promise<ToolResult>;
  summary?: string;
  example?: string;
  deprecated?: string;
  destructive: boolean;
  /** See ToolDefinition.memoryWrite. */
  memoryWrite?: boolean;
  /** See ToolDefinition.adminOnly. */
  adminOnly?: boolean;
  /** See ToolDefinition.effect. */
  effect?: ToolEffect;
  /** See ToolDefinition.egress. */
  egress?: boolean;
  /** See ToolDefinition.approval. */
  approval?: "own";
  openWorld?: boolean;
  /**
   * Kebab House phase 3 (APP-02): tool `_meta`, e.g. the MCP Apps view
   * that renders its result (`ui.resourceUri`).
   */
  meta?: Record<string, unknown>;
  /**
   * Kebab House phase 1 (TRU-02): the tool returns content written by third
   * parties; its text output is framed as untrusted. Most tools are listed in
   * src/core/untrusted-content.ts instead.
   */
  externalContent?: boolean;
}

/**
 * Helper that infers TSchema from the given schema literal so handlers
 * get a fully-typed `args` parameter, while widening the result back to
 * the default `ToolDefinition` for storage in a pack's `tools` array.
 */
export function defineTool<TSchema extends z.ZodRawShape>(
  def: TypedToolDefinition<TSchema>
): ToolDefinition {
  return def as unknown as ToolDefinition;
}

/** Result of a connector-level testConnection() call. */
export interface TestConnectionResult {
  ok: boolean;
  message: string;
  /** Optional debug detail shown under the ok/fail message in the wizard. */
  detail?: string;
  /**
   * Phase 71 / D-88 (UNI-20): connectors that support write tools may surface a
   * global kill-switch state here so the /config → Connectors tile can render
   * the warning. Optional + backward-compatible — connectors with no write
   * surface (or no kill switch) leave it unset.
   */
  writes_disabled?: boolean;
  /**
   * Phase 72 (D-72): connectors backed by a multi-account provider (e.g.
   * Unipile, where one token can have several LinkedIn/WhatsApp accounts) may
   * surface the connected accounts here so the /config UI can render a
   * "default account" picker showing human names instead of opaque ids.
   * Optional + backward-compatible — single-account connectors leave it unset.
   */
  accounts?: Array<{ id: string; name: string; type: string }>;
  /**
   * Phase 75 (MAUI): the provider-derived display name for the credential
   * set that was just tested (Slack: workspace `team`; Notion: integration
   * `name`). The multi-account `/api/config/accounts` POST route uses this
   * to auto-name a newly-connected account so the operator never types an
   * opaque id. Optional + backward-compatible — connectors that don't
   * surface a friendly name leave it unset and the route falls back to a
   * caller-supplied name.
   */
  account_name?: string;
  /**
   * Phase 75 (MAUI): the provider-side id for the tested credential set
   * (Slack: `team_id`; Notion: bot id), when the test response carries one.
   * Currently informational — the store keys accounts by slug, not this id —
   * but kept for parity with the `account_name` derivation and future
   * dedup-by-provider-id work. Optional + backward-compatible.
   */
  account_id?: string;
}

/** Pack manifest — groups related tools */
export interface ConnectorManifest {
  /** Pack identifier (e.g., "google", "vault") */
  id: string;
  /** Human-readable label (e.g., "Google Workspace") */
  label: string;
  /** Short description of what this pack provides */
  description: string;
  /**
   * Env vars that MUST be present to activate this pack (AND semantics).
   * For custom logic (OR semantics, at-least-one, etc.), use `isActive` instead.
   */
  requiredEnvVars: string[];
  /**
   * Optional custom activation predicate. If defined, it overrides the default
   * `requiredEnvVars` check. Receives the current process env and returns
   * `{ active: boolean, reason?: string }` — `reason` is shown on the dashboard
   * when the pack is inactive.
   */
  isActive?: ((env: NodeJS.ProcessEnv) => { active: boolean; reason?: string }) | undefined;
  /** All tools in this pack */
  tools: ToolDefinition[];
  /**
   * Optional async hook invoked by the MCP transport before it iterates
   * `tools` for registration. Connectors whose tool set is dynamic and
   * persisted outside the process (KV-backed user-defined tools) use
   * this to prime a synchronous cache that `tools` reads from.
   *
   * Without this hook, such connectors silently expose 0 tools to MCP
   * clients on cold lambdas until `/api/admin/status` (or any other
   * code path that calls `diagnose()`) fires — because `tools` is a
   * synchronous getter that cannot await the backing store.
   *
   * Called once per request cycle on the transport. Idempotent.
   */
  refresh?: (() => Promise<void>) | undefined;
  /** Optional async health check — verifies credentials actually work */
  diagnose?: (() => Promise<{ ok: boolean; message: string }>) | undefined;
  /**
   * Optional pre-install credential test used by the /welcome and
   * /config setup flows. Receives the credential draft the user typed
   * into the wizard (keys mirror `requiredEnvVars`) and returns a
   * simple ok/message pair with optional debug detail. Unlike
   * `diagnose()` (which runs against `process.env`), this is called
   * BEFORE the credentials have been persisted — so implementations
   * must read from the `credentials` argument, not from env.
   */
  testConnection?:
    | ((credentials: Record<string, string>) => Promise<TestConnectionResult>)
    | undefined;
  /**
   * Optional markdown guide shown in `/config → Packs` for per-pack credential
   * instructions that go beyond a simple key/value form (e.g., per-source
   * cookies for the paywall pack).
   */
  guide?: string | undefined;
  /**
   * When true, this connector is considered framework-core (e.g., Skills,
   * Admin) — still registered and exposing tools, but hidden from the
   * user-facing Connectors page since it isn't a user-configurable
   * integration.
   */
  core?: boolean | undefined;
  /**
   * Optional hook for registering non-tool MCP primitives (prompts,
   * resources) on the MCP server instance. Called by the transport
   * after tool registration for every enabled connector.
   *
   * The `server` parameter is typed loosely as `unknown` to avoid
   * leaking the `mcp-handler` internals into the core types — connector
   * authors cast it to the specific shape they need. This keeps the
   * framework-level primitive independent of any one transport
   * implementation.
   */
  registerPrompts?: ((server: unknown) => void | Promise<void>) | undefined;
  /**
   * Phase 50 / MCP-01 — Optional MCP resources provider.
   *
   * When present, the transport calls `registerResources(server, providers)`
   * from `@/core/resources` after tool registration to wire up the
   * `resources/list` and `resources/read` handlers. See
   * `src/connectors/vault/resources.ts` for the reference implementation.
   */
  resources?: import("./resources").ResourceProvider | undefined;
  /**
   * Skills v2 — optional contribution to the MCP `initialize.instructions`
   * block. Called per request (inside the request's async context, so
   * per-token scopes are available); return "" to contribute nothing. The
   * transport joins contributions of in-scope connectors.
   */
  instructions?: (() => string) | undefined;
  /**
   * SKX-01 — optional MCP protocol extensions (e.g.
   * `io.modelcontextprotocol/skills`). The transport calls it, after the
   * resources handlers are wired, ONLY for a request of the 2026-07-28
   * generation: an extension must never appear in a 2025 `initialize`
   * result. Runs inside the request's async context (per-token scopes are
   * available). `server` is the SDK `McpServer`, typed loosely like
   * `registerPrompts`.
   */
  registerExtensions?: ((server: unknown) => void) | undefined;
  /**
   * A-04 (2026-11 audit) — the tools that gate each non-tool channel of the
   * connector. A caller reaches the channel only when the access gate lets
   * it call EVERY tool listed, directly (not under approval, not turned
   * off): a profile that blocks `vault_read` also hides `vault://`, one
   * that blocks `skill_load` also hides the skill prompts and resources.
   * See src/core/channel-access.ts. A channel absent here is not gated.
   */
  channelGates?: Partial<Record<ConnectorChannel, readonly string[]>> | undefined;
}

/**
 * A-04 — the ways a connector reaches a caller besides its tools: MCP
 * resources, prompts, protocol extensions, its part of the server
 * instructions, and the HTTP endpoints that serve the same content
 * (`/api/skills/bundle`, `/api/projections/*`).
 */
export type ConnectorChannel =
  | "resources"
  | "prompts"
  | "extensions"
  | "instructions"
  | "bundle"
  | "projections";

/** Resolved state of a pack at runtime */
export interface ConnectorState {
  manifest: ConnectorManifest;
  enabled: boolean;
  reason: string;
}

/** Instance-level configuration from env vars */
export interface InstanceConfig {
  timezone: string;
  locale: string;
  displayName: string;
  contextPath: string;
}
