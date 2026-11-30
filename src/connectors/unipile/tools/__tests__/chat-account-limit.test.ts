/**
 * Profiles v3 (spec §3) — a Unipile account limit cannot be bypassed with a
 * `chat_id`: a chat id names a conversation of ANY connected account, so the
 * tools that read or act by chat id fetch the chat (getChat) and refuse it
 * unless its account is one the caller's profile allows. Without a limit,
 * no extra call is made.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeMemoryKV, makeFakeProvider, chat, parse } from "../../__tests__/fakes";

const { kv, config, getAllMessagesFromChatMock } = vi.hoisted(() => ({
  kv: {
    current: null as unknown as ReturnType<typeof import("../../__tests__/fakes").makeMemoryKV>,
  },
  config: new Map<string, string>(),
  getAllMessagesFromChatMock: vi.fn(),
}));

vi.mock("@/core/request-context", () => ({
  getContextKVStore: () => kv.current,
  getCurrentTenantId: () => "t1",
}));
vi.mock("@/core/config-facade", () => ({
  getConfig: (k: string) => config.get(k),
  getConfigInt: (k: string, d: number) => (config.has(k) ? Number(config.get(k)) : d),
}));
vi.mock("../../lib/client", () => ({
  getUnipileClient: () => ({
    messaging: {
      getAllMessagesFromChat: getAllMessagesFromChatMock,
      getAllChatsFromAttendee: vi.fn(),
    },
    users: { getProfile: vi.fn() },
    account: { getAll: vi.fn() },
  }),
  __resetUnipileClientForTests: () => {},
  sanitizeUnipileText: (s: string) => s,
}));

import { __setMessagingProviderForTests } from "../../provider";
import { runWithCallerMeta, type CallerMeta } from "@/core/token-scope";
import { handleWhatsappReadMessages } from "../whatsapp-read-messages";
import { handleLinkedinReadMessages } from "../linkedin-read-messages";
import { handleLinkedinSearchMessages, handleWhatsappSearchMessages } from "../search-messages";
import { handleWhatsappSendMessage } from "../messaging-send";

let provider: ReturnType<typeof makeFakeProvider>;

function meta(accounts?: Record<string, string[]>): CallerMeta {
  return {
    tokenId: "abcd1234",
    label: "Bot",
    profile: null,
    access: "full",
    writeAllowed: true,
    profileId: "captain",
    ...(accounts ? { accounts } : {}),
  };
}

const as = <T>(accounts: Record<string, string[]> | undefined, fn: () => Promise<T>) =>
  runWithCallerMeta(meta(accounts), fn);

beforeEach(() => {
  kv.current = makeMemoryKV();
  config.clear();
  provider = makeFakeProvider();
  provider.listAccounts.mockResolvedValue([
    { id: "li1", name: "Me LI", type: "LINKEDIN" },
    { id: "li2", name: "Team LI", type: "LINKEDIN" },
    { id: "wa1", name: "Me WA", type: "WHATSAPP" },
    { id: "wa2", name: "Team WA", type: "WHATSAPP" },
  ]);
  // The chat belongs to the team accounts, which the profile does not allow.
  provider.getChat.mockImplementation(async (id: string) =>
    id === "li-team"
      ? chat({ id, accountId: "li2", accountType: "LINKEDIN" })
      : id === "wa-team"
        ? chat({ id, accountId: "wa2" })
        : id === "wa-mine"
          ? chat({ id, accountId: "wa1" })
          : id === "wa-unknown"
            ? chat({ id, accountId: null })
            : null
  );
  provider.listChatMessages.mockResolvedValue([
    {
      id: "m1",
      chatId: "x",
      direction: "in",
      senderId: "s",
      text: "secret plan",
      sentAt: new Date().toISOString(),
      hasAttachments: false,
    },
  ]);
  getAllMessagesFromChatMock.mockResolvedValue({ items: [{ id: "m1", text: "secret plan" }] });
  __setMessagingProviderForTests(provider);
});

describe("PRF-06 — a chat_id of another account is refused under a limit", () => {
  it("whatsapp_read_messages", async () => {
    const r = parse<Record<string, unknown>>(
      await as({ unipile: ["wa1", "li1"] }, () =>
        handleWhatsappReadMessages({ chat_id: "wa-team", account_id: "wa1" })
      )
    );
    expect(r).toMatchObject({ error: "error_account_not_allowed", count: 0, items: [] });
    expect(r.available_accounts).toEqual(["wa1", "li1"]);
    expect(provider.listChatMessages).not.toHaveBeenCalled();
    // A chat of an allowed account reads as before.
    const ok = parse<Record<string, unknown>>(
      await as({ unipile: ["wa1"] }, () => handleWhatsappReadMessages({ chat_id: "wa-mine" }))
    );
    expect(ok).toMatchObject({ count: 1 });
  });

  it("linkedin_read_messages", async () => {
    const r = parse<Record<string, unknown>>(
      await as({ unipile: ["li1"] }, () => handleLinkedinReadMessages({ chat_id: "li-team" }))
    );
    expect(r).toMatchObject({ error: "error_account_not_allowed", count: 0 });
    expect(getAllMessagesFromChatMock).not.toHaveBeenCalled();
  });

  it("whatsapp_search_messages / linkedin_search_messages", async () => {
    const wa = parse<Record<string, unknown>>(
      await as({ unipile: ["wa1"] }, () =>
        handleWhatsappSearchMessages({ query: "secret", chat_id: "wa-team" })
      )
    );
    expect(wa).toMatchObject({ error: "error_account_not_allowed", matches: [] });
    const li = parse<Record<string, unknown>>(
      await as({ unipile: ["li1"] }, () =>
        handleLinkedinSearchMessages({ query: "secret", chat_id: "li-team" })
      )
    );
    expect(li).toMatchObject({ error: "error_account_not_allowed", matches: [] });
    expect(provider.listChatMessages).not.toHaveBeenCalled();
  });

  it("a chat whose account is unknown, or that does not exist, is refused (fail closed)", async () => {
    const unknown = parse<Record<string, unknown>>(
      await as({ unipile: ["wa1"] }, () => handleWhatsappReadMessages({ chat_id: "wa-unknown" }))
    );
    expect(unknown.error).toBe("error_account_not_allowed");
    const missing = parse<Record<string, unknown>>(
      await as({ unipile: ["wa1"] }, () => handleWhatsappReadMessages({ chat_id: "nope" }))
    );
    expect(missing.error).toBe("error_chat_not_found");
    expect(provider.listChatMessages).not.toHaveBeenCalled();
  });

  it("whatsapp_send_message: a chat without a reported account is refused under a limit", async () => {
    const r = parse<Record<string, unknown>>(
      await as({ unipile: ["wa1"] }, () =>
        handleWhatsappSendMessage({ chat_id: "wa-unknown", text: "hi" })
      )
    );
    expect(r).toMatchObject({ executed: false, error: "error_account_not_allowed" });
    expect(provider.sendToChat).not.toHaveBeenCalled();
  });

  it("without a limit: no extra getChat call, reads as before", async () => {
    const r = parse<Record<string, unknown>>(
      await as(undefined, () =>
        handleWhatsappReadMessages({ chat_id: "wa-team", account_id: "wa1" })
      )
    );
    expect(r).toMatchObject({ count: 1 });
    await as(undefined, () =>
      handleLinkedinReadMessages({ chat_id: "li-team", account_id: "li1" })
    );
    await as(undefined, () =>
      handleWhatsappSearchMessages({ query: "secret", chat_id: "wa-team", account_id: "wa1" })
    );
    expect(provider.getChat).not.toHaveBeenCalled();
  });
});
