/**
 * D-04 (audit v0.1.32) — a profile and an approval roundtrip, end to end,
 * against a PRODUCTION build (`next start`, see .github/workflows/test-e2e.yml).
 *
 *   1. the owner creates a profile where `skill_template_install` needs
 *      approval, and a client key bound to it (dashboard session);
 *   2. the client calls the tool: nothing runs, a preview is pending;
 *   3. the owner sees it in the approval index and approves it;
 *   4. the client calls again with the preview id: the stored call runs once;
 *      a second use of the same preview is refused.
 *
 * API-level only (Playwright's `request` fixture, no browser): fast, and
 * black-box — NO imports from src/. The dashboard session is the admin
 * cookie plus a same-origin `Origin`, as a browser page would send them;
 * decisions refuse an `Authorization` header (browserSessionStep).
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const token = process.env.MCP_AUTH_TOKEN || "test-token";

interface McpResult {
  result?: { content?: { type: string; text: string }[]; isError?: boolean };
  error?: { code: number; message: string };
}

/** The JSON-RPC message of an MCP response (JSON or a one-event SSE stream). */
async function readMcp(res: Awaited<ReturnType<APIRequestContext["post"]>>): Promise<McpResult> {
  const body = await res.text();
  const data = body
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => l.slice(6))
    .pop();
  return JSON.parse(data ?? body) as McpResult;
}

function textOf(r: McpResult): string {
  return (r.result?.content ?? []).map((c) => c.text).join("\n");
}

test.describe("D-04 profiles and approvals — E2E (production build)", () => {
  test("a profile's 'Needs approval' rule: preview, owner approval, one execution", async ({
    request,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? "http://localhost:3000").origin;
    const owner = {
      Cookie: `kebab_admin_token=${token}`,
      Origin: origin,
      "Content-Type": "application/json",
    };

    // 1. Profile + client key bound to it.
    const name = `E2E approvals ${Date.now()}`;
    const created = await request.post("/api/admin/profiles", {
      headers: owner,
      data: { name, mode: "full", rules: { skill_template_install: "approval" } },
    });
    expect(created.status(), await created.text()).toBe(201);
    const profileId = ((await created.json()) as { profile: { id: string } }).profile.id;

    const keyRes = await request.post("/api/admin/devices", {
      headers: owner,
      data: { action: "create-key", label: "E2E client", profileId },
    });
    expect(keyRes.ok(), await keyRes.text()).toBe(true);
    const key = (await keyRes.json()) as { token: string; tokenId: string; profileId: string };
    expect(key.profileId).toBe(profileId);

    const callTool = (args: Record<string, unknown>, id: number) =>
      request.post("/api/mcp", {
        headers: {
          Authorization: `Bearer ${key.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        data: {
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: "skill_template_install", arguments: args },
        },
      });

    try {
      // 2. The client's call is held for approval.
      const first = JSON.parse(textOf(await readMcp(await callTool({ name: "handoff" }, 1)))) as {
        executed: boolean;
        approval_required: boolean;
        preview_id: string;
      };
      expect(first.executed).toBe(false);
      expect(first.approval_required).toBe(true);

      // 3. The owner sees it and approves it, with the signed link.
      const index = (await (
        await request.get("/api/admin/approvals", { headers: owner })
      ).json()) as {
        pending: { id: string; tool: string; profileName: string | null; approvalUrl: string }[];
      };
      const pending = index.pending.find((p) => p.id === first.preview_id);
      expect(pending?.tool).toBe("skill_template_install");
      expect(pending?.profileName).toBe(name);
      const sig = new URL(pending!.approvalUrl).searchParams.get("sig");

      // An app's key cannot decide (browser session only).
      const byKey = await request.post(`/api/approvals/${first.preview_id}`, {
        headers: { ...owner, Authorization: `Bearer ${token}` },
        data: { decision: "approve", sig },
      });
      expect(byKey.status()).toBe(403);

      const decided = await request.post(`/api/approvals/${first.preview_id}`, {
        headers: owner,
        data: { decision: "approve", sig },
      });
      expect(decided.ok(), await decided.text()).toBe(true);

      // 4. The approved call runs once…
      const second = await readMcp(
        await callTool({ name: "handoff", preview_id: first.preview_id }, 2)
      );
      expect(second.result?.isError ?? false).toBe(false);
      expect(textOf(second)).toContain("stored (as approved by the user)");

      // …and only once.
      const third = textOf(
        await readMcp(await callTool({ name: "handoff", preview_id: first.preview_id }, 3))
      );
      expect(third).not.toContain("stored (as approved by the user)");
    } finally {
      await request.delete(`/api/admin/devices?tokenId=${key.tokenId}`, { headers: owner });
      await request.delete(`/api/admin/profiles/${encodeURIComponent(profileId)}`, {
        headers: owner,
      });
    }
  });
});
