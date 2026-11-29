/**
 * AGT-02 — the device binding of a preview applies to the tools that carry
 * their own approval gate too (gmail_send, slack_send… through
 * `offerApproval` / `executeApproved`), and the per-device lifetime.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeApproved, offerApproval, readEnvelope } from "@/core/approval-gate";
import { decide, getPreview } from "@/core/approvals";
import { flushKVWrites, resetKVStoreCache } from "@/core/kv-store";
import { flushAuditWrites } from "@/core/audit";
import { runWithCallerMeta, type CallerMeta } from "@/core/token-scope";
import type { ToolResult } from "@/core/types";

let tmp: string;
const prevKv = process.env["MYMCP_KV_PATH"];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-gate-dev-"));
  process.env["MYMCP_KV_PATH"] = path.join(tmp, "kv.json");
  vi.stubEnv("KEBAB_PUBLIC_URL", "https://kebab.test");
  resetKVStoreCache();
});

afterEach(async () => {
  await flushAuditWrites();
  await flushKVWrites();
  if (prevKv === undefined) delete process.env["MYMCP_KV_PATH"];
  else process.env["MYMCP_KV_PATH"] = prevKv;
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true });
});

const meta = (deviceId: string, over: Partial<CallerMeta> = {}): CallerMeta => ({
  tokenId: deviceId.slice(-8).padStart(8, "0"),
  label: deviceId,
  profile: null,
  access: "full",
  writeAllowed: true,
  deviceId,
  ...over,
});

const summary = { account: "me", recipient: "bob", text: "Hello", details: {} };

async function preview(m: CallerMeta): Promise<string> {
  const res = await runWithCallerMeta(m, () =>
    offerApproval({ tool: "gmail_send", args: { to: "bob", body: "Hello" }, summary, base: {} })
  );
  return String(readEnvelope(res)!.preview_id);
}

describe("AGT-02 — own-gated tools: the preview belongs to its device", () => {
  it("AGT-02 — another device is refused, the requesting device executes once", async () => {
    const id = await preview(meta("dev_alpha01"));
    await decide(id, "approve");
    const run = vi.fn(
      async (): Promise<ToolResult> => ({
        content: [{ type: "text", text: JSON.stringify({ sent: true }) }],
      })
    );
    const other = await runWithCallerMeta(meta("dev_beta002"), () =>
      executeApproved("gmail_send", id, {}, run)
    );
    expect(readEnvelope(other)).toMatchObject({ error: "error_approval_other_device" });
    expect(run).not.toHaveBeenCalled();
    const mine = await runWithCallerMeta(meta("dev_alpha01"), () =>
      executeApproved("gmail_send", id, {}, run)
    );
    expect(readEnvelope(mine)).toMatchObject({ sent: true });
    expect(run).toHaveBeenCalledWith({ to: "bob", body: "Hello" });
  });

  it("AGT-02 — approvalTtlSeconds of the device sets the lifetime; the default stays 15 minutes", async () => {
    const long = await preview(meta("dev_alpha01", { approvalTtlSeconds: 3600 }));
    const rec = (await getPreview(long))!;
    expect(rec.expiresAt - rec.createdAt).toBe(3600 * 1000);
    const short = await preview(meta("dev_alpha01"));
    const rec2 = (await getPreview(short))!;
    expect(rec2.expiresAt - rec2.createdAt).toBe(900 * 1000);
  });

  it("AGT-02 — an own-gated send keeps giving its link to a full device (unchanged)", async () => {
    const res = await runWithCallerMeta(meta("dev_alpha01"), () =>
      offerApproval({ tool: "gmail_send", args: { to: "bob" }, summary, base: {} })
    );
    expect(readEnvelope(res)!.approval_url).toMatch(/^https:\/\/kebab\.test\/approve\//);
  });
});
