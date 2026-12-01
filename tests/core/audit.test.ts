/**
 * AGT-07 — the device audit (src/core/audit.ts) and the approval index
 * (src/core/approvals.ts), on a real filesystem KV:
 *   - one key per event, `audit:<deviceId>:<ts>-<rand>`, in the ROOT
 *     namespace (a tenant context changes nothing);
 *   - re-read from a FRESH store (another process, after a redeploy);
 *   - no argument, no message text in an event or in the index;
 *   - retentions: writes, approvals and refusals 90 days, reads 14 days;
 *     index 30 days after the preview's expiry;
 *   - reject no longer erases the trace;
 *   - keyed by the stable deviceId, which survives token rotation;
 *   - excluded from the full export and the backup.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AUDIT_LONG_RETENTION_SECONDS,
  AUDIT_READ_RETENTION_SECONDS,
  auditKey,
  auditRetentionSeconds,
  auditTargetOf,
  flushAuditWrites,
  listAuditEvents,
  writeAuditEvent,
} from "@/core/audit";
import { getKVStore, resetKVStoreCache, flushKVWrites } from "@/core/kv-store";
import { runWithTenant } from "@/core/request-context";
import {
  APPROVAL_INDEX_RETENTION_SECONDS,
  consume,
  createPreview,
  decide,
  getApprovalIndexEntry,
  getPreview,
  listApprovalIndex,
} from "@/core/approvals";
import { isEphemeralKey } from "@/core/backup";
import { isExcludedFromExport } from "@/core/full-export";

let tmp: string;
const prevKv = process.env["MYMCP_KV_PATH"];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kebab-audit-"));
  process.env["MYMCP_KV_PATH"] = path.join(tmp, "kv.json");
  resetKVStoreCache();
});

afterEach(async () => {
  await flushAuditWrites();
  await flushKVWrites();
  vi.useRealTimers();
  if (prevKv === undefined) delete process.env["MYMCP_KV_PATH"];
  else process.env["MYMCP_KV_PATH"] = prevKv;
  resetKVStoreCache();
  await fs.rm(tmp, { recursive: true, force: true });
});

const summary = {
  account: "me@example.com",
  recipient: "bob@example.com",
  text: "SECRET MESSAGE BODY",
  details: { subject: "Top secret subject" },
};

describe("AGT-07 — audit events", () => {
  it("AGT-07 — one key per event, audit:<deviceId>:<ts>-<rand>, re-read from a fresh store", async () => {
    const e = await writeAuditEvent({
      deviceId: "dev_abc123",
      kind: "tool_call",
      tool: "vault_write",
      effect: "memory",
      outcome: "started",
      target: "Agents/cos/today.md",
    });
    expect(e.id).toMatch(/^\d{13}-[0-9a-f]{8}$/);
    expect(auditKey("dev_abc123", e.id)).toBe(`audit:dev_abc123:${e.id}`);
    await writeAuditEvent({ deviceId: "dev_abc123", kind: "egress", outcome: "reached" });
    await writeAuditEvent({ deviceId: "dev_other", kind: "egress", outcome: "reached" });
    await flushKVWrites();

    // A brand-new store on the same file: what another lambda would read.
    resetKVStoreCache();
    const fresh = getKVStore();
    const keys = (await fresh.list("audit:")).sort();
    expect(keys).toHaveLength(3);
    for (const k of keys) expect(k).toMatch(/^audit:dev_[a-z0-9]+:\d{13}-[0-9a-f]{8}$/);
    const mine = await listAuditEvents({ deviceId: "dev_abc123", kv: fresh });
    expect(mine.map((x) => x.kind).sort()).toEqual(["egress", "tool_call"]);
    expect(mine.find((x) => x.kind === "tool_call")).toMatchObject({
      tool: "vault_write",
      effect: "memory",
      outcome: "started",
      target: "Agents/cos/today.md",
    });
    expect(await listAuditEvents({ kv: fresh })).toHaveLength(3);
  });

  it("AGT-07 — the ROOT namespace: a tenant context writes and reads the same trail", async () => {
    await runWithTenant("acme", () =>
      writeAuditEvent({ deviceId: "dev_t", kind: "tool_call", outcome: "refused" })
    );
    const raw = await getKVStore().list("audit:");
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatch(/^audit:dev_t:/);
    expect(await runWithTenant("other", () => listAuditEvents({ deviceId: "dev_t" }))).toHaveLength(
      1
    );
  });

  it("AGT-07 — retentions: writes, approvals and refusals 90 days, reads 14 days (TTL + re-check)", async () => {
    expect(AUDIT_LONG_RETENTION_SECONDS).toBe(90 * 86_400);
    expect(AUDIT_READ_RETENTION_SECONDS).toBe(14 * 86_400);
    expect(auditRetentionSeconds({ kind: "tool_call", effect: "read", outcome: "executed" })).toBe(
      14 * 86_400
    );
    expect(auditRetentionSeconds({ kind: "tool_call", effect: "read", outcome: "refused" })).toBe(
      90 * 86_400
    );
    expect(
      auditRetentionSeconds({ kind: "tool_call", effect: "outbound", outcome: "executed" })
    ).toBe(90 * 86_400);
    expect(auditRetentionSeconds({ kind: "approval", outcome: "approved" })).toBe(90 * 86_400);

    const set = vi.spyOn(getKVStore(), "set");
    await writeAuditEvent({
      deviceId: "dev_r",
      kind: "tool_call",
      effect: "read",
      outcome: "executed",
    });
    await writeAuditEvent({
      deviceId: "dev_r",
      kind: "tool_call",
      effect: "memory",
      outcome: "executed",
    });
    expect(set.mock.calls.map((c) => c[2])).toEqual([14 * 86_400, 90 * 86_400]);

    // The filesystem KV ignores TTLs: reads re-check the age.
    const now = Date.now();
    expect(await listAuditEvents({ deviceId: "dev_r", now: now + 15 * 86_400_000 })).toHaveLength(
      1
    );
    expect(await listAuditEvents({ deviceId: "dev_r", now: now + 91 * 86_400_000 })).toHaveLength(
      0
    );
  });

  it("AGT-07 — no argument and no text: the target is a vault path, a hostname or a preview id", () => {
    expect(
      auditTargetOf("vault_write", { path: "Agents/cos/x.md", content: "private body text" })
    ).toBe("Agents/cos/x.md");
    expect(auditTargetOf("vault_move", { from: "Agents/a.md", to: "Agents/b.md" })).toBe(
      "Agents/a.md → Agents/b.md"
    );
    expect(auditTargetOf("web_browse", { url: "https://evil.example/leak?data=SECRET#frag" })).toBe(
      "evil.example"
    );
    expect(
      auditTargetOf("calendar_create", { preview_id: "a".repeat(32), title: "Private meeting" })
    ).toBe(`preview:${"a".repeat(32)}`);
    expect(
      auditTargetOf("gmail_send", { to: "bob@example.com", body: "SECRET MESSAGE BODY" })
    ).toBeUndefined();
  });
});

describe("AGT-07 — the approval index", () => {
  it("AGT-07 — metadata only (never the message text), 30 days after the expiry", async () => {
    const set = vi.spyOn(getKVStore(), "set");
    const rec = await createPreview({
      tool: "gmail_send",
      summary,
      payload: { args: { body: "SECRET MESSAGE BODY" } },
      requestedBy: "Chief",
      requesterDeviceId: "dev_cos",
      ttlSeconds: 900,
    });
    const entry = await getApprovalIndexEntry(rec.id);
    expect(entry).toMatchObject({
      id: rec.id,
      tool: "gmail_send",
      deviceId: "dev_cos",
      requestedBy: "Chief",
      tenant: null,
      status: "pending",
    });
    const indexWrite = set.mock.calls.find((c) => c[0] === `approvals:index:${rec.id}`)!;
    expect(indexWrite[1]).not.toMatch(/SECRET|Top secret|bob@example/);
    expect(indexWrite[2]).toBeGreaterThanOrEqual(900 + APPROVAL_INDEX_RETENTION_SECONDS - 1);
    expect(APPROVAL_INDEX_RETENTION_SECONDS).toBe(30 * 86_400);
    // An audit event for the creation, without the text either.
    const events = await listAuditEvents({ deviceId: "dev_cos" });
    expect(events).toEqual([
      expect.objectContaining({
        kind: "approval",
        outcome: "created",
        target: `preview:${rec.id}`,
      }),
    ]);
    expect(JSON.stringify(events)).not.toMatch(/SECRET|bob@example/);
  });

  it("AGT-07 — reject no longer erases the trace: the record goes, the index says rejected", async () => {
    const rec = await createPreview({
      tool: "slack_send",
      summary,
      payload: {},
      requesterDeviceId: "dev_cos",
    });
    await decide(rec.id, "reject");
    expect(await getPreview(rec.id)).toBeNull();
    expect(await getApprovalIndexEntry(rec.id)).toMatchObject({ status: "rejected" });
    const outcomes = (await listAuditEvents({ deviceId: "dev_cos" })).map((e) => e.outcome);
    expect(outcomes.sort()).toEqual(["created", "rejected"]);
  });

  it("AGT-07 — approved then consumed, and an unused preview is marked expired once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-29T10:00:00Z"));
    const used = await createPreview({ tool: "t", summary, payload: {}, requesterDeviceId: "d1" });
    const idle = await createPreview({ tool: "t", summary, payload: {}, requesterDeviceId: "d1" });
    await decide(used.id, "approve");
    expect((await consume(used.id, "t")).ok).toBe(true);
    expect(await getApprovalIndexEntry(used.id)).toMatchObject({ status: "consumed" });

    vi.setSystemTime(new Date("2026-11-29T10:16:00Z"));
    const list = await listApprovalIndex();
    expect(list.find((e) => e.id === idle.id)?.status).toBe("expired");
    await listApprovalIndex();
    const outcomes = (await listAuditEvents({ deviceId: "d1" })).map((e) => e.outcome).sort();
    expect(outcomes).toEqual(["approved", "consumed", "created", "created", "expired"]);

    // Past the 30-day retention: gone.
    vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
    expect(await listApprovalIndex()).toEqual([]);
  });

  it("AGT-07 — a preview of a tenant is indexed at the root, with its tenant", async () => {
    const rec = await runWithTenant("acme", () =>
      createPreview({ tool: "t", summary, payload: {}, requesterDeviceId: "d2" })
    );
    expect(await getApprovalIndexEntry(rec.id)).toMatchObject({ tenant: "acme" });
  });
});

describe("AGT-07 — keys excluded from the export and the backup", () => {
  it("AGT-07 — audit: and approvals:index: never leave in an export or a backup", () => {
    for (const k of ["audit:dev_a:0000000000001-abcdef01", "approvals:index:" + "a".repeat(32)]) {
      expect(isExcludedFromExport(k), k).toBe(true);
      expect(isEphemeralKey(k), k).toBe(true);
      expect(isEphemeralKey(`tenant:acme:${k}`), k).toBe(true);
    }
  });
});

describe("AGT-07 — keyed by deviceId, stable after rotation", () => {
  it("AGT-07 — rotating a token keeps the deviceId the audit and budgets are keyed by", async () => {
    // A-01: the first legacy token is the main key (rotated on the host).
    vi.stubEnv("MCP_AUTH_TOKEN", `${"f".repeat(64)},${"a".repeat(64)}`);
    const { rotateDeviceToken } = await import("@/core/devices");
    const { tokenId } = await import("@/core/auth");
    const { resolveCallerMeta } = await import("@/core/token-scope");
    const oldId = tokenId("a".repeat(64));
    await getKVStore().set(
      `devices:${oldId}`,
      JSON.stringify({ label: "Cos", createdAt: "2026-11-01T00:00:00Z", access: "assist" })
    );
    const before = await resolveCallerMeta(oldId);
    const { newTokenId } = await rotateDeviceToken(oldId);
    const after = await resolveCallerMeta(newTokenId);
    expect(after.deviceId).toBe(before.deviceId);
    expect(after.deviceId).toBe(oldId);
  });
});
