/**
 * AGT-01 / AGT-03 / AGT-04 — the access gate (src/core/tool-access.ts).
 *
 * The table of personal brain spec §7.2, row by row and level by level,
 * with and without a per-token tool list, in both approval modes.
 */
import { describe, it, expect, vi } from "vitest";
import {
  accessRefusalText,
  assistClassOf,
  decideToolAccess,
  isToolAllowedForAccess,
  type AccessGatedTool,
  type ToolGateContext,
  type ToolRefusal,
} from "@/core/tool-access";
import type { AccessLevel } from "@/core/access-levels";
import { toolGateContext } from "@/core/tool-gate-context";

const LEVELS: AccessLevel[] = ["read", "memory", "assist", "full"];

/** One tool per row of the §7.2 table. */
const ROWS = {
  plainRead: { name: "t_read", destructive: false },
  egressRead: { name: "t_browse", destructive: false, egress: true },
  memory: { name: "t_note", destructive: true, memoryWrite: true, effect: "memory" },
  outboundOwn: { name: "t_send", destructive: true, effect: "outbound", approval: "own" },
  outboundBare: { name: "t_invite", destructive: true, effect: "outbound" },
  external: { name: "t_draft", destructive: true, effect: "external" },
  open: { name: "t_delete", destructive: true, effect: "open" },
  adminRead: { name: "t_logs", destructive: false, adminOnly: true },
  adminWrite: { name: "t_evict", destructive: true, adminOnly: true, effect: "open" },
} satisfies Record<string, AccessGatedTool>;

type Row = keyof typeof ROWS;

function ctx(
  access: AccessLevel,
  over: Partial<Omit<ToolGateContext, "access">> = {}
): ToolGateContext {
  return { access, tools: null, approvalMode: "link", ...over };
}

function reason(tool: AccessGatedTool, c: ToolGateContext, connector?: string): ToolRefusal | null {
  const d = decideToolAccess(tool, c, connector);
  return d.allowed ? null : d.reason;
}

describe("AGT-01 — the gate, 4 levels × each row of §7.2, without a tool list", () => {
  /** Expected answer per row: [read, memory, assist, full]. */
  const TABLE: Record<Row, [boolean, boolean, boolean, boolean]> = {
    plainRead: [true, true, true, true],
    // Egress read: an `assist` device only gets it from its tool list.
    egressRead: [true, true, false, true],
    // Memory: bounded for `assist` — refused until zones and proposals exist.
    memory: [false, true, false, true],
    // Outbound: under approval for `assist`, always.
    outboundOwn: [false, false, true, true],
    outboundBare: [false, false, false, true],
    external: [false, false, false, true],
    open: [false, false, false, true],
    adminRead: [false, false, false, true],
    adminWrite: [false, false, false, true],
  };

  for (const row of Object.keys(TABLE) as Row[]) {
    it.each(LEVELS.map((l, i) => [l, TABLE[row][i]] as const))(
      `AGT-01 — ${row} at %s → %s`,
      (level, expected) => {
        expect(isToolAllowedForAccess(ROWS[row], ctx(level))).toBe(expected);
      }
    );
  }

  it("AGT-01 — read, memory and full decide on destructive / memoryWrite / adminOnly only", () => {
    // The new declarations change nothing for the historical levels: the
    // same tool without effect / egress / approval gets the same answer.
    for (const row of Object.keys(ROWS) as Row[]) {
      const tool: AccessGatedTool = ROWS[row];
      const bare: AccessGatedTool = {
        name: tool.name,
        destructive: tool.destructive,
        memoryWrite: tool.memoryWrite,
        adminOnly: tool.adminOnly,
      };
      for (const level of ["read", "memory", "full"] as const) {
        for (const approvalMode of ["link", "confirm"] as const) {
          expect(
            isToolAllowedForAccess(tool, ctx(level, { approvalMode })),
            `${row}:${level}`
          ).toBe(isToolAllowedForAccess(bare, ctx(level, { approvalMode })));
        }
      }
    }
  });
});

describe("AGT-01 — assist and the approval mode", () => {
  it("AGT-01 — a self-gated send is allowed in link mode and refused in confirm mode", () => {
    expect(reason(ROWS.outboundOwn, ctx("assist", { approvalMode: "link" }))).toBeNull();
    expect(reason(ROWS.outboundOwn, ctx("assist", { approvalMode: "confirm" }))).toBe(
      "assist_confirm_mode"
    );
  });

  // Lot A3 (AGT-02) changed this row: an outbound tool without its own gate
  // is allowed at the TRANSPORT (which puts it under its generic approval
  // gate) in link mode; elsewhere (Custom Tools steps) it stays refused, and
  // confirm mode refuses it everywhere.
  it("AGT-02 — an outbound tool without its own approval gate: allowed under the transport gate in link mode only", () => {
    expect(
      reason(ROWS.outboundBare, ctx("assist", { approvalMode: "link", transportApproval: true }))
    ).toBeNull();
    expect(
      reason(ROWS.outboundBare, ctx("assist", { approvalMode: "confirm", transportApproval: true }))
    ).toBe("assist_confirm_mode");
    for (const approvalMode of ["link", "confirm"] as const) {
      // Outside the transport (no generic gate there), being on the tool list
      // does not lift it.
      expect(
        reason(ROWS.outboundBare, ctx("assist", { approvalMode, tools: new Set(["t_invite"]) }))
      ).toBe(approvalMode === "link" ? "assist_outbound" : "assist_confirm_mode");
    }
  });

  it("AGT-01 — the approval mode changes nothing for read, memory and full", () => {
    for (const row of Object.keys(ROWS) as Row[]) {
      for (const level of ["read", "memory", "full"] as const) {
        expect(isToolAllowedForAccess(ROWS[row], ctx(level, { approvalMode: "confirm" }))).toBe(
          isToolAllowedForAccess(ROWS[row], ctx(level, { approvalMode: "link" }))
        );
      }
    }
  });
});

describe("AGT-04 — the per-token tool list", () => {
  const ALL = new Set(Object.values(ROWS).map((t) => t.name));

  it("AGT-04 — with every tool listed, assist also gets egress reads and external writes", () => {
    const c = ctx("assist", { tools: ALL });
    expect(reason(ROWS.plainRead, c)).toBeNull();
    expect(reason(ROWS.egressRead, c)).toBeNull();
    expect(reason(ROWS.external, c)).toBeNull();
    expect(reason(ROWS.outboundOwn, c)).toBeNull();
    // Never lifted by a list:
    expect(reason(ROWS.memory, c)).toBe("assist_memory");
    expect(reason(ROWS.open, c)).toBe("assist_open");
    expect(reason(ROWS.adminRead, c)).toBe("admin_only");
    expect(reason(ROWS.adminWrite, c)).toBe("admin_only");
  });

  it.each(LEVELS)("AGT-04 — at %s, a tool that is not on the list is refused", (level) => {
    const c = ctx(level, { tools: new Set(["something_else"]) });
    for (const row of ["plainRead", "egressRead", "memory", "outboundOwn", "external"] as Row[]) {
      expect(isToolAllowedForAccess(ROWS[row], c), row).toBe(false);
    }
    expect(reason(ROWS.plainRead, c)).toBe("not_listed");
  });

  it.each(LEVELS)("AGT-04 — at %s, a list never grants more than the level", (level) => {
    const without = ctx(level);
    const withAll = ctx(level, { tools: ALL });
    for (const row of Object.keys(ROWS) as Row[]) {
      const before = isToolAllowedForAccess(ROWS[row], without);
      const after = isToolAllowedForAccess(ROWS[row], withAll);
      if (level === "assist" && (row === "egressRead" || row === "external")) {
        // The two rows the list unlocks for an unattended agent.
        expect(after, row).toBe(true);
      } else {
        expect(after, `${level}:${row}`).toBe(before);
      }
    }
  });

  it("AGT-04 — an empty list leaves only the scope-exempt core connectors", () => {
    const c = ctx("full", { tools: new Set(), exemptConnectors: new Set(["skills", "context"]) });
    expect(reason(ROWS.plainRead, c, "google")).toBe("not_listed");
    expect(reason(ROWS.plainRead, c, "skills")).toBeNull();
    expect(reason(ROWS.plainRead, c, "context")).toBeNull();
    // `admin` is core but not exempt: it needs to be listed.
    expect(reason(ROWS.plainRead, c, "admin")).toBe("not_listed");
    // No connector given = not exempt.
    expect(reason(ROWS.plainRead, c)).toBe("not_listed");
  });

  it("AGT-04 — the exemption lifts the list filter, never the assist rules", () => {
    const c = ctx("assist", { tools: new Set(), exemptConnectors: new Set(["context"]) });
    expect(reason(ROWS.plainRead, c, "context")).toBeNull();
    expect(reason(ROWS.egressRead, c, "context")).toBe("assist_egress");
    expect(reason(ROWS.external, c, "context")).toBe("assist_external");
    expect(reason(ROWS.memory, c, "context")).toBe("assist_memory");
    expect(reason(ROWS.open, c, "context")).toBe("assist_open");
  });
});

describe("AGT-03 — dynamic tools (API connections, Custom Tools)", () => {
  // The stored `destructive` flag, whatever it says, with the effect derived
  // when the manifest is built.
  const getTool = { name: "api_get", destructive: false, dynamicEffect: "read", egress: true };
  const getFlaggedWrite = { name: "api_get_w", destructive: true, dynamicEffect: "read" };
  const postFlaggedRead = { name: "api_post", destructive: false, dynamicEffect: "open" };
  const postFlaggedWrite = { name: "api_post_w", destructive: true, dynamicEffect: "open" };
  const tools = [getTool, getFlaggedWrite, postFlaggedRead, postFlaggedWrite] as AccessGatedTool[];

  it("AGT-03 — a non-GET tool is open for assist, even stored non-destructive and listed", () => {
    const listed = ctx("assist", { tools: new Set(tools.map((t) => t.name!)) });
    for (const t of [postFlaggedRead, postFlaggedWrite] as AccessGatedTool[]) {
      expect(reason(t, ctx("assist"))).toBe("assist_open");
      expect(reason(t, listed)).toBe("assist_open");
    }
  });

  it("AGT-03 — a GET tool is a read with egress for assist, whatever its stored flag", () => {
    const listed = ctx("assist", { tools: new Set(tools.map((t) => t.name!)) });
    for (const t of [getTool, getFlaggedWrite] as AccessGatedTool[]) {
      expect(assistClassOf(t)).toEqual({ effect: null, egress: true });
      expect(reason(t, ctx("assist"))).toBe("assist_egress");
      expect(reason(t, listed)).toBeNull();
    }
  });

  it("AGT-03 — read, memory and full keep deciding on the stored flag alone", () => {
    for (const t of tools) {
      expect(isToolAllowedForAccess(t, ctx("read")), t.name).toBe(!t.destructive);
      expect(isToolAllowedForAccess(t, ctx("memory")), t.name).toBe(!t.destructive);
      expect(isToolAllowedForAccess(t, ctx("full")), t.name).toBe(true);
    }
  });
});

describe("AGT-01 — defaults and refusal texts", () => {
  it("AGT-01 — a destructive tool without a declared effect is open (when in doubt)", () => {
    expect(assistClassOf({ destructive: true })).toEqual({ effect: "open", egress: false });
    expect(reason({ name: "x", destructive: true }, ctx("assist"))).toBe("assist_open");
    // A legacy memoryWrite tool without an effect is a memory write.
    expect(assistClassOf({ destructive: true, memoryWrite: true }).effect).toBe("memory");
  });

  it("AGT-01 — a bare level is accepted and is the restrictive answer for assist", () => {
    expect(isToolAllowedForAccess(ROWS.plainRead, "assist")).toBe(true);
    expect(isToolAllowedForAccess(ROWS.outboundOwn, "assist")).toBe(false);
    expect(isToolAllowedForAccess(ROWS.memory, "memory")).toBe(true);
    expect(isToolAllowedForAccess(ROWS.open, "full")).toBe(true);
  });

  it("AGT-01 — every refusal says why and what would allow it, with a text of its own for assist", () => {
    const reasons: ToolRefusal[] = [
      "admin_only",
      "not_listed",
      "read_only",
      "memory_only",
      "assist_egress",
      "assist_memory",
      "assist_outbound",
      "assist_confirm_mode",
      "assist_external",
      "assist_open",
    ];
    const levelOf = (r: ToolRefusal): AccessLevel =>
      r === "read_only" ? "read" : r === "memory_only" ? "memory" : "assist";
    const texts = reasons.map((r) => accessRefusalText("some_tool", r, levelOf(r)));
    for (const t of texts) {
      expect(t).toContain('"some_tool"');
      expect(t).toMatch(/Kebab House → AI clients|approval mode/);
    }
    // The assist texts are distinct from each other and from the historical ones.
    expect(new Set(texts).size).toBe(texts.length);
    for (const r of reasons.filter((x) => x.startsWith("assist_"))) {
      // Profiles v3 (PRF-12): the mode's label, never "unattended assistant".
      expect(accessRefusalText("t", r, "assist")).toMatch(/Asks first/);
      expect(accessRefusalText("t", r, "assist")).not.toMatch(/unattended assistant/);
    }
    expect(accessRefusalText("t", "assist_external", "assist")).toMatch(/tool list/);
    expect(accessRefusalText("t", "assist_open", "assist")).toMatch(/full access/);
    // Historical wording, unchanged.
    expect(accessRefusalText("t", "read_only", "read")).toBe(
      'Tool "t" changes things and this client can only read. The owner can change this in Kebab House → AI clients.'
    );
    expect(accessRefusalText("t", "memory_only", "memory")).toMatch(
      /can read and save to your profile, notes and skills only/
    );
    expect(accessRefusalText("t", "admin_only", "memory")).toMatch(/owner tool/);
  });
});

describe("AGT-01 — the gate context built from the caller", () => {
  const meta = (over: Record<string, unknown> = {}) =>
    ({
      tokenId: "abcd1234",
      label: "Agent",
      profile: null,
      access: "assist",
      writeAllowed: false,
      ...over,
    }) as Parameters<typeof toolGateContext>[0];

  it("AGT-01 — carries the level, the tool list and the approval mode of the instance", () => {
    const tools = new Set(["gmail_draft"]);
    const exempt = new Set(["skills"]);
    vi.stubEnv("KEBAB_APPROVAL_MODE", "");
    expect(toolGateContext(meta({ tools, toolListExempt: exempt }))).toEqual({
      access: "assist",
      tools,
      approvalMode: "link",
      exemptConnectors: exempt,
    });
    vi.stubEnv("KEBAB_APPROVAL_MODE", "confirm");
    expect(toolGateContext(meta()).approvalMode).toBe("confirm");
    // Any other value is the safe default of the instance: link.
    vi.stubEnv("KEBAB_APPROVAL_MODE", "whatever");
    expect(toolGateContext(meta()).approvalMode).toBe("link");
  });

  it("AGT-01 — no caller (loopback, server code) or a caller without a level is full, without a list", () => {
    for (const m of [
      null,
      undefined,
      { tokenId: "abcd1234" } as Parameters<typeof toolGateContext>[0],
    ]) {
      expect(toolGateContext(m)).toMatchObject({ access: "full", tools: null });
    }
  });
});

describe("AGT-08 — vault writes of an assist device need a write zone", () => {
  const vaultTool = (name: string): AccessGatedTool => ({
    name,
    destructive: true,
    memoryWrite: true,
    effect: "memory",
  });
  const ZONED = ["vault_write", "vault_append", "vault_move", "save_article"];

  it("AGT-08 — the vault write tools are allowed with a non-empty vaultWrite, refused without", () => {
    for (const name of ZONED) {
      expect(reason(vaultTool(name), ctx("assist", { vaultWriteZone: true })), name).toBeNull();
      expect(reason(vaultTool(name), ctx("assist")), name).toBe("assist_memory");
      expect(reason(vaultTool(name), ctx("assist", { vaultWriteZone: false })), name).toBe(
        "assist_memory"
      );
    }
  });

  it("AGT-08 / PRP-02 — a zone does not open other memory writes; proposals go through lot B", () => {
    // my_context_update only files a proposal at assist (PRP-02): allowed
    // when listed, zone or not.
    const c = ctx("assist", { vaultWriteZone: true, tools: new Set(["my_context_update"]) });
    expect(isToolAllowedForAccess(vaultTool("my_context_update"), c)).toBe(true);
    expect(
      reason(vaultTool("skill_template_install"), ctx("assist", { vaultWriteZone: true }))
    ).toBe("assist_memory");
    expect(reason(ROWS.memory, ctx("assist", { vaultWriteZone: true }))).toBe("assist_memory");
  });

  it("AGT-08 — vault_delete stays open: refused for assist with or without a zone", () => {
    const del: AccessGatedTool = { name: "vault_delete", destructive: true, effect: "open" };
    expect(reason(del, ctx("assist", { vaultWriteZone: true }))).toBe("assist_open");
  });

  it("AGT-08 — a tool list still applies: an unlisted vault write is refused", () => {
    const c = ctx("assist", { vaultWriteZone: true, tools: new Set(["vault_read"]) });
    expect(reason(vaultTool("vault_write"), c)).toBe("not_listed");
  });

  it("AGT-08 — the zone changes nothing for read, memory and full", () => {
    for (const level of ["read", "memory", "full"] as const) {
      for (const name of ZONED) {
        expect(isToolAllowedForAccess(vaultTool(name), ctx(level, { vaultWriteZone: true }))).toBe(
          isToolAllowedForAccess(vaultTool(name), ctx(level))
        );
      }
    }
  });

  it("AGT-08 — the gate context says whether the caller has a write zone", () => {
    const base = {
      tokenId: "abcd1234",
      label: null,
      profile: null,
      access: "assist" as const,
      writeAllowed: false,
    };
    expect(toolGateContext({ ...base, vaultWrite: ["Agents/cos/"] }).vaultWriteZone).toBe(true);
    expect(toolGateContext({ ...base, vaultWrite: [] }).vaultWriteZone).toBeUndefined();
    expect(toolGateContext(base).vaultWriteZone).toBeUndefined();
  });

  it("AGT-08 — the refusal of a vault write without a zone says how to get one", () => {
    expect(accessRefusalText("vault_write", "assist_memory", "assist")).toMatch(
      /without a vault write folder/
    );
    expect(accessRefusalText("my_context_update", "assist_memory", "assist")).toMatch(
      /cannot write there yet/
    );
  });
});
