/**
 * Lot D (SKX-01..04, SKX-07) — the MCP skills extension
 * `io.modelcontextprotocol/skills`, served by the REAL transport.
 *
 * Same harness as transport-protocol-generations.test.ts: no mcp-handler /
 * SDK mock. The actual `app/api/[transport]/route.ts` pipeline (auth, token
 * scope, usage counters) builds a real McpServer and answers real JSON-RPC.
 * Only the connector registry is replaced, by the real skills connector
 * alone, over a real (temporary, filesystem) KV holding four skills:
 *
 *   meeting-prep   tags [work]   + references/checklist.md, "notes/my file.md"
 *   weekly-review  tags [perso]
 *   daily-digest   remote (content fetched at read time)
 *   bad__name      id that maps to an invalid Agent Skills name (`bad--name`)
 *
 * Two tokens: the first has no tag scope (sees everything), the second is
 * limited to the tag `work`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";

const TOKEN_ALL = "skx-test-token-all";
const TOKEN_WORK = "skx-test-token-work";
const MCP_URL = "https://kebab.test/api/mcp";
const EXTENSION = "io.modelcontextprotocol/skills";

vi.mock("@/core/registry", () => {
  // The manifest is loaded at call time (not in the factory) to avoid an
  // import cycle through this mocked module.
  const packs = async () => {
    const { skillsConnector } = await import("@/connectors/skills/manifest");
    return [{ manifest: skillsConnector, enabled: true, reason: "active" }];
  };
  return {
    getEnabledPacksLazy: packs,
    resolveRegistryAsync: packs,
    logRegistryState: async () => undefined,
    isCoreConnector: (id: string) => ["skills", "admin", "context"].includes(id),
    ALL_CONNECTOR_LOADERS: [],
  };
});

type JsonRpc = {
  jsonrpc: "2.0";
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

interface SkillEntry {
  uri: string;
  frontmatter: { name: string; description: string; [key: string]: unknown };
  resources: { uri: string; digest: string; size: number }[] | "dynamic";
}

let POST: (req: Request) => Promise<Response>;
let tmp: string;

/** Raw text of the JSON-RPC message (JSON body, or the last SSE data line). */
async function rawRpc(res: Response): Promise<string> {
  const body = await res.text();
  if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) return body;
  const data = body
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter(Boolean);
  return data[data.length - 1]!;
}

async function readRpc(res: Response): Promise<JsonRpc> {
  return JSON.parse(await rawRpc(res)) as JsonRpc;
}

function post(
  token: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<Response> {
  return POST(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
    })
  );
}

// ── 2025-era client ────────────────────────────────────────────────────
const LEGACY_VERSION = "2025-06-18";
const INITIALIZE = {
  protocolVersion: LEGACY_VERSION,
  capabilities: {},
  clientInfo: { name: "skx-test", version: "1.0.0" },
};
function legacy(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  token = TOKEN_ALL
) {
  return post(
    token,
    { jsonrpc: "2.0", id, method, params },
    method === "initialize" ? {} : { "mcp-protocol-version": LEGACY_VERSION }
  );
}

// ── 2026-07-28 client ──────────────────────────────────────────────────
const MODERN_VERSION = "2026-07-28";
const ENVELOPE = {
  "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
  "io.modelcontextprotocol/clientInfo": { name: "skx-test", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
function modern(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  token = TOKEN_ALL
): Promise<Response> {
  // SEP-2243: Mcp-Name mirrors the tool name / resource URI of the request.
  const name =
    method === "tools/call" ? params.name : method === "resources/read" ? params.uri : undefined;
  return post(
    token,
    { jsonrpc: "2.0", id, method, params: { ...params, _meta: ENVELOPE } },
    {
      "mcp-protocol-version": MODERN_VERSION,
      "mcp-method": method,
      ...(typeof name === "string" ? { "mcp-name": name } : {}),
    }
  );
}

async function listSkills(token = TOKEN_ALL): Promise<SkillEntry[]> {
  const msg = await readRpc(await modern(100, "skills/list", {}, token));
  expect(msg.error).toBeUndefined();
  return (msg.result as { skills: SkillEntry[] }).skills;
}

async function readText(uri: string, token = TOKEN_ALL): Promise<string> {
  const msg = await readRpc(await modern(101, "resources/read", { uri }, token));
  expect(msg.error, uri).toBeUndefined();
  return (msg.result as { contents: { text: string }[] }).contents[0]!.text;
}

function digestOf(text: string): { digest: string; size: number } {
  const bytes = Buffer.from(text, "utf-8");
  return {
    digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    size: bytes.byteLength,
  };
}

/** The YAML frontmatter of a SKILL.md, as a JSON object. */
function frontmatterOf(skillMd: string): Record<string, unknown> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(skillMd);
  expect(m, "SKILL.md starts with frontmatter").not.toBeNull();
  return yaml.load(m![1]!, { schema: yaml.CORE_SCHEMA }) as Record<string, unknown>;
}

// Set for the whole file (vitest's `unstubEnvs` would revert vi.stubEnv
// after the first test); restored in afterAll.
const ENV: Record<string, string> = {
  MCP_AUTH_TOKEN: `${TOKEN_ALL},${TOKEN_WORK}`,
  MYMCP_RATE_LIMIT_ENABLED: "false",
};
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-skx-"));
  ENV.MYMCP_KV_PATH = path.join(tmp, "kv.json");
  for (const [k, v] of Object.entries(ENV)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const { resetKVStoreCache } = await import("@/core/kv-store");
  resetKVStoreCache();
  const { __resetFirstRunForTests } = await import("@/core/first-run");
  __resetFirstRunForTests();

  const { createSkill, setSkillFiles } = await import("@/connectors/skills/store");
  const meeting = await createSkill({
    name: "Meeting prep",
    description: "Prepare a meeting: agenda, attendees, open questions",
    content: "# Meeting prep\n\nRead `references/checklist.md` first.\n",
    source: { type: "inline" },
    tags: ["work"],
    arguments: [{ name: "topic", description: "What the meeting is about", required: true }],
  });
  await setSkillFiles(meeting.id, {
    "references/checklist.md": "- agenda\n- attendees\n",
    "notes/my file.md": "A file whose name has a space — and an accent: é.\n",
  });
  await createSkill({
    name: "Weekly review",
    description: "Review the week",
    content: "Look back at the week.",
    source: { type: "inline" },
    tags: ["perso"],
  });
  await createSkill({
    name: "Daily digest",
    description: "Assemble today's digest from a remote playbook",
    source: {
      type: "remote",
      url: "https://example.com/daily.md",
      cachedContent: "Remote body, first version.",
      cachedAt: new Date().toISOString(),
    },
  });
  await createSkill({
    id: "bad__name",
    name: "Bad name",
    description: "A skill whose id maps to an invalid Agent Skills name",
    content: "Still loadable through skill_load.",
    source: { type: "inline" },
  });

  const { tokenId } = await import("@/core/auth");
  const { setDeviceSkillTags } = await import("@/core/devices");
  await setDeviceSkillTags(tokenId(TOKEN_WORK), ["work"]);

  const route = await import("../../app/api/[transport]/route");
  POST = route.POST as (req: Request) => Promise<Response>;
}, 30_000);

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fs.rm(tmp, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe("SKX-01 — the extension is declared only for the 2026-07-28 generation", () => {
  it("SKX-01 — server/discover declares io.modelcontextprotocol/skills and the resources capability", async () => {
    const msg = await readRpc(await modern(1, "server/discover"));
    expect(msg.error).toBeUndefined();
    const caps = (msg.result as { capabilities: Record<string, unknown> }).capabilities;
    expect(caps.extensions).toEqual({ [EXTENSION]: { directoryRead: true } });
    expect(caps).toHaveProperty("resources");
    // Nothing is pushed across serverless instances (see PRO-02).
    expect((caps.resources as { listChanged?: boolean }).listChanged).toBe(false);
  });

  it("SKX-01 — the 2025 initialize result is byte-identical to the one before the extension", async () => {
    const withExtension = await rawRpc(await legacy(2, "initialize", INITIALIZE));

    // The same server without the hook = the transport before Lot D.
    const { skillsConnector } = await import("@/connectors/skills/manifest");
    const hook = skillsConnector.registerExtensions;
    expect(hook).toBeTypeOf("function");
    let before: string;
    try {
      skillsConnector.registerExtensions = undefined;
      before = await rawRpc(await legacy(2, "initialize", INITIALIZE));
    } finally {
      skillsConnector.registerExtensions = hook;
    }
    expect(withExtension).toBe(before);

    const result = (JSON.parse(withExtension) as JsonRpc).result as {
      capabilities: Record<string, unknown>;
    };
    expect(withExtension).not.toContain(EXTENSION);
    expect(result.capabilities).not.toHaveProperty("extensions");
    expect(Object.keys(result.capabilities).sort()).toEqual(["prompts", "resources", "tools"]);
  });

  it("SKX-01 — a 2025 client cannot call the extension's methods", async () => {
    for (const [method, params] of [
      ["skills/list", {}],
      ["skills/get", { uri: "skill://meeting-prep/SKILL.md" }],
      ["resources/directory/read", { uri: "skill://meeting-prep" }],
    ] as const) {
      const msg = await readRpc(await legacy(3, method, params));
      expect(msg.error?.code, method).toBe(-32601);
    }
    // An envelope that names a 2025 revision does not make a 2026 request.
    const oldClaim = { ...ENVELOPE, "io.modelcontextprotocol/protocolVersion": LEGACY_VERSION };
    for (const method of ["server/discover", "skills/list"]) {
      const res = await post(TOKEN_ALL, {
        jsonrpc: "2.0",
        id: 4,
        method,
        params: { _meta: oldClaim },
      });
      const raw = await rawRpc(res);
      expect(raw, method).not.toContain(EXTENSION);
      expect(raw, method).not.toContain("skill://");
    }
  });
});

describe("SKX-02 — skills/list", () => {
  it("SKX-02 — lists each skill with its URI, verbatim frontmatter and complete resources", async () => {
    const res = await modern(10, "skills/list");
    const msg = await readRpc(res);
    expect(msg.error).toBeUndefined();
    const result = msg.result as { skills: SkillEntry[] } & Record<string, unknown>;
    expect(result.resultType).toBe("complete");
    expect(result.ttlMs).toBe(60_000);
    expect(result.cacheScope).toBe("private");
    expect(result.nextCursor).toBeUndefined();

    expect(result.skills.map((s) => s.uri)).toEqual([
      "skill://daily-digest/SKILL.md",
      "skill://meeting-prep/SKILL.md",
      "skill://weekly-review/SKILL.md",
    ]);
    const meeting = result.skills.find((s) => s.frontmatter.name === "meeting-prep")!;
    expect(meeting.frontmatter.description).toBe(
      "Prepare a meeting: agenda, attendees, open questions"
    );
    expect(meeting.resources).not.toBe("dynamic");
    expect((meeting.resources as { uri: string }[]).map((r) => r.uri)).toEqual([
      "skill://meeting-prep/SKILL.md",
      "skill://meeting-prep/notes/my%20file.md",
      "skill://meeting-prep/references/checklist.md",
    ]);
    for (const r of meeting.resources as { digest: string; size: number }[]) {
      expect(r.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(r.size).toBeGreaterThan(0);
    }
  });

  it("SKX-02 — digest and size are those of the bytes resources/read serves", async () => {
    for (const skill of await listSkills()) {
      if (skill.resources === "dynamic") continue;
      expect(skill.resources.length).toBeGreaterThan(0);
      for (const r of skill.resources) {
        const text = await readText(r.uri);
        expect({ digest: r.digest, size: r.size }, r.uri).toEqual(digestOf(text));
      }
    }
  });

  it("SKX-02 — the entry's frontmatter is the frontmatter of the SKILL.md served", async () => {
    for (const skill of await listSkills()) {
      const served = frontmatterOf(await readText(skill.uri));
      expect(skill.frontmatter, skill.uri).toEqual(served);
      // Agent Skills: metadata maps strings to strings.
      const metadata = (served.metadata ?? {}) as Record<string, unknown>;
      for (const v of Object.values(metadata)) expect(typeof v).toBe("string");
    }
    const meeting = (await listSkills()).find((s) => s.frontmatter.name === "meeting-prep")!;
    expect(meeting.frontmatter.metadata).toMatchObject({ tags: "work", kebab_id: "meeting_prep" });
    expect(meeting.frontmatter.arguments).toEqual([
      { name: "topic", description: "What the meeting is about", required: true },
    ]);
  });

  it("SKX-02 — a remote skill, refreshed at read time, is published as dynamic", async () => {
    const daily = (await listSkills()).find((s) => s.frontmatter.name === "daily-digest")!;
    expect(daily.resources).toBe("dynamic");
    expect(await readText(daily.uri)).toContain("Remote body, first version.");
  });

  it("SKX-02 — two tokens with different tags get two different lists", async () => {
    const all = (await listSkills(TOKEN_ALL)).map((s) => s.frontmatter.name);
    const work = (await listSkills(TOKEN_WORK)).map((s) => s.frontmatter.name);
    expect(all).toEqual(["daily-digest", "meeting-prep", "weekly-review"]);
    expect(work).toEqual(["meeting-prep"]);
  });

  it("SKX-02 — a cursor the server never issued is rejected", async () => {
    const msg = await readRpc(await modern(11, "skills/list", { cursor: "made-up" }));
    expect(msg.error?.code).toBe(-32602);
  });
});

describe("SKX-03 — skills/get and unknown resources", () => {
  it("SKX-03 — skills/get answers for every skill served to the token, with the listed entry", async () => {
    for (const listed of await listSkills()) {
      const msg = await readRpc(await modern(20, "skills/get", { uri: listed.uri }));
      expect(msg.error, listed.uri).toBeUndefined();
      const result = msg.result as { skill: SkillEntry } & Record<string, unknown>;
      expect(result.skill).toEqual(listed);
      expect(result.resultType).toBe("complete");
      expect(result.ttlMs).toBe(60_000);
      expect(result.cacheScope).toBe("private");
      expect(result.nextCursor).toBeUndefined();
    }
  });

  it("SKX-03 — skills/get answers -32602 for an unknown URI and for an out-of-scope one, alike", async () => {
    const unknown = await readRpc(
      await modern(21, "skills/get", { uri: "skill://no-such-skill/SKILL.md" }, TOKEN_WORK)
    );
    // weekly-review exists, but carries the tag `perso`: outside this token's scope.
    const outOfScope = await readRpc(
      await modern(21, "skills/get", { uri: "skill://weekly-review/SKILL.md" }, TOKEN_WORK)
    );
    expect(unknown.error?.code).toBe(-32602);
    expect(outOfScope.error?.code).toBe(-32602);
    expect(outOfScope.error?.message.replace("weekly-review", "no-such-skill")).toBe(
      unknown.error?.message
    );
    // Not the URI of a SKILL.md.
    for (const uri of ["skill://meeting-prep", "skill://meeting-prep/references/checklist.md"]) {
      const msg = await readRpc(await modern(22, "skills/get", { uri }));
      expect(msg.error?.code, uri).toBe(-32602);
    }
  });

  it("SKX-03 — resources/read of a skill file that is not served answers -32602 (both generations)", async () => {
    const cases: Array<[string, string]> = [
      ["skill://no-such-skill/SKILL.md", TOKEN_ALL],
      ["skill://meeting-prep/no-such-file.md", TOKEN_ALL],
      ["skill://weekly-review/SKILL.md", TOKEN_WORK], // out of scope
    ];
    for (const [uri, token] of cases) {
      const m = await readRpc(await modern(23, "resources/read", { uri }, token));
      expect(m.error?.code, `2026 ${uri}`).toBe(-32602);
      const l = await readRpc(await legacy(24, "resources/read", { uri }, token));
      expect(l.error?.code, `2025 ${uri}`).toBe(-32602);
    }
  });
});

describe("SKX-04 — names", () => {
  it("SKX-04 — the last URI segment and the resource name equal the frontmatter name", async () => {
    const msg = await readRpc(await modern(30, "resources/list"));
    const resources = (msg.result as { resources: Record<string, string>[] }).resources;
    const skillMds = resources.filter((r) => r.uri!.endsWith("/SKILL.md"));
    expect(skillMds.map((r) => r.uri)).toEqual((await listSkills()).map((s) => s.uri));
    for (const r of skillMds) {
      const served = frontmatterOf(await readText(r.uri!));
      expect(r.name, r.uri).toBe(served.name);
      expect(r.description, r.uri).toBe(served.description);
      expect(r.mimeType).toBe("text/markdown");
      expect(r.uri!.split("/").at(-2)).toBe(served.name);
    }
  });

  it("SKX-04 — a skill whose name breaks the Agent Skills rules is not served by the extension", async () => {
    const uri = "skill://bad--name/SKILL.md";
    expect((await listSkills()).map((s) => s.uri)).not.toContain(uri);
    const get = await readRpc(await modern(31, "skills/get", { uri }));
    expect(get.error?.code).toBe(-32602);
    const read = await readRpc(await modern(32, "resources/read", { uri }));
    expect(read.error?.code).toBe(-32602);
    const list = await readRpc(await modern(33, "resources/list"));
    expect(JSON.stringify(list.result)).not.toContain("bad--name");
  });

  it("SKX-04 — that skill is still served by the tools, and existing channels are unchanged", async () => {
    // Tools (both generations).
    const loaded = await readRpc(
      await modern(34, "tools/call", { name: "skill_load", arguments: { name: "bad--name" } })
    );
    expect(JSON.stringify(loaded.result)).toContain("Still loadable through skill_load.");
    const listed = await readRpc(
      await legacy(35, "tools/call", { name: "skills_list", arguments: {} })
    );
    expect(JSON.stringify(listed.result)).toContain("bad--name");

    // The 2025 skill:// channel: same URIs, names and bytes as before Lot D.
    const { skillResourceProvider } = await import("@/connectors/skills/lib/library");
    const resources = await readRpc(await legacy(36, "resources/list"));
    expect((resources.result as { resources: unknown[] }).resources).toEqual(
      await skillResourceProvider.list()
    );
    expect(JSON.stringify(resources.result)).toContain('"name":"meeting-prep/SKILL.md"');
    expect(JSON.stringify(resources.result)).toContain("skill://bad--name/SKILL.md");

    const read = await readRpc(
      await legacy(37, "resources/read", { uri: "skill://meeting-prep/SKILL.md" })
    );
    const text = (read.result as { contents: { text: string }[] }).contents[0]!.text;
    const { skillMdFor } = await import("@/connectors/skills/lib/library");
    const { getSkill } = await import("@/connectors/skills/store");
    expect(text).toBe(skillMdFor((await getSkill("meeting_prep"))!));
    // The 2025 SKILL.md keeps tags as a YAML list.
    expect(frontmatterOf(text).metadata).toMatchObject({ tags: ["work"] });
  });
});

describe("SKX — resources/directory/read", () => {
  type Child = { uri: string; name: string; mimeType: string };
  async function children(uri: string, token = TOKEN_ALL): Promise<Child[]> {
    const msg = await readRpc(await modern(40, "resources/directory/read", { uri }, token));
    expect(msg.error, uri).toBeUndefined();
    const result = msg.result as { resources: Child[] } & Record<string, unknown>;
    expect(result.resultType).toBe("complete");
    expect(result.ttlMs).toBe(60_000);
    expect(result.cacheScope).toBe("private");
    return result.resources;
  }

  it("SKX-02 — lists the direct children of a skill directory, subdirectories as inode/directory", async () => {
    expect(await children("skill://meeting-prep")).toEqual([
      expect.objectContaining({
        uri: "skill://meeting-prep/SKILL.md",
        name: "meeting-prep",
        mimeType: "text/markdown",
      }),
      { uri: "skill://meeting-prep/notes", name: "notes", mimeType: "inode/directory" },
      { uri: "skill://meeting-prep/references", name: "references", mimeType: "inode/directory" },
    ]);
    expect(await children("skill://meeting-prep/references")).toEqual([
      {
        uri: "skill://meeting-prep/references/checklist.md",
        name: "checklist.md",
        mimeType: "text/markdown",
      },
    ]);
    expect((await children("skill://meeting-prep/notes"))[0]!.uri).toBe(
      "skill://meeting-prep/notes/my%20file.md"
    );
  });

  it("SKX-03 — answers -32602 for a file, an unknown directory and an out-of-scope skill", async () => {
    const cases: Array<[string, string]> = [
      ["skill://meeting-prep/SKILL.md", TOKEN_ALL],
      ["skill://meeting-prep/references/checklist.md", TOKEN_ALL],
      ["skill://meeting-prep/nope", TOKEN_ALL],
      ["skill://no-such-skill", TOKEN_ALL],
      ["skill://weekly-review", TOKEN_WORK],
    ];
    for (const [uri, token] of cases) {
      const msg = await readRpc(await modern(41, "resources/directory/read", { uri }, token));
      expect(msg.error?.code, uri).toBe(-32602);
    }
  });
});

describe("SKX-07 — native loads count as skill usage", () => {
  it("SKX-07 — reading a SKILL.md natively increments the skill's usage counter and its last use", async () => {
    const { isoWeek, readWeekUsage, readSkillLastUsed } = await import("@/core/usage");
    const count = async () =>
      (await readWeekUsage(isoWeek(), 50)).skills.find((s) => s.name === "weekly-review")?.count ??
      0;
    const before = await count();
    const t0 = Date.now();
    await readText("skill://weekly-review/SKILL.md");
    await vi.waitFor(async () => expect(await count()).toBe(before + 1));
    await vi.waitFor(async () => {
      const last = (await readSkillLastUsed())["weekly-review"];
      expect(last).toBeDefined();
      expect(Date.parse(last!)).toBeGreaterThanOrEqual(t0 - 1000);
    });
    // A bundled file is not a load.
    await readText("skill://meeting-prep/references/checklist.md");
    await new Promise((r) => setTimeout(r, 50));
    expect(await count()).toBe(before + 1);
  });
});
