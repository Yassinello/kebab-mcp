/**
 * SKX-01 — classifying an MCP request as 2025 or 2026-07-28 generation.
 * The MCP skills extension is declared only for the latter.
 */
import { describe, it, expect } from "vitest";
import {
  getProtocolGeneration,
  protocolGenerationOf,
  runWithProtocolGeneration,
} from "@/core/protocol-generation";

const URL = "https://kebab.test/api/mcp";
const ENVELOPE = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

function request(headers: Record<string, string> = {}, method = "POST"): Request {
  return new Request(URL, { method, headers });
}

const rpc = (method: string, params?: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id: 1,
  method,
  ...(params ? { params } : {}),
});

describe("SKX-01 — protocol generation of a request", () => {
  it("SKX-01 — a request carrying the 2026-07-28 envelope is 2026", () => {
    const body = rpc("server/discover", { _meta: ENVELOPE });
    expect(protocolGenerationOf(request(), body)).toBe("2026");
    expect(
      protocolGenerationOf(
        request({ "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" }),
        body
      )
    ).toBe("2026");
    expect(protocolGenerationOf(request(), rpc("skills/list", { _meta: ENVELOPE }))).toBe("2026");
  });

  it("SKX-01 — initialize and every request without the envelope are 2025", () => {
    const initialize = rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    expect(protocolGenerationOf(request(), initialize)).toBe("2025");
    expect(
      protocolGenerationOf(request({ "mcp-protocol-version": "2025-06-18" }), rpc("tools/list"))
    ).toBe("2025");
    expect(protocolGenerationOf(request(), rpc("tools/list"))).toBe("2025");
    // An envelope naming a 2025 revision is still a 2025 request.
    const oldClaim = { ...ENVELOPE, "io.modelcontextprotocol/protocolVersion": "2025-06-18" };
    expect(protocolGenerationOf(request(), rpc("tools/list", { _meta: oldClaim }))).toBe("2025");
  });

  it("SKX-01 — anything the SDK does not serve as a 2026 request is 2025", () => {
    // GET / DELETE (2025 session operations), no body, not JSON-RPC, batches.
    expect(protocolGenerationOf(request({}, "GET"), undefined)).toBe("2025");
    expect(protocolGenerationOf(request({}, "DELETE"), undefined)).toBe("2025");
    expect(protocolGenerationOf(request(), undefined)).toBe("2025");
    expect(protocolGenerationOf(request(), "not json-rpc")).toBe("2025");
    expect(protocolGenerationOf(request(), [rpc("tools/list")])).toBe("2025");
    // Rejected by the SDK (400), never served: a 2026 header without the
    // envelope, a batch with a 2026 element, a header / body mismatch.
    expect(
      protocolGenerationOf(request({ "mcp-protocol-version": "2026-07-28" }), rpc("tools/list"))
    ).toBe("2025");
    expect(protocolGenerationOf(request(), [rpc("tools/list", { _meta: ENVELOPE })])).toBe("2025");
    expect(
      protocolGenerationOf(
        request({ "mcp-protocol-version": "2025-06-18" }),
        rpc("tools/list", { _meta: ENVELOPE })
      )
    ).toBe("2025");
  });

  it("SKX-01 — the generation is ambient for the request, 2025 outside one", async () => {
    expect(getProtocolGeneration()).toBe("2025");
    await runWithProtocolGeneration("2026", async () => {
      await Promise.resolve();
      expect(getProtocolGeneration()).toBe("2026");
      runWithProtocolGeneration("2025", () => expect(getProtocolGeneration()).toBe("2025"));
      expect(getProtocolGeneration()).toBe("2026");
    });
    expect(getProtocolGeneration()).toBe("2025");
  });
});
