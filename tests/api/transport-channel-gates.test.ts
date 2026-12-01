/**
 * A-04 (2026-11 audit) — one right per channel, derived from the access
 * gate. A profile that blocks (or puts under approval) the tool behind a
 * channel also closes the channel: `vault://` follows vault_list +
 * vault_read, the skills prompts / resources / extension / catalogue follow
 * the skills library tools, the "setup" prompt follows kebab_setup.
 *
 * A-08: the MCP endpoint takes its key from the Authorization header only.
 *
 * Drives the real app/api/[transport]/route.ts with the REAL vault, skills
 * and context manifests (their `channelGates` are what is under test).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Rule = "allow" | "approval" | "blocked";

const calls = {
  resources: [] as string[],
  prompts: [] as string[],
  extensions: [] as string[],
  instructions: "" as string,
};
let rules: Record<string, Rule> = {};
let disabled = new Set<string>();

vi.mock("mcp-handler", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const createMcpHandler = (initFn: (server: any) => void, options?: { instructions?: string }) => {
    const server = {
      registerTool: vi.fn(),
      registerResource: vi.fn(),
      registerPrompt: vi.fn(),
      server: { setRequestHandler: vi.fn(), registerCapabilities: vi.fn() },
    };
    initFn(server);
    calls.instructions = options?.instructions ?? "";
    return async () => new Response("ok");
  };
  return { createMcpHandler };
});

vi.mock("@/core/registry", () => ({
  getEnabledPacksLazy: async () => {
    const { vaultConnector } = await import("@/connectors/vault/manifest");
    const { skillsConnector } = await import("@/connectors/skills/manifest");
    const { contextConnector } = await import("@/connectors/context/manifest");
    // Same manifests, with the non-tool hooks observed.
    const observe = (m: typeof vaultConnector) => ({
      manifest: {
        id: m.id,
        label: m.label,
        get tools() {
          return m.tools;
        },
        channelGates: m.channelGates,
        resources: m.resources,
        instructions: m.instructions ? () => `[${m.id}]` : undefined,
        registerPrompts: m.registerPrompts
          ? () => {
              calls.prompts.push(m.id);
            }
          : undefined,
        registerExtensions: m.registerExtensions
          ? () => {
              calls.extensions.push(m.id);
            }
          : undefined,
      },
    });
    return [observe(vaultConnector), observe(skillsConnector), observe(contextConnector)];
  },
  logRegistryState: vi.fn().mockResolvedValue(undefined),
  getKnownConnectorIds: () => ["vault", "skills", "context"],
  CORE_CONNECTOR_IDS: ["skills", "context"],
}));

vi.mock("@/core/resources", () => ({
  registerResources: (_server: unknown, providers: { scheme: string }[]) => {
    calls.resources.push(...providers.map((p) => p.scheme));
  },
}));

vi.mock("@/core/tool-toggles", () => ({
  getDisabledTools: vi.fn(async () => disabled),
}));

vi.mock("@/core/protocol-generation", () => ({
  getProtocolGeneration: () => "2026",
  protocolGenerationOf: () => "2026",
  runWithProtocolGeneration: (_g: unknown, fn: () => unknown) => fn(),
}));

vi.mock("@/core/token-scope", () => ({
  resolveTokenAccess: async () => ({ kind: "full" }),
  runWithToolAccess: (_ctx: unknown, fn: () => unknown) => fn(),
  getToolAccessContext: () => undefined,
  resolveTokenSkillScope: async () => null,
  resolveCallerMeta: async (tokenId: string | null) => ({ tokenId }),
  runWithCallerMeta: (_meta: unknown, fn: () => unknown) => fn(),
  getCallerMeta: () => ({
    tokenId: "0a1b2c3d",
    label: "Claude",
    profile: null,
    access: "full",
    writeAllowed: true,
    rules,
  }),
  runWithSkillScope: <T>(_t: unknown, fn: () => T) => fn(),
  getCurrentSkillScope: () => null,
  isSkillVisible: () => true,
  isConnectorAllowed: () => true,
}));

vi.mock("@/core/logging", async (orig) => ({
  ...((await orig()) as object),
  withLogging: vi.fn((_name: string, fn: (p: Record<string, unknown>) => Promise<unknown>) => fn),
}));

vi.mock("@/core/pipeline", () => ({
  composeRequestPipeline: vi.fn(
    (_steps: unknown[], handler: (ctx: Record<string, unknown>) => Promise<Response>) =>
      (req: Request) =>
        handler({ request: req, tokenId: "0a1b2c3d", tenantId: null, requestId: "req1" })
  ),
  rehydrateStep: vi.fn(),
  firstRunGateStep: vi.fn(),
  authStep: vi.fn(() => vi.fn()),
  rateLimitStep: vi.fn(() => vi.fn()),
  hydrateCredentialsStep: vi.fn(),
}));

vi.mock("@/core/events", () => ({ on: vi.fn() }));
vi.mock("@/core/version", () => ({ VERSION: "test" }));
vi.mock("@/core/usage", async (orig) => ({
  ...((await orig()) as object),
  recordToolCall: vi.fn(),
}));

async function serve(init: RequestInit = {}, url = "https://kebab.example.com/api/mcp") {
  calls.resources = [];
  calls.prompts = [];
  calls.extensions = [];
  calls.instructions = "";
  vi.resetModules();
  const { GET } = await import("../../app/api/[transport]/route");
  return GET(new Request(url, { method: "GET", ...init }));
}

describe("A-04 — every channel follows the gate", () => {
  beforeEach(() => {
    rules = {};
    disabled = new Set();
  });

  it("A-04 — without rules every channel is open", async () => {
    await serve();
    expect(calls.resources.sort()).toEqual(["skill", "vault"]);
    expect(calls.prompts.sort()).toEqual(["context", "skills"]);
    expect(calls.extensions).toEqual(["skills"]);
    expect(calls.instructions).toContain("[skills]");
  });

  it("A-04 — vault_read blocked: no vault:// resources", async () => {
    rules = { vault_read: "blocked" };
    await serve();
    expect(calls.resources).not.toContain("vault");
    expect(calls.resources).toContain("skill");
  });

  it("A-04 — vault_read under approval also closes vault:// (no approval step there)", async () => {
    rules = { vault_read: "approval" };
    await serve();
    expect(calls.resources).not.toContain("vault");
  });

  it("A-04 — vault_list turned off on the instance closes vault://", async () => {
    disabled = new Set(["vault_list"]);
    await serve();
    expect(calls.resources).not.toContain("vault");
  });

  it("A-04 — skill_load blocked: no skill prompts, skill:// resources or skills extension", async () => {
    rules = { skill_load: "blocked" };
    await serve();
    expect(calls.prompts).not.toContain("skills");
    expect(calls.resources).not.toContain("skill");
    expect(calls.extensions).toEqual([]);
    expect(calls.instructions).toContain("[skills]"); // the catalogue follows skills_list
  });

  it("A-04 — skills_list blocked: no catalogue in the instructions", async () => {
    rules = { skills_list: "blocked" };
    await serve();
    expect(calls.instructions).not.toContain("[skills]");
    expect(calls.resources).not.toContain("skill");
  });

  it("A-04 — kebab_setup blocked: no setup prompt", async () => {
    rules = { kebab_setup: "blocked" };
    await serve();
    expect(calls.prompts).not.toContain("context");
  });
});

describe("A-08 — the MCP key comes in the Authorization header only", () => {
  beforeEach(() => {
    rules = {};
    disabled = new Set();
  });

  it("A-08 — a ?token= query parameter is refused", async () => {
    const res = await serve({}, "https://kebab.example.com/api/mcp?token=abc");
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/Authorization/);
  });

  it("A-08 — the dashboard cookie without an Authorization header is refused", async () => {
    const res = await serve({ headers: { cookie: "kebab_admin_token=abc" } });
    expect(res.status).toBe(401);
  });

  it("A-08 — an Authorization header is served", async () => {
    const res = await serve({ headers: { authorization: "Bearer abc" } });
    expect(res.status).toBe(200);
  });
});
