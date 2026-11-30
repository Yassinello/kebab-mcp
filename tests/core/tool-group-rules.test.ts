/**
 * Profiles v3 — group rules (`BrainProfile.groupRules`): one rule for the
 * "Read-only tools" or "Write tools" of a connector, so a tool the
 * connector gains later gets it too.
 *
 * In the one access gate: tool rule > group rule > mode default, and the
 * hard limits of §1.5 apply to a group rule exactly as to a tool rule (the
 * same matrix as tests/core/tool-rules.test.ts). Then the grid view, the
 * proposals and the caller metadata.
 */
import { describe, it, expect } from "vitest";
import type { AccessLevel } from "@/core/access-levels";
import {
  decideToolAccess,
  effectiveRuleOf,
  toolGroupKey,
  type AccessGatedTool,
  type ToolGateContext,
} from "@/core/tool-access";
import { describeToolState, shouldPropose, type ToolRule } from "@/core/tool-rules";
import { toolGateContext } from "@/core/tool-gate-context";
import { callerMetaForProfile, type CallerMeta } from "@/core/token-scope";
import { synthesizedDefaultProfile } from "@/core/brain-profiles";

const C = "acme";

const CLASSES = {
  plainRead: { name: "t_read", destructive: false },
  egressRead: { name: "t_fetch", destructive: false, egress: true },
  vaultWrite: { name: "vault_write", destructive: true, memoryWrite: true, effect: "memory" },
  proposal: { name: "memory_remember", destructive: true, memoryWrite: true, effect: "memory" },
  otherMemory: {
    name: "skill_template_install",
    destructive: true,
    memoryWrite: true,
    effect: "memory",
  },
  outboundOwn: { name: "t_send", destructive: true, effect: "outbound", approval: "own" },
  outboundBare: { name: "t_invite", destructive: true, effect: "outbound" },
  external: { name: "t_draft", destructive: true, effect: "external" },
  open: { name: "t_delete", destructive: true, effect: "open" },
  adminOnly: { name: "t_logs", destructive: false, adminOnly: true },
} satisfies Record<string, AccessGatedTool & { name: string }>;
type Class = keyof typeof CLASSES;
const ORDER = Object.keys(CLASSES) as Class[];
const MODES: AccessLevel[] = ["read", "memory", "assist", "full"];

/** Same table as the per-tool rules (tests/core/tool-rules.test.ts). */
const EXPECTED: Record<ToolRule, Record<AccessLevel, string>> = {
  allow: {
    read: "a a a a a a a a a x",
    memory: "a a a a a a a a a x",
    assist: "a a x a x a A a x x",
    full: "a a a a a a a a a a",
  },
  approval: {
    read: "A A A a A a A A A x",
    memory: "A A A a A a A A A x",
    assist: "A A x a x a A A x x",
    full: "A A A a A a A A A A",
  },
  blocked: {
    read: "x x x x x x x x x x",
    memory: "x x x x x x x x x x",
    assist: "x x x x x x x x x x",
    full: "x x x x x x x x x x",
  },
};

function gate(
  access: AccessLevel,
  groupRules: Record<string, ToolRule>,
  over: Partial<ToolGateContext> = {}
): ToolGateContext {
  return {
    access,
    tools: null,
    approvalMode: "link",
    transportApproval: true,
    groupRules,
    ...over,
  };
}

function outcome(tool: AccessGatedTool, ctx: ToolGateContext, connectorId = C): string {
  const d = decideToolAccess(tool, ctx, connectorId);
  return !d.allowed ? "x" : d.approval ? "A" : "a";
}

describe("group rules in the gate", () => {
  it("the group of a tool: write when it changes something, else read", () => {
    expect(toolGroupKey({ destructive: true }, "vault")).toBe("vault:write");
    expect(toolGroupKey({ destructive: false }, "vault")).toBe("vault:read");
  });

  for (const rule of ["allow", "approval", "blocked"] as const) {
    for (const mode of MODES) {
      it(`a group rule ${rule} in ${mode}: same answers (hard limits included) as a tool rule`, () => {
        const groups = { [`${C}:read`]: rule, [`${C}:write`]: rule };
        const got = ORDER.map((c) => outcome(CLASSES[c], gate(mode, groups)));
        expect(Object.fromEntries(ORDER.map((c, i) => [c, got[i]]))).toEqual(
          Object.fromEntries(ORDER.map((c, i) => [c, EXPECTED[rule][mode].split(" ")[i]]))
        );
      });
    }
  }

  it("tool rule > group rule > mode default", () => {
    const tool = CLASSES.external;
    const groups = { [`${C}:write`]: "blocked" } as const;
    expect(outcome(tool, gate("full", groups))).toBe("x");
    expect(outcome(tool, gate("full", groups, { rules: { t_draft: "allow" } }))).toBe("a");
    expect(outcome(tool, gate("full", groups, { rules: { t_draft: "approval" } }))).toBe("A");
    // Only its own connector's group, and only its own kind.
    expect(outcome(tool, gate("full", groups), "other")).toBe("a");
    expect(outcome(tool, gate("full", { [`${C}:read`]: "blocked" }))).toBe("a");
    // Without a connector id, no group applies.
    expect(decideToolAccess(tool, gate("full", groups)).allowed).toBe(true);
    expect(effectiveRuleOf(tool, gate("full", groups))).toBeUndefined();
  });

  it("a tool the connector gains later gets its group's rule", () => {
    const groups = { [`${C}:write`]: "approval" } as const;
    const later: AccessGatedTool = { name: "t_new_write", destructive: true, effect: "external" };
    expect(outcome(later, gate("full", groups))).toBe("A");
  });

  it("confirm mode: a group approval is refused like a tool approval", () => {
    const d = decideToolAccess(
      CLASSES.external,
      gate("full", { [`${C}:write`]: "approval" }, { approvalMode: "confirm" }),
      C
    );
    expect(d).toEqual({ allowed: false, reason: "approval_needs_link_mode" });
  });

  it("an allow / approval group rule counts as being on the device tool list", () => {
    const listed = gate("full", { [`${C}:read`]: "allow" }, { tools: new Set(["other"]) });
    expect(outcome(CLASSES.plainRead, listed)).toBe("a");
    expect(outcome(CLASSES.plainRead, { ...listed, groupRules: {} })).toBe("x");
  });

  it("the grid view: state follows the group; rule stays the tool's own", () => {
    const view = describeToolState(
      CLASSES.external,
      gate("full", { [`${C}:write`]: "approval" }),
      C
    );
    expect(view).toMatchObject({ state: "approval", rule: null });
    const proposes = describeToolState(
      CLASSES.proposal,
      gate("full", { "memory:write": "approval" }),
      "memory"
    );
    expect(proposes.state).toBe("approval");
  });
});

describe("group rules for the tools that propose, and the caller metadata", () => {
  const meta = (groupRules?: Record<string, ToolRule>, rules?: Record<string, ToolRule>) =>
    ({
      tokenId: "abcd1234",
      label: "x",
      profile: null,
      access: "full",
      writeAllowed: true,
      ...(groupRules ? { groupRules } : {}),
      ...(rules ? { rules } : {}),
    }) satisfies CallerMeta;

  it("a group approval makes a proposal-backed tool propose; its own rule wins", () => {
    expect(shouldPropose("memory_remember", meta({ "memory:write": "approval" }))).toBe(true);
    expect(shouldPropose("my_context_update", meta({ "context:write": "approval" }))).toBe(true);
    expect(shouldPropose("skill_propose", meta({ "context:write": "approval" }))).toBe(true);
    expect(shouldPropose("memory_remember", meta({ "context:write": "approval" }))).toBe(false);
    expect(
      shouldPropose(
        "memory_remember",
        meta({ "memory:write": "approval" }, { memory_remember: "allow" })
      )
    ).toBe(false);
  });

  it("CallerMeta and the gate context carry the profile's group rules", () => {
    const p = {
      ...synthesizedDefaultProfile(),
      groupRules: { "vault:write": "blocked" as const },
    };
    const m = callerMetaForProfile(p);
    expect(m.groupRules).toEqual({ "vault:write": "blocked" });
    expect(toolGateContext(m).groupRules).toEqual({ "vault:write": "blocked" });
    // Without group rules, the metadata is unchanged (no field).
    expect(callerMetaForProfile(synthesizedDefaultProfile())).not.toHaveProperty("groupRules");
  });
});
