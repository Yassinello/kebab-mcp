/**
 * Which AI client is calling: the owner-facing name of an MCP client, from
 * what the client says about itself. Pure, client-safe; the ONE mapping
 * table (tests/core/client-names.test.ts).
 *
 * Sources, in order of trust (src/core/client-seen.ts picks them):
 *   1. 2025 generation: `initialize` → `params.clientInfo.name` (sent once,
 *      on the handshake only);
 *   2. 2026-07-28 generation: `params._meta["io.modelcontextprotocol/clientInfo"]`
 *      (optional, on any request);
 *   3. the `User-Agent` header.
 *
 * Values real clients send (checked against the SDK, the repo's own tests
 * and the clients' public sources; marked "assumed" where we could not
 * observe the client ourselves):
 *
 *   | client                         | clientInfo.name              | User-Agent                       |
 *   |--------------------------------|------------------------------|----------------------------------|
 *   | Claude connectors (claude.ai,  | `claude-ai`                  | assumed: `Claude-User` / `claude-ai/…` |
 *   |  Desktop and mobile, brokered  |                              |                                  |
 *   |  by Anthropic's cloud)         |                              |                                  |
 *   | Claude Desktop + mcp-remote    | `claude-ai (via mcp-remote 0.1.x)` | `node` / `mcp-remote/…`     |
 *   | Claude Code                    | `claude-code`                | assumed: `claude-code/<v>` or `claude-cli/<v> (external, <entrypoint>)` |
 *   | ChatGPT (connectors, dev mode) | `openai-mcp`                 | `openai-mcp/1.0.0`               |
 *   | Cursor                         | `cursor-vscode`              | assumed: `Cursor/<v>`            |
 *   | VS Code (Copilot)              | `Visual Studio Code`         | `node`                           |
 *   | MCP Inspector                  | `mcp-inspector` (older `inspector-client`) | `node`             |
 *   | mcpc (Apify CLI)               | `mcpc`                       | `mcpc/<v>`                       |
 *   | Kebab's own setup test         | `kebab-mcp-welcome-test`     | —                                |
 *
 * Assumptions, documented because they decide what the owner reads:
 *   - Every Claude remote connector (web, Desktop "custom connector",
 *     mobile) is called from Anthropic's cloud with the same `claude-ai`
 *     name: we cannot tell them apart and call it "Claude (web)". Claude
 *     Desktop is only recognised as such through its local bridge
 *     (`… (via mcp-remote …)`, the snippet the dashboard hands out) or an
 *     Electron desktop user-agent.
 *   - Claude Code started headless (`claude -p`, the Agent SDK) or with
 *     channels may say so in its user-agent entrypoint (`sdk-…`,
 *     `channel…`, `github-action`): that is an "unattended" signal.
 *   - A user-agent of an HTTP library (python-httpx, node-fetch, axios,
 *     curl, Go…) with no client name is a script or a server.
 *   - Anything unknown is shown as its raw name, trimmed and bounded.
 */

/**
 * What the name alone says: `app` — a chat app or an editor a person uses
 * (Claude, ChatGPT, Cursor…); `cli` — a command-line agent that can run
 * either way (Claude Code, Gemini CLI, mcpc); `unattended` — a headless
 * agent, a script or a server; `unknown` — no idea.
 */
export type ClientKind = "app" | "cli" | "unattended" | "unknown";

export interface ClientIdentity {
  /** Owner-facing name ("Claude Desktop", "ChatGPT", "my-bot"). */
  name: string;
  /** What the name alone says about the client. */
  kind: ClientKind;
}

interface Rule {
  re: RegExp;
  name: string;
  kind: ClientKind;
}

/** clientInfo.name → owner-facing name. First match wins. */
const NAME_RULES: readonly Rule[] = [
  { re: /^claude-ai\b.*\bvia mcp-remote\b/i, name: "Claude Desktop", kind: "app" },
  { re: /^claude[- ]desktop\b/i, name: "Claude Desktop", kind: "app" },
  { re: /^claude-ai\b/i, name: "Claude (web)", kind: "app" },
  {
    re: /^claude[- ]code\b.*\b(sdk|channels?|headless)\b/i,
    name: "Claude Code",
    kind: "unattended",
  },
  { re: /^claude-agent-sdk\b/i, name: "Claude Agent SDK", kind: "unattended" },
  { re: /^claude[- ]code\b/i, name: "Claude Code", kind: "cli" },
  { re: /^(openai-mcp|chatgpt)\b/i, name: "ChatGPT", kind: "app" },
  { re: /^cursor\b/i, name: "Cursor", kind: "app" },
  { re: /^(visual studio code|vscode|vs code)\b/i, name: "VS Code", kind: "app" },
  {
    re: /^(mcp-inspector|inspector-client|@modelcontextprotocol\/inspector)\b/i,
    name: "MCP Inspector",
    kind: "app",
  },
  { re: /^mcpc\b/i, name: "mcpc", kind: "cli" },
  { re: /^(windsurf|codeium)/i, name: "Windsurf", kind: "app" },
  { re: /^gemini-cli/i, name: "Gemini CLI", kind: "cli" },
  { re: /^zed\b/i, name: "Zed", kind: "app" },
  { re: /^goose\b/i, name: "Goose", kind: "cli" },
  { re: /^cline\b/i, name: "Cline", kind: "app" },
  { re: /^le[- ]?chat|^mistral/i, name: "Le Chat", kind: "app" },
  { re: /^kebab-mcp-welcome-test$/i, name: "Kebab House setup test", kind: "app" },
];

/** User-Agent → owner-facing name, when no clientInfo was sent. */
const UA_RULES: readonly Rule[] = [
  {
    re: /\bclaude-(?:code|cli)\/[\d.]+[^(]*\([^)]*\b(sdk[\w-]*|channels?|github-action|headless)\b/i,
    name: "Claude Code",
    kind: "unattended",
  },
  { re: /\bclaude-(?:code|cli)\//i, name: "Claude Code", kind: "cli" },
  { re: /\bclaude-agent-sdk\b/i, name: "Claude Agent SDK", kind: "unattended" },
  { re: /\bClaude\/[\d.]+.*\bElectron\//i, name: "Claude Desktop", kind: "app" },
  { re: /\b(Claude-User|claude-ai)\b/i, name: "Claude (web)", kind: "app" },
  { re: /\b(openai-mcp|ChatGPT-User)\b/i, name: "ChatGPT", kind: "app" },
  { re: /\bCursor\//i, name: "Cursor", kind: "app" },
  { re: /\bmcp-inspector\b/i, name: "MCP Inspector", kind: "app" },
  { re: /\bmcpc\//i, name: "mcpc", kind: "cli" },
  {
    re: /^(python-httpx|python-requests|python-urllib|aiohttp|httpx)\b/i,
    name: "Python script",
    kind: "unattended",
  },
  { re: /^(node|node-fetch|undici|axios|got|ky)\b/i, name: "Node.js script", kind: "unattended" },
  { re: /^curl\//i, name: "curl", kind: "unattended" },
  { re: /^Go-http-client\//i, name: "Go program", kind: "unattended" },
  { re: /^(okhttp|Java)\//i, name: "Java program", kind: "unattended" },
  { re: /^(Ruby|Faraday)\b/i, name: "Ruby script", kind: "unattended" },
  { re: /^Mozilla\/5\.0/i, name: "Web browser", kind: "app" },
];

const NAME_MAX = 40;

/** One line, no control characters, bounded. Never content: a short name. */
function clean(raw: string): string {
  return (
    raw
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, NAME_MAX)
      .trim()
  );
}

/**
 * The owner-facing name of a `clientInfo.name` (2025 `initialize` or 2026
 * `_meta`). `null` for an empty or missing name.
 */
export function clientFromInfoName(raw: unknown): ClientIdentity | null {
  if (typeof raw !== "string") return null;
  const name = clean(raw);
  if (!name) return null;
  for (const r of NAME_RULES) if (r.re.test(name)) return { name: r.name, kind: r.kind };
  // An unknown client relayed by mcp-remote: keep its own name.
  const relayed = clean(name.replace(/\s*\(via mcp-remote[^)]*\)?\s*$/i, ""));
  return { name: relayed || name, kind: "unknown" };
}

/** The owner-facing name of a `User-Agent` header. `null` when absent. */
export function clientFromUserAgent(raw: unknown): ClientIdentity | null {
  if (typeof raw !== "string") return null;
  const ua = raw.trim().slice(0, 300);
  if (!ua) return null;
  for (const r of UA_RULES) if (r.re.test(ua)) return { name: r.name, kind: r.kind };
  // `product/1.2.3 (…)` → `product`.
  const product = clean(ua.split(/[\s/(]/, 1)[0] ?? "");
  return product ? { name: product, kind: "unknown" } : null;
}

/** Shortcut used by the UI and tests: the name only. */
export function normalizeClientName(raw: unknown): string | null {
  return clientFromInfoName(raw)?.name ?? null;
}
