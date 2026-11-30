/**
 * Review (Profiles v3) — GET /api/admin/approvals says who asked (profile,
 * client label, detected client) and what kind of action it is (`effect`),
 * so the Inbox groups the sends apart from the other approvals.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ApprovalIndexEntry } from "@/core/approvals";

const state = vi.hoisted(() => ({ entries: [] as ApprovalIndexEntry[] }));

vi.mock("@/core/with-admin-auth", () => ({
  withAdminAuth: (h: () => Promise<Response>) => h,
}));

vi.mock("@/core/approvals", () => ({
  listApprovalIndex: async () => state.entries,
  buildApprovalUrl: async (id: string) => `https://kebab.test/approve/${id}`,
  getPreview: async () => null,
}));

vi.mock("@/core/brain-profiles", () => ({
  registryTools: async () => [
    {
      connectorId: "google",
      tool: { name: "gmail_send", title: "Send an email", destructive: true, effect: "outbound" },
    },
    { connectorId: "google", tool: { name: "gmail_draft", destructive: true, effect: "external" } },
    { connectorId: "google", tool: { name: "gmail_search", destructive: false } },
  ],
  listBoundDevices: async () => [
    {
      id: "abcd1234",
      deviceId: "dev_bot",
      profileId: "captain",
      label: "Railway bot",
      clientName: null,
      oauth: false,
      suspended: false,
    },
  ],
  listBrainProfiles: async () => [{ id: "captain", name: "Captain" }],
}));

vi.mock("@/core/client-seen", () => ({
  readSeenClients: async (id: string) =>
    id === "dev_bot" ? [{ name: "Claude Agent SDK", lastSeen: 1 }] : [],
}));

import { GET } from "../../app/api/admin/approvals/route";

const entry = (over: Partial<ApprovalIndexEntry>): ApprovalIndexEntry => ({
  id: "a".repeat(32),
  tool: "gmail_send",
  deviceId: "dev_bot",
  requestedBy: "Railway bot",
  tenant: null,
  status: "pending",
  createdAt: 1,
  expiresAt: Date.now() + 60_000,
  ...over,
});

beforeEach(() => {
  state.entries = [];
});

describe("GET /api/admin/approvals — requester and effect", () => {
  it("pending and history entries carry profileName, clientLabel, clientName and effect", async () => {
    state.entries = [
      entry({}),
      entry({
        id: "b".repeat(32),
        tool: "gmail_draft",
        profileName: "Old name",
        clientName: "Codex",
      }),
      entry({
        id: "c".repeat(32),
        tool: "gone_tool",
        deviceId: null,
        requestedBy: null,
        status: "rejected",
      }),
    ];
    const res = await (GET as unknown as (req: Request) => Promise<Response>)(
      new Request("https://kebab.test/api/admin/approvals")
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      pending: Record<string, unknown>[];
      history: Record<string, unknown>[];
    };
    expect(body.pending[0]).toMatchObject({
      tool: "gmail_send",
      profileName: "Captain",
      clientLabel: "Railway bot",
      clientName: "Claude Agent SDK",
      toolTitle: "Send an email",
      effect: "outbound",
    });
    // What was stored at request time wins.
    expect(body.pending[1]).toMatchObject({
      profileName: "Old name",
      clientName: "Codex",
      toolTitle: "Gmail draft",
      effect: "external",
    });
    expect(body.history[0]).toMatchObject({
      profileName: null,
      clientLabel: null,
      clientName: null,
      toolTitle: null,
      effect: "open",
    });
  });
});
