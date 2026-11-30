/**
 * AGT-13 — the chief-of-staff preset (src/core/device-presets.ts).
 *
 * The preset holds rules; the tool list is materialized from the live
 * registry when the device is created. Whatever the registry contains, the
 * list never holds an `open` tool or an `egress` tool.
 */
import { describe, it, expect, beforeAll } from "vitest";
import {
  CHIEF_OF_STAFF_PRESET,
  materializePresetTools,
  presetDeviceSettings,
  presetVaultZone,
  type PresetManifest,
} from "@/core/device-presets";
import { isVaultFolder, parseDeviceEntry } from "@/core/devices";
import {
  PROPOSAL_BACKED_TOOLS,
  assistClassOf,
  decideToolAccess,
  type ToolGateContext,
} from "@/core/tool-access";
import type { ConnectorManifest, ToolDefinition } from "@/core/types";

let manifests: ConnectorManifest[] = [];
let byName = new Map<string, ToolDefinition & { pack: string }>();
let tools: string[] = [];

beforeAll(async () => {
  const { ALL_CONNECTOR_LOADERS } = await import("@/core/registry");
  manifests = await Promise.all(ALL_CONNECTOR_LOADERS.map((e) => e.loader()));
  byName = new Map(manifests.flatMap((m) => m.tools.map((t) => [t.name, { ...t, pack: m.id }])));
  tools = materializePresetTools(CHIEF_OF_STAFF_PRESET, manifests);
}, 60_000);

describe("AGT-13 — chief-of-staff preset", () => {
  it("AGT-13 — the constant: assist, 4-hour previews, the default assist ceilings", () => {
    expect(CHIEF_OF_STAFF_PRESET).toMatchObject({
      id: "chief-of-staff",
      access: "assist",
      approvalTtlSeconds: 14400,
      budgets: { outbound: 30, proposals: 100, external: 100, egress: 200, vaultWrites: 500 },
    });
  });

  it("AGT-13 — the materialized list contains no open tool and no egress tool", () => {
    expect(tools.length).toBeGreaterThan(30);
    for (const name of tools) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      const { effect, egress } = assistClassOf(tool!);
      expect(effect, name).not.toBe("open");
      expect(egress, name).toBe(false);
      expect(tool!.adminOnly, name).toBeFalsy();
    }
  });

  // Memory tools on the preset: vault writes confined to its zone (AGT-08)
  // and skill_propose / memory_remember, which never write — they file a
  // proposal (PRP-03, MEM-02).
  it("AGT-13 / PRP-03 / MEM-02 — its only memory tools are zone writes, skill_propose and memory_remember", () => {
    expect(tools.filter((n) => byName.get(n)!.effect === "memory").sort()).toEqual([
      "memory_remember",
      "skill_propose",
      "vault_append",
      "vault_write",
    ]);
    expect(PROPOSAL_BACKED_TOOLS.has("skill_propose")).toBe(true);
    expect(PROPOSAL_BACKED_TOOLS.has("memory_remember")).toBe(true);
    expect(tools).toContain("brain_proposals");
    // MEM-03: the fact reader comes with the core read rule; MEM-04 (open) never.
    expect(tools).toContain("memory_recall");
    expect(tools).not.toContain("memory_forget");
  });

  it("AGT-13 — it lists the reads, the approved sends, the calendar writes, a draft and a Notion page", () => {
    expect(tools).toEqual(
      expect.arrayContaining([
        // reads of the preset connectors and of the core ones
        "gmail_inbox",
        "gmail_read",
        "calendar_events",
        "slack_read",
        "notion_search",
        "vault_read",
        "vault_due",
        "linkedin_list_inbox",
        "my_context",
        "skill_load",
        "kebab_status",
        // sends that wait for the owner's approval
        "gmail_send",
        "gmail_reply",
        "google_chat_send_message",
        "slack_send",
        "slack_send_dm",
        // calendar writes (under the transport approval gate for `assist`)
        "calendar_create",
        "calendar_update",
        "calendar_delete",
        "calendar_rsvp",
        // third-party writes that reach nobody
        "gmail_draft",
        "notion_create",
        // writes confined to the agent's zone (AGT-08)
        "vault_write",
        "vault_append",
      ])
    );
    for (const absent of [
      "gmail_trash",
      "gmail_label",
      "notion_update",
      "vault_move",
      "vault_delete",
      "my_context_update",
      "web_browse",
      "web_act",
      "save_article",
      "linkedin_get_profile",
      "linkedin_send_message",
      "composio_action",
      "apify_run_actor",
      "github_create_issue",
      "mcp_logs",
      "mcp_cache_evict",
    ]) {
      expect(tools, absent).not.toContain(absent);
    }
  });

  it("AGT-13 — every write on the list is outbound, one of the two named external tools, a zone write or a proposal", () => {
    const writes = tools.filter((n) => byName.get(n)!.destructive);
    const external = writes.filter((n) => byName.get(n)!.effect === "external");
    expect(external.sort()).toEqual(["gmail_draft", "notion_create"]);
    const memory = writes.filter((n) => byName.get(n)!.effect === "memory");
    expect(memory.sort()).toEqual([
      "memory_remember",
      "skill_propose",
      "vault_append",
      "vault_write",
    ]);
    for (const n of writes.filter((x) => !external.includes(x) && !memory.includes(x))) {
      expect(byName.get(n)!.effect, n).toBe("outbound");
    }
  });

  it("AGT-13 — with its list, an assist device is refused nothing but the calendar writes (lot A3)", () => {
    const ctx: ToolGateContext = {
      access: "assist",
      tools: new Set(tools),
      approvalMode: "link",
      vaultWriteZone: true,
    };
    const refused = tools.filter(
      (n) => !decideToolAccess(byName.get(n)!, ctx, byName.get(n)!.pack).allowed
    );
    expect(refused.sort()).toEqual([
      "calendar_create",
      "calendar_delete",
      "calendar_rsvp",
      "calendar_update",
    ]);
  });

  it("AGT-13 — the materialized list is pinned (a connector gaining a tool is a visible diff)", () => {
    expect(tools).toMatchSnapshot();
  });

  it("AGT-13 — a rule that would list an open or egress tool throws instead of widening", () => {
    const fake = (extra: Record<string, unknown>): PresetManifest[] => [
      {
        id: "google",
        tools: [
          { name: "calendar_create", destructive: true, effect: "outbound" },
          { name: "calendar_update", destructive: true, effect: "outbound" },
          { name: "calendar_delete", destructive: true, effect: "outbound" },
          { name: "calendar_rsvp", destructive: true, effect: "outbound" },
          { name: "notion_create", destructive: true, effect: "external" },
          { name: "gmail_draft", destructive: true, effect: "external", ...extra },
        ],
      },
      {
        id: "vault",
        tools: [
          { name: "vault_write", destructive: true, effect: "memory", memoryWrite: true },
          { name: "vault_append", destructive: true, effect: "memory", memoryWrite: true },
        ],
      },
      // Lot B: the preset also names skill_propose (a proposal-backed memory tool).
      {
        id: "context",
        tools: [{ name: "skill_propose", destructive: true, effect: "memory", memoryWrite: true }],
      },
      // Lot C: and memory_remember (proposal-backed at assist).
      {
        id: "memory",
        tools: [
          { name: "memory_remember", destructive: true, effect: "memory", memoryWrite: true },
        ],
      },
    ];
    expect(materializePresetTools(CHIEF_OF_STAFF_PRESET, fake({}))).toContain("gmail_draft");
    expect(() => materializePresetTools(CHIEF_OF_STAFF_PRESET, fake({ effect: "open" }))).toThrow(
      /open or egress tool: gmail_draft/
    );
    expect(() => materializePresetTools(CHIEF_OF_STAFF_PRESET, fake({ egress: true }))).toThrow(
      /open or egress tool: gmail_draft/
    );
    // A destructive tool that lost its effect is open (when in doubt).
    expect(() =>
      materializePresetTools(CHIEF_OF_STAFF_PRESET, fake({ effect: undefined }))
    ).toThrow(/open or egress tool/);
    expect(() => materializePresetTools(CHIEF_OF_STAFF_PRESET, [])).toThrow(/unknown tool/);
  });

  it("AGT-13 — egress reads, operator tools and unapproved sends of a preset connector are left out", () => {
    const names = materializePresetTools({ ...CHIEF_OF_STAFF_PRESET, extraTools: [] }, [
      {
        id: "slack",
        tools: [
          { name: "s_read", destructive: false },
          { name: "s_fetch", destructive: false, egress: true },
          { name: "s_admin", destructive: false, adminOnly: true },
          { name: "s_send", destructive: true, effect: "outbound", approval: "own" },
          { name: "s_post", destructive: true, effect: "outbound" },
          { name: "s_delete", destructive: true, effect: "open" },
          { name: "s_note", destructive: true, effect: "memory", memoryWrite: true },
        ],
      },
      // Not a preset connector: nothing of it is listed.
      { id: "github", tools: [{ name: "g_read", destructive: false }] },
      // Unipile: reads only, its sends are not on the preset.
      {
        id: "unipile",
        tools: [
          { name: "u_read", destructive: false },
          { name: "u_send", destructive: true, effect: "outbound", approval: "own" },
        ],
      },
    ]);
    expect(names).toEqual(["s_read", "s_send", "u_read"]);
  });

  it("AGT-13 — the write zone is Agents/<name>/", () => {
    expect(presetVaultZone("Chief of Staff")).toBe("Agents/chief-of-staff/");
    expect(presetVaultZone("  Élodie's CoS! ")).toBe("Agents/elodie-s-cos/");
    expect(isVaultFolder(presetVaultZone("cos"))).toBe(true);
    expect(() => presetVaultZone("!!!")).toThrow(/Invalid name/);
  });

  it("AGT-13 — the device settings carry the preset and form a valid entry", async () => {
    const settings = await presetDeviceSettings(CHIEF_OF_STAFF_PRESET, "Chief of staff");
    expect(settings).toMatchObject({
      label: "Chief of staff",
      access: "assist",
      vaultWrite: ["Agents/chief-of-staff/"],
      approvalTtlSeconds: 14400,
      budgets: CHIEF_OF_STAFF_PRESET.budgets,
    });
    // Same rules, same registry: the same list as the direct materialization.
    expect(settings.tools).toEqual(tools);
    const { label, ...rest } = settings;
    const state = parseDeviceEntry(
      JSON.stringify({ label, createdAt: "2026-11-29T00:00:00Z", managed: true, ...rest })
    );
    expect(state.kind).toBe("ok");
  });

  it("AGT-13 — a work folder chosen by the owner replaces Agents/<name>/, normalised", async () => {
    const captain = await presetDeviceSettings(CHIEF_OF_STAFF_PRESET, "Captain", "Captain");
    expect(captain.vaultWrite).toEqual(["Captain/"]);
    // Everything else is the preset, unchanged.
    const byDefault = await presetDeviceSettings(CHIEF_OF_STAFF_PRESET, "Captain");
    expect(byDefault.vaultWrite).toEqual(["Agents/captain/"]);
    expect({ ...captain, vaultWrite: null }).toEqual({ ...byDefault, vaultWrite: null });

    const nested = await presetDeviceSettings(CHIEF_OF_STAFF_PRESET, "Captain", " /Work//Cap/ ");
    expect(nested.vaultWrite).toEqual(["Work/Cap/"]);
    // A name without a letter or a digit has no slug, but a chosen folder needs none.
    expect((await presetDeviceSettings(CHIEF_OF_STAFF_PRESET, "!!!", "Bot/")).vaultWrite).toEqual([
      "Bot/",
    ]);
    const { label, ...rest } = captain;
    const state = parseDeviceEntry(
      JSON.stringify({ label, createdAt: "2026-11-29T00:00:00Z", managed: true, ...rest })
    );
    expect(state.kind).toBe("ok");
  });

  it("AGT-13 — a work folder that is not a valid zone folder is refused, never fixed", async () => {
    for (const bad of [
      "",
      "  ",
      "/",
      "../Captain",
      "Captain/../Memory",
      "a\\b",
      "a%2Fb",
      "a/ /b",
    ]) {
      await expect(presetDeviceSettings(CHIEF_OF_STAFF_PRESET, "Captain", bad)).rejects.toThrow(
        /^Invalid work folder/
      );
    }
    await expect(
      presetDeviceSettings(CHIEF_OF_STAFF_PRESET, "Captain", `${"x".repeat(300)}/`)
    ).rejects.toThrow(/^Invalid work folder/);
  });
});

describe("Review — a new Asks first profile vs a legacy chief-of-staff device", () => {
  // Same gate, two starting points: the legacy device (the materialized
  // list) and a profile created today (no list, the preset's rules).
  const common = {
    access: "assist" as const,
    approvalMode: "link" as const,
    vaultWriteZone: true,
    transportApproval: true,
  };

  it("the profile keeps every tool the device had, with the same approval", async () => {
    const { getScopeExemptConnectorIds } = await import("@/core/token-scope");
    const { presetRulesOverMode } = await import("@/core/device-presets");
    const rules = presetRulesOverMode(CHIEF_OF_STAFF_PRESET, manifests);
    expect(rules).toEqual({
      gmail_draft: "allow",
      notion_create: "allow",
      save_article: "blocked",
    });
    const device: ToolGateContext = {
      ...common,
      tools: new Set(tools),
      exemptConnectors: new Set(getScopeExemptConnectorIds()),
    };
    const profile: ToolGateContext = { ...common, tools: null, rules };
    for (const m of manifests) {
      for (const t of m.tools) {
        const before = decideToolAccess(t, device, m.id);
        const after = decideToolAccess(t, profile, m.id);
        if (before.allowed) {
          expect(after, `${m.id}:${t.name}`).toEqual(before);
        } else if (after.allowed) {
          // What the profile adds is the mode's own default: a read, or an
          // outbound tool under the owner's approval — never an external
          // write, an open tool or an egress one.
          const { effect, egress } = assistClassOf(t);
          expect(egress, t.name).toBe(false);
          expect([null, "outbound", "memory"], t.name).toContain(effect);
          if (effect === "outbound")
            expect(after.approval || t.approval === "own", t.name).toBe(true);
        }
      }
    }
  });
});
