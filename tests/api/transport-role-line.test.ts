/**
 * PRF-13 (profiles spec §3) — the role line in MCP `initialize.instructions`:
 * present when the caller's profile has a role, absent otherwise (the
 * options handed to createMcpHandler are then exactly as before).
 *
 * Same fake-mcp-server harness as transport-server-info.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

let capturedServerOptions: { instructions?: string } | undefined;
let callerMeta: Record<string, unknown> | null = null;

vi.mock("mcp-handler", () => {
  const createMcpHandler = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    initFn: (server: any) => void,
    serverOptions?: { instructions?: string }
  ) => {
    capturedServerOptions = serverOptions;
    initFn({
      registerTool: vi.fn(),
      registerResource: vi.fn(),
      registerPrompt: vi.fn(),
    });
    return async (_req: Request) => new Response("ok");
  };
  return { createMcpHandler };
});

vi.mock("@/core/registry", () => ({
  getEnabledPacksLazy: vi.fn().mockResolvedValue([]),
  logRegistryState: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/core/tool-toggles", () => ({
  getDisabledTools: vi.fn().mockResolvedValue(new Set()),
}));

vi.mock("@/core/token-scope", () => ({
  resolveTokenAccess: vi.fn().mockResolvedValue({ kind: "full" }),
  runWithToolAccess: (_ctx: unknown, fn: () => unknown) => fn(),
  getToolAccessContext: () => undefined,
  resolveTokenSkillScope: async () => null,
  resolveCallerMeta: async (tokenId: string | null) => ({ tokenId, label: null, profile: null }),
  runWithCallerMeta: (_meta: unknown, fn: () => unknown) => fn(),
  getCallerMeta: () => callerMeta,
  runWithSkillScope: <T>(_t: unknown, fn: () => T) => fn(),
  getCurrentSkillScope: () => null,
  isSkillVisible: () => true,
  isConnectorAllowed: () => true,
}));

vi.mock("@/core/logging", () => ({
  withLogging: vi.fn((_name: string, fn: (p: Record<string, unknown>) => Promise<unknown>) => fn),
}));

vi.mock("@/core/pipeline", () => ({
  composeRequestPipeline: vi.fn(
    (
      _steps: unknown[],
      handler: (ctx: {
        request: Request;
        tokenId?: string;
        tenantId?: string;
        requestId: string;
      }) => Promise<Response>
    ) => {
      return (req: Request) =>
        handler({ request: req, tokenId: "t1", tenantId: "tenant1", requestId: "req1" });
    }
  ),
  rehydrateStep: vi.fn(),
  firstRunGateStep: vi.fn(),
  authStep: vi.fn(() => vi.fn()),
  rateLimitStep: vi.fn(() => vi.fn()),
  hydrateCredentialsStep: vi.fn(),
}));

vi.mock("@/core/events", () => ({ on: vi.fn() }));
vi.mock("@/core/version", () => ({ VERSION: "9.9.9-test" }));
vi.mock("@/core/resources", () => ({ registerResources: vi.fn() }));

vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ displayName: "Ana" }),
}));

async function initialize(): Promise<void> {
  capturedServerOptions = undefined;
  vi.resetModules();
  const { GET } = await import("../../app/api/[transport]/route");
  await GET(new Request("https://kebab.example.com/api/mcp", { method: "GET" })).catch(
    () => undefined
  );
}

describe("PRF-13 — the role line in initialize.instructions", () => {
  beforeEach(() => {
    callerMeta = null;
  });

  it("is served when the profile has a role", async () => {
    callerMeta = { profileId: "captain", profileName: "Captain", profileRole: "chief of staff" };
    await initialize();
    expect(capturedServerOptions?.instructions).toBe(
      'You work as Ana\'s chief of staff. Ana calls this role "Captain".'
    );
  });

  it("is absent without a role (no instructions key at all here)", async () => {
    callerMeta = { profileId: "captain", profileName: "Captain", profileRole: null };
    await initialize();
    expect(capturedServerOptions).toBeDefined();
    expect(capturedServerOptions).not.toHaveProperty("instructions");
    callerMeta = null;
    await initialize();
    expect(capturedServerOptions).not.toHaveProperty("instructions");
  });
});
