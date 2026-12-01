/**
 * UX audit 2026-11 (U22, U24) — src/core/connector-status.ts: one status per
 * connector with a reason, and what an unattended assistant can do with it
 * (same rules as the access gate, src/core/tool-access.ts).
 */
import { describe, it, expect } from "vitest";
import {
  assistToolClass,
  classifyHealthMessage,
  connectorAssistAccess,
  connectorHealth,
} from "@/core/connector-status";
import { decideToolAccess } from "@/core/tool-access";
import type { AccessGatedTool } from "@/core/tool-access";

describe("classifyHealthMessage", () => {
  it.each([
    ["GitHub API 401: Bad credentials", "token_rejected"],
    ["invalid_grant: Token has been expired or revoked.", "token_rejected"],
    ["HTTP 403 Forbidden", "token_rejected"],
    ["GitHub token is invalid or expired", "token_rejected"],
    ["missing env: SLACK_BOT_TOKEN", "not_configured"],
    ["getaddrinfo ENOTFOUND api.notion.com", "unreachable"],
    ["fetch failed", "unreachable"],
    ["github diagnose() timed out after 5000ms", "timeout"],
    ["429 Too Many Requests", "rate_limited"],
    ["something odd", "check_failed"],
  ])("%s → %s", (msg, reason) => {
    expect(classifyHealthMessage(msg)).toBe(reason);
  });
});

describe("connectorHealth", () => {
  it("off and setup come from the registry", () => {
    expect(connectorHealth({ enabled: false, reason: "missing env: X" })).toEqual({
      state: "setup",
      reason: "not_configured",
    });
    expect(connectorHealth({ enabled: false, reason: "disabled by user" })).toEqual({
      state: "off",
    });
  });

  it("S1: a saved secret that cannot be decrypted reads as reconnect needed", () => {
    expect(
      connectorHealth({
        enabled: false,
        reason:
          "missing env: LINEAR_API_KEY (reconnect needed: the saved value cannot be decrypted with this instance's master key)",
      })
    ).toEqual({ state: "setup", reason: "reconnect_needed" });
  });

  it("an enabled connector without a check is ok", () => {
    expect(connectorHealth({ enabled: true })).toEqual({ state: "ok" });
  });

  it("the most recent check wins, and says why it failed", () => {
    const failed = { ok: false, message: "401 Unauthorized", at: 10 };
    const passed = { ok: true, at: 20 };
    expect(connectorHealth({ enabled: true, checks: [failed, passed] })).toEqual({
      state: "ok",
      checkedAt: 20,
    });
    expect(
      connectorHealth({ enabled: true, checks: [{ ...passed, at: 5 }, failed, null] })
    ).toEqual({ state: "degraded", reason: "token_rejected", checkedAt: 10 });
    expect(
      connectorHealth({ enabled: true, checks: [{ ok: false, reason: "timeout", at: 1 }] })
    ).toEqual({ state: "degraded", reason: "timeout", checkedAt: 1 });
  });
});

const read: AccessGatedTool = { name: "gmail_inbox", destructive: false };
const send: AccessGatedTool = {
  name: "gmail_send",
  destructive: true,
  effect: "outbound",
  approval: "own",
};
const draft: AccessGatedTool = { name: "gmail_draft", destructive: true, effect: "external" };
const browse: AccessGatedTool = { name: "web_browse", destructive: false, egress: true };
const del: AccessGatedTool = { name: "vault_delete", destructive: true, effect: "open" };
const vaultWrite: AccessGatedTool = {
  name: "vault_write",
  destructive: true,
  effect: "memory",
  memoryWrite: true,
};
const remember: AccessGatedTool = {
  name: "memory_remember",
  destructive: true,
  effect: "memory",
  memoryWrite: true,
};
const skillWrite: AccessGatedTool = {
  name: "skill_create",
  destructive: true,
  effect: "memory",
  memoryWrite: true,
};
const ops: AccessGatedTool = { name: "logs_read", destructive: false, adminOnly: true };

describe("assistToolClass", () => {
  it("classifies each kind of tool", () => {
    expect(assistToolClass(read, "link")).toBe("read");
    expect(assistToolClass(send, "link")).toBe("approval");
    expect(assistToolClass(send, "confirm")).toBe("never");
    expect(assistToolClass(draft, "link")).toBe("list-only");
    expect(assistToolClass(browse, "link")).toBe("list-only");
    expect(assistToolClass(del, "link")).toBe("never");
    expect(assistToolClass(vaultWrite, "link")).toBe("own-folder");
    expect(assistToolClass(remember, "link")).toBe("approval");
    expect(assistToolClass(skillWrite, "link")).toBe("never");
    expect(assistToolClass(ops, "link")).toBe("never");
  });

  it("agrees with the access gate for an assistant without a tool list", () => {
    const ctx = {
      access: "assist" as const,
      tools: null,
      approvalMode: "link" as const,
      vaultWriteZone: true,
      transportApproval: true,
    };
    for (const t of [read, send, draft, browse, del, vaultWrite, remember, skillWrite, ops]) {
      const allowed = decideToolAccess(t, ctx).allowed;
      const cls = assistToolClass(t, "link");
      // "list-only" and "never" are refused without a list; the others run.
      expect(allowed, t.name).toBe(cls === "read" || cls === "approval" || cls === "own-folder");
    }
  });
});

describe("connectorAssistAccess", () => {
  it("approval wins over read; read-only with notes in its folder; none", () => {
    expect(connectorAssistAccess(["read", "approval", "list-only"])).toEqual({
      capability: "approval",
      listOnly: 1,
      ownFolder: false,
    });
    expect(connectorAssistAccess(["read", "own-folder", "never"])).toEqual({
      capability: "read",
      listOnly: 0,
      ownFolder: true,
    });
    expect(connectorAssistAccess(["list-only", "never"])).toEqual({
      capability: "none",
      listOnly: 1,
      ownFolder: false,
    });
    expect(connectorAssistAccess([]).capability).toBe("none");
  });
});
