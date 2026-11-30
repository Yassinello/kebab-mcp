/**
 * Profiles v3 (docs/specs/profiles-cdc.md §1.4, §1.5) — PRF-04: the per-tool
 * rules of a profile in the one access gate.
 *
 * The matrix: 4 modes × (no rule + 3 rules) × each tool class, with the
 * expected answer written out (x = refused, a = allowed, A = allowed under
 * the owner's approval). Then the hard limits (`ruleViolation`), the grid
 * view (`describeToolState`), `shouldPropose`, and the refusal texts.
 */
import { describe, it, expect } from "vitest";
import type { AccessLevel } from "@/core/access-levels";
import {
  accessRefusalText,
  decideToolAccess,
  isToolAllowedForAccess,
  needsTransportApproval,
  type AccessGatedTool,
  type ToolGateContext,
} from "@/core/tool-access";
import {
  TOOL_RULES,
  describeToolState,
  isToolRule,
  ruleViolation,
  shouldPropose,
  type ToolRule,
} from "@/core/tool-rules";
import type { CallerMeta } from "@/core/token-scope";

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
const CLASS_ORDER = Object.keys(CLASSES) as Class[];
const MODES: AccessLevel[] = ["read", "memory", "assist", "full"];
type Outcome = "x" | "a" | "A";
type RuleCase = ToolRule | "none";

/**
 * Expected answer, in CLASS_ORDER:
 * plainRead egressRead vaultWrite proposal otherMemory outboundOwn
 * outboundBare external open adminOnly
 */
const EXPECTED: Record<RuleCase, Record<AccessLevel, string>> = {
  none: {
    read: "a a x x x x x x x x",
    memory: "a a a a a x x x x x",
    assist: "a x x a x a A x x x",
    full: "a a a a a a a a a a",
  },
  allow: {
    read: "a a a a a a a a a x",
    memory: "a a a a a a a a a x",
    // vault without a folder, brain writes, open and owner tools are hard
    // limits (the mode's default applies); outbound stays under approval.
    assist: "a a x a x a A a x x",
    full: "a a a a a a a a a a",
  },
  approval: {
    // A tool that proposes or has its own gate gets no second approval.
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

function ctx(
  access: AccessLevel,
  rule: RuleCase,
  over: Partial<Omit<ToolGateContext, "access">> = {}
): ToolGateContext {
  const rules: Record<string, ToolRule> = {};
  if (rule !== "none") for (const c of CLASS_ORDER) rules[CLASSES[c].name] = rule;
  return {
    access,
    tools: null,
    approvalMode: "link",
    transportApproval: true,
    ...(rule !== "none" ? { rules } : {}),
    ...over,
  };
}

function outcome(tool: AccessGatedTool, c: ToolGateContext): Outcome {
  const d = decideToolAccess(tool, c);
  return !d.allowed ? "x" : d.approval ? "A" : "a";
}

describe("PRF-04 — the matrix: 4 modes × 3 rules × tool classes", () => {
  for (const rule of ["none", "allow", "approval", "blocked"] as const) {
    for (const mode of MODES) {
      it(`PRF-04 — ${mode} with rule ${rule}`, () => {
        const want = EXPECTED[rule][mode].split(" ");
        const got = CLASS_ORDER.map((c) => outcome(CLASSES[c], ctx(mode, rule)));
        expect(Object.fromEntries(CLASS_ORDER.map((c, i) => [c, got[i]]))).toEqual(
          Object.fromEntries(CLASS_ORDER.map((c, i) => [c, want[i]]))
        );
        // Listing (isToolAllowedForAccess) and calling (decideToolAccess) agree.
        for (const c of CLASS_ORDER) {
          expect(isToolAllowedForAccess(CLASSES[c], ctx(mode, rule)), c).toBe(
            decideToolAccess(CLASSES[c], ctx(mode, rule)).allowed
          );
        }
      });
    }
  }

  it("PRF-04 — no rule: the historical decision, approval = needsTransportApproval", () => {
    for (const mode of MODES) {
      for (const c of CLASS_ORDER) {
        const d = decideToolAccess(CLASSES[c], ctx(mode, "none"));
        if (d.allowed) {
          expect(d.approval, `${mode}:${c}`).toBe(needsTransportApproval(CLASSES[c], mode));
        }
      }
    }
  });

  it("PRF-04 — a blocked rule refuses with blocked_by_profile, at every level", () => {
    for (const mode of MODES) {
      for (const c of CLASS_ORDER) {
        expect(decideToolAccess(CLASSES[c], ctx(mode, "blocked"))).toEqual({
          allowed: false,
          reason: "blocked_by_profile",
        });
      }
    }
  });

  it("PRF-04 — assist with a vault write folder: allow writes directly, approval asks", () => {
    const zone = { vaultWriteZone: true };
    expect(outcome(CLASSES.vaultWrite, ctx("assist", "allow", zone))).toBe("a");
    expect(outcome(CLASSES.vaultWrite, ctx("assist", "approval", zone))).toBe("A");
    expect(outcome(CLASSES.vaultWrite, ctx("assist", "none", zone))).toBe("a");
  });

  it("PRF-04 — confirm mode: an approval rule is refused (approval_needs_link_mode)", () => {
    const confirm = { approvalMode: "confirm" as const };
    for (const mode of MODES) {
      for (const c of ["plainRead", "external", "outboundBare", "outboundOwn"] as const) {
        expect(
          decideToolAccess(CLASSES[c], ctx(mode, "approval", confirm)),
          `${mode}:${c}`
        ).toEqual({ allowed: false, reason: "approval_needs_link_mode" });
      }
      // A tool that proposes needs no approval link.
      expect(outcome(CLASSES.proposal, ctx(mode, "approval", confirm))).toBe("a");
    }
    // Another hard limit first: the mode's default (here: owner tool).
    expect(decideToolAccess(CLASSES.adminOnly, ctx("read", "approval", confirm))).toEqual({
      allowed: false,
      reason: "admin_only",
    });
  });

  it("PRF-04 — an allow / approval rule counts as being on the device tool list", () => {
    const list = { tools: new Set<string>(["t_read"]) };
    expect(decideToolAccess(CLASSES.external, ctx("full", "none", list))).toEqual({
      allowed: false,
      reason: "not_listed",
    });
    expect(outcome(CLASSES.external, ctx("full", "allow", list))).toBe("a");
    expect(outcome(CLASSES.external, ctx("full", "approval", list))).toBe("A");
    expect(outcome(CLASSES.external, ctx("assist", "allow", list))).toBe("a");
    // A rule that breaks a hard limit does not list the tool.
    expect(decideToolAccess(CLASSES.open, ctx("assist", "allow", list))).toEqual({
      allowed: false,
      reason: "not_listed",
    });
  });

  it("PRF-04 — without the transport (Custom Tools), an approval rule still says approval", () => {
    const steps = { transportApproval: false };
    // The mode's default for assist stays refused (historical)…
    expect(decideToolAccess(CLASSES.outboundBare, ctx("assist", "none", steps))).toEqual({
      allowed: false,
      reason: "assist_outbound",
    });
    // …and a rule's approval is reported for the runner to refuse.
    expect(outcome(CLASSES.outboundBare, ctx("full", "approval", steps))).toBe("A");
  });

  it("PRF-04 — a rule only applies to its own tool", () => {
    const c: ToolGateContext = { ...ctx("read", "none"), rules: { t_draft: "allow" } };
    expect(outcome(CLASSES.external, c)).toBe("a");
    expect(outcome(CLASSES.open, c)).toBe("x");
  });
});

describe("PRF-04 — ruleViolation: the hard limits of §1.5", () => {
  const link = { approvalMode: "link" as const, vaultWriteZone: false };

  it("PRF-04 — the three rule values", () => {
    expect(TOOL_RULES).toEqual(["allow", "approval", "blocked"]);
    expect(TOOL_RULES.every(isToolRule)).toBe(true);
    expect(isToolRule("always")).toBe(false);
  });

  it("PRF-04 — blocked is always valid", () => {
    for (const mode of MODES) {
      for (const c of CLASS_ORDER) {
        expect(ruleViolation(CLASSES[c], mode, "blocked", link)).toBeNull();
      }
    }
  });

  it("PRF-04 — 1. an owner tool is never allowed nor under approval outside full", () => {
    for (const mode of ["read", "memory", "assist"] as const) {
      for (const rule of ["allow", "approval"] as const) {
        expect(ruleViolation(CLASSES.adminOnly, mode, rule, link)).toMatch(/Owner tool/);
      }
    }
    expect(ruleViolation(CLASSES.adminOnly, "full", "allow", link)).toBeNull();
    expect(ruleViolation(CLASSES.adminOnly, "full", "approval", link)).toBeNull();
  });

  it("PRF-04 — 2. Asks first: open, outbound, notes, brain writes", () => {
    expect(ruleViolation(CLASSES.open, "assist", "allow", link)).toMatch(/without limits/);
    expect(ruleViolation(CLASSES.open, "assist", "approval", link)).toMatch(/without limits/);
    expect(ruleViolation(CLASSES.outboundBare, "assist", "allow", link)).toMatch(/other people/);
    expect(ruleViolation(CLASSES.outboundOwn, "assist", "allow", link)).toMatch(/other people/);
    expect(ruleViolation(CLASSES.outboundBare, "assist", "approval", link)).toBeNull();
    expect(ruleViolation(CLASSES.vaultWrite, "assist", "allow", link)).toMatch(/working folder/);
    expect(
      ruleViolation(CLASSES.vaultWrite, "assist", "allow", { ...link, vaultWriteZone: true })
    ).toBeNull();
    expect(ruleViolation(CLASSES.otherMemory, "assist", "allow", link)).toMatch(
      /cannot make a proposal/
    );
    expect(ruleViolation(CLASSES.otherMemory, "assist", "approval", link)).toMatch(
      /cannot make a proposal/
    );
    expect(ruleViolation(CLASSES.proposal, "assist", "allow", link)).toMatch(/proposal/);
    expect(ruleViolation(CLASSES.proposal, "assist", "approval", link)).toBeNull();
    // External and egress tools have no hard limit in Asks first.
    expect(ruleViolation(CLASSES.external, "assist", "allow", link)).toBeNull();
    expect(ruleViolation(CLASSES.egressRead, "assist", "allow", link)).toBeNull();
    // Other modes: no limit on these.
    for (const mode of ["read", "memory", "full"] as const) {
      expect(ruleViolation(CLASSES.open, mode, "allow", link)).toBeNull();
      expect(ruleViolation(CLASSES.outboundBare, mode, "allow", link)).toBeNull();
    }
  });

  it("PRF-04 — 3. confirm mode: Needs approval is impossible", () => {
    const confirm = { approvalMode: "confirm" as const, vaultWriteZone: false };
    expect(ruleViolation(CLASSES.plainRead, "full", "approval", confirm)).toMatch(
      /KEBAB_APPROVAL_MODE=confirm/
    );
    expect(ruleViolation(CLASSES.outboundOwn, "full", "approval", confirm)).toMatch(/confirm/);
    expect(ruleViolation(CLASSES.plainRead, "full", "allow", confirm)).toBeNull();
    expect(ruleViolation(CLASSES.proposal, "full", "approval", confirm)).toBeNull();
  });
});

describe("PRF-04 — describeToolState: the permission grid", () => {
  it("PRF-04 — states follow the gate; stored rule; own approval", () => {
    expect(describeToolState(CLASSES.plainRead, ctx("full", "none"))).toEqual({
      state: "allow",
      rule: null,
      locked: false,
      lockReason: null,
      ownApproval: false,
      unavailable: {},
    });
    expect(describeToolState(CLASSES.plainRead, ctx("full", "approval"))).toMatchObject({
      state: "approval",
      rule: "approval",
    });
    expect(describeToolState(CLASSES.plainRead, ctx("full", "blocked"))).toMatchObject({
      state: "blocked",
      rule: "blocked",
      locked: false,
    });
    // A send tool with its own gate: "Review before sending" in link mode…
    expect(describeToolState(CLASSES.outboundOwn, ctx("full", "allow"))).toMatchObject({
      state: "approval",
      ownApproval: true,
    });
    // …and none in confirm mode.
    expect(
      describeToolState(CLASSES.outboundOwn, ctx("full", "none", { approvalMode: "confirm" }))
    ).toMatchObject({ state: "allow", unavailable: { approval: expect.any(String) } });
    // A tool that proposes, for Asks first.
    expect(describeToolState(CLASSES.proposal, ctx("assist", "none"))).toMatchObject({
      state: "approval",
      unavailable: { allow: expect.any(String) },
      locked: false,
    });
    expect(describeToolState(CLASSES.proposal, ctx("full", "approval")).state).toBe("approval");
    expect(describeToolState(CLASSES.proposal, ctx("full", "none")).state).toBe("allow");
  });

  it("PRF-04 — locked when blocked is the only value the owner may pick", () => {
    for (const [c, mode] of [
      ["open", "assist"],
      ["otherMemory", "assist"],
      ["vaultWrite", "assist"],
      ["adminOnly", "read"],
      ["adminOnly", "memory"],
      ["adminOnly", "assist"],
    ] as const) {
      const v = describeToolState(CLASSES[c], ctx(mode, "none"));
      expect(v.locked, `${mode}:${c}`).toBe(true);
      expect(v.state).toBe("blocked");
      expect(v.lockReason).toEqual(expect.any(String));
    }
    // Outbound in Asks first: "allow" is impossible, but not locked.
    const bare = describeToolState(CLASSES.outboundBare, ctx("assist", "none"));
    expect(bare).toMatchObject({ state: "approval", locked: false, lockReason: null });
    expect(bare.unavailable.allow).toMatch(/other people/);
    // Confirm mode + outbound in Asks first: locked, the reason says why.
    const confirmed = describeToolState(
      CLASSES.outboundBare,
      ctx("assist", "none", { approvalMode: "confirm" })
    );
    expect(confirmed).toMatchObject({ state: "blocked", locked: true });
    expect(confirmed.lockReason).toMatch(/confirm/);
    // A rule that breaks a limit is shown stored, with the mode's state.
    expect(describeToolState(CLASSES.open, ctx("assist", "allow"))).toMatchObject({
      state: "blocked",
      rule: "allow",
      locked: true,
    });
  });
});

describe("PRF-05 — shouldPropose", () => {
  const meta = (access: AccessLevel, rules?: Record<string, ToolRule>): CallerMeta => ({
    tokenId: "abcd1234",
    label: "x",
    profile: null,
    access,
    writeAllowed: access === "full",
    ...(rules ? { rules } : {}),
  });

  it("PRF-05 — assist, or the rule approval for that tool", () => {
    expect(shouldPropose("my_context_update", meta("assist"))).toBe(true);
    expect(shouldPropose("my_context_update", meta("full"))).toBe(false);
    expect(shouldPropose("memory_remember", meta("memory"))).toBe(false);
    expect(
      shouldPropose("my_context_update", meta("full", { my_context_update: "approval" }))
    ).toBe(true);
    expect(shouldPropose("memory_remember", meta("memory", { memory_remember: "approval" }))).toBe(
      true
    );
    expect(shouldPropose("memory_remember", meta("full", { my_context_update: "approval" }))).toBe(
      false
    );
    expect(shouldPropose("memory_remember", meta("full", { memory_remember: "allow" }))).toBe(
      false
    );
    expect(shouldPropose("memory_remember", null)).toBe(false);
  });
});

describe("PRF-04 — refusal texts", () => {
  it("PRF-04 — blocked_by_profile names the profile and Profiles", () => {
    const t = accessRefusalText("gmail_send", "blocked_by_profile", "full", "Captain");
    expect(t).toBe(
      'Tool "gmail_send" is blocked by this client\'s profile "Captain". The owner can change it in Kebab House → Profiles.'
    );
    expect(accessRefusalText("x", "blocked_by_profile", "full")).toBe(
      'Tool "x" is blocked by this client\'s profile. The owner can change it in Kebab House → Profiles.'
    );
  });

  it("Review — a mode-hidden tool of a profiled client names the profile, its mode and Profiles", () => {
    expect(accessRefusalText("vault_write", "read_only", "read", "Captain")).toBe(
      'Tool "vault_write" changes things, and this client\'s profile "Captain" (Read only) can only read. The owner can change it in Kebab House → Profiles.'
    );
    expect(accessRefusalText("t", "memory_only", "memory", "Notes")).toMatch(
      /profile "Notes" \(Notes only\) can read and save to About you/
    );
    expect(accessRefusalText("t", "admin_only", "assist", "Bot")).toMatch(
      /profile "Bot" \(Asks first\) does not act directly.*Kebab House → Profiles/
    );
    expect(accessRefusalText("t", "assist_open", "assist", "Bot")).toMatch(
      /profile "Bot" asks first.*Kebab House → Profiles/
    );
    expect(accessRefusalText("t", "not_listed", "assist", "Bot")).toMatch(
      /tool list of this client's profile "Bot".*Profiles/
    );
  });

  it("PRF-04 — approval_needs_link_mode explains confirm mode", () => {
    const t = accessRefusalText("t_read", "approval_needs_link_mode", "full", "captain");
    expect(t).toMatch(/KEBAB_APPROVAL_MODE=confirm/);
    expect(t).toMatch(/Needs approval/);
    expect(t).toMatch(/Kebab House → Profiles/);
  });

  it("PRF-12 — no refusal text says 'unattended assistant'", () => {
    const reasons = [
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
      "blocked_by_profile",
      "approval_needs_link_mode",
    ] as const;
    for (const r of reasons) {
      expect(accessRefusalText("vault_write", r, "assist")).not.toMatch(/unattended/i);
      expect(accessRefusalText("t", r, "assist")).not.toMatch(/unattended/i);
    }
  });
});
