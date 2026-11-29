/**
 * AI clients (2026-11) — the ONE mapping from what an MCP client says about
 * itself to the name the owner reads (src/core/client-names.ts).
 */
import { describe, it, expect } from "vitest";
import { clientFromInfoName, clientFromUserAgent, normalizeClientName } from "@/core/client-names";

describe("clientInfo.name → owner-facing name", () => {
  it.each([
    ["claude-ai", "Claude (web)", "app"],
    ["claude-ai (via mcp-remote 0.1.29)", "Claude Desktop", "app"],
    ["Claude Desktop", "Claude Desktop", "app"],
    ["claude-code", "Claude Code", "cli"],
    ["openai-mcp", "ChatGPT", "app"],
    ["cursor-vscode", "Cursor", "app"],
    ["Visual Studio Code", "VS Code", "app"],
    ["mcp-inspector", "MCP Inspector", "app"],
    ["inspector-client", "MCP Inspector", "app"],
    ["mcpc", "mcpc", "cli"],
    ["gemini-cli-mcp-client", "Gemini CLI", "cli"],
    ["kebab-mcp-welcome-test", "Kebab House setup test", "app"],
  ])("%s → %s", (raw, name, kind) => {
    expect(clientFromInfoName(raw)).toEqual({ name, kind });
  });

  it("an unknown client keeps its own name, trimmed, one line, bounded", () => {
    expect(normalizeClientName("  my-telegram-bot  ")).toBe("my-telegram-bot");
    expect(normalizeClientName("bot\nwith\tcontrol")).toBe("bot with control");
    expect(normalizeClientName("x".repeat(80))).toHaveLength(40);
    expect(clientFromInfoName("my-bot")?.kind).toBe("unknown");
  });

  it("an unknown client relayed by mcp-remote is named after itself", () => {
    expect(normalizeClientName("acme-agent (via mcp-remote 0.1.29)")).toBe("acme-agent");
  });

  it("nothing usable → null", () => {
    expect(clientFromInfoName(undefined)).toBeNull();
    expect(clientFromInfoName(42)).toBeNull();
    expect(clientFromInfoName("   ")).toBeNull();
  });
});

describe("User-Agent → owner-facing name (fallback)", () => {
  it.each([
    ["claude-code/2.1.331", "Claude Code", "cli"],
    ["claude-cli/2.1.331 (external, cli)", "Claude Code", "cli"],
    ["claude-cli/2.1.331 (external, sdk-cli)", "Claude Code", "unattended"],
    ["claude-cli/2.1.331 (external, channels)", "Claude Code", "unattended"],
    ["openai-mcp/1.0.0", "ChatGPT", "app"],
    ["Claude-User", "Claude (web)", "app"],
    ["python-httpx/0.27.0", "Python script", "unattended"],
    ["node", "Node.js script", "unattended"],
    ["curl/8.5.0", "curl", "unattended"],
    ["Go-http-client/1.1", "Go program", "unattended"],
    ["mcpc/0.4.0", "mcpc", "cli"],
    ["Mozilla/5.0 (Macintosh) AppleWebKit/537.36", "Web browser", "app"],
  ])("%s → %s", (ua, name, kind) => {
    expect(clientFromUserAgent(ua)).toEqual({ name, kind });
  });

  it("an unknown User-Agent is named after its product token", () => {
    expect(clientFromUserAgent("AcmeBot/3.2 (+https://acme.example)")).toEqual({
      name: "AcmeBot",
      kind: "unknown",
    });
  });

  it("no User-Agent → null", () => {
    expect(clientFromUserAgent("")).toBeNull();
    expect(clientFromUserAgent(undefined)).toBeNull();
  });
});
