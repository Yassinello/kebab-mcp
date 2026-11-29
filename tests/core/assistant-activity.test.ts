/**
 * UX audit 2026-11 (U20) — src/core/assistant-activity.ts and the Overview's
 * device names (src/core/device-label.ts).
 */
import { describe, it, expect } from "vitest";
import { assistantState, countToday, utcMidnight } from "@/core/assistant-activity";
import { overviewDeviceName } from "@/core/device-label";
import type { AuditEvent } from "@/core/audit";

const NOW = Date.parse("2026-11-29T15:00:00Z");
let n = 0;
function ev(over: Partial<AuditEvent>): AuditEvent {
  n++;
  return {
    id: `${n}`,
    deviceId: "dev",
    at: "2026-11-29T10:00:00Z",
    kind: "tool_call",
    outcome: "executed",
    ...over,
  };
}

describe("countToday", () => {
  it("counts today's tool calls by what they did", () => {
    const since = utcMidnight(NOW);
    const out = countToday(
      [
        ev({ tool: "gmail_inbox", effect: "read" }),
        ev({ tool: "gmail_inbox", effect: "read" }),
        ev({ tool: "vault_write", effect: "memory" }),
        ev({ tool: "memory_remember", effect: "memory" }),
        ev({ tool: "my_context_update", effect: "memory" }),
        ev({ tool: "gmail_send", effect: "outbound", outcome: "approval_requested" }),
        ev({ tool: "web_browse", effect: "read", outcome: "refused" }),
        ev({ tool: "notion_create", effect: "external", outcome: "failed" }),
        ev({ tool: "notion_create", effect: "external", outcome: "started" }),
        ev({ tool: "gmail_inbox", effect: "read", at: "2026-11-28T23:59:59Z" }),
        ev({ kind: "proposal", outcome: "created" }),
      ],
      since
    );
    expect(out).toEqual({ reads: 2, done: 1, proposed: 2, asked: 1, refused: 1, failed: 1 });
  });
});

describe("assistantState", () => {
  it("suspended and expired win; else active within 24 h of a call", () => {
    expect(assistantState({ suspendedAt: "2026-11-01T00:00:00Z" }, null, NOW)).toBe("suspended");
    expect(assistantState({ expiresAt: "2026-11-29T14:00:00Z" }, null, NOW)).toBe("expired");
    expect(assistantState({ expiresAt: "2027-01-01T00:00:00Z" }, null, NOW)).toBe("idle");
    expect(assistantState({}, "2026-11-29T09:00:00Z", NOW)).toBe("active");
    expect(assistantState({}, "2026-11-27T09:00:00Z", NOW)).toBe("idle");
  });
});

describe("overviewDeviceName", () => {
  it("uses the label, else 'Unnamed device · <first 4 of id>', never a raw token id", () => {
    expect(overviewDeviceName("Chief of staff", "dev_abcdef")).toBe("Chief of staff");
    expect(overviewDeviceName("unnamed", "a0a8c523")).toBe("Unnamed device · a0a8");
    expect(overviewDeviceName("", "a0a8c523")).toBe("Unnamed device · a0a8");
    expect(overviewDeviceName(null, "")).toBe("Unnamed device");
    expect(overviewDeviceName("AI client a0a8c523", "")).toBe("Unnamed device · a0a8");
    expect(overviewDeviceName("Unnamed client (a0a8c523)", "")).toBe("Unnamed device · a0a8");
  });
});
