/**
 * Profiles v3 (docs/specs/profiles-cdc.md §3) — PRF-06: the accounts a
 * profile allows per connector (`CallerMeta.accounts`).
 *
 * The resolved account — explicit argument, the connector's pinned default
 * or the only account — must be one the profile allows, compared on the
 * account slug (Google, Slack, Notion) or the Unipile account id, never the
 * display name. Without an argument: the first allowed account. An explicit
 * account it does not allow is refused, naming the allowed ones.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const hoist = vi.hoisted(() => {
  const backing = new Map<string, string>();
  const kv = {
    kind: "filesystem" as const,
    get: vi.fn(async (k: string) => backing.get(k) ?? null),
    set: vi.fn(async (k: string, v: string) => {
      backing.set(k, v);
    }),
    delete: vi.fn(async (k: string) => {
      backing.delete(k);
    }),
    list: vi.fn(async (prefix?: string) =>
      Array.from(backing.keys()).filter((k) => (prefix ? k.startsWith(prefix) : true))
    ),
  };
  const unipileAccounts: { id: string; type: string; name: string }[] = [];
  const config = new Map<string, string>();
  return { backing, kv, unipileAccounts, config };
});

vi.mock("@/core/request-context", () => ({
  getContextKVStore: () => hoist.kv,
  getCredential: () => undefined,
  getCurrentTenantId: () => null,
}));

vi.mock("@/core/config-facade", () => ({
  getConfig: (k: string) => hoist.config.get(k),
  // S1: the master key of the secret store (unset: plaintext, as before).
  getHostConfig: (k: string) => hoist.config.get(k),
}));

vi.mock("@/connectors/unipile/provider", () => ({
  getMessagingProvider: () => ({ listAccounts: async () => hoist.unipileAccounts }),
}));

import { resolveConnectorAccount, saveAccount, setDefaultAccount } from "@/core/connector-accounts";
import { runWithCallerMeta, type CallerMeta } from "@/core/token-scope";
import { resolveSlackTokens } from "@/connectors/slack/lib/resolve-account";
import { resolveNotionTokens } from "@/connectors/notion/lib/resolve-account";
import { resolveGoogleTokens } from "@/connectors/google/lib/resolve-account";
import { resolveAccountId, resolveAccountIdForType } from "@/connectors/unipile/lib/account";
import { slackSendApproval } from "@/connectors/slack/lib/send-approval";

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

function textOf(r: { content: { type: string; text?: string }[] }): string {
  return r.content.map((c) => c.text ?? "").join("");
}

beforeEach(async () => {
  hoist.backing.clear();
  hoist.unipileAccounts.length = 0;
  hoist.config.clear();
  for (const connector of ["slack", "notion", "google"]) {
    await saveAccount(connector, "Alpha", { TOKEN: `${connector}-alpha` });
    await saveAccount(connector, "Beta", { TOKEN: `${connector}-beta` });
    await saveAccount(connector, "Gamma", { TOKEN: `${connector}-gamma` });
    await setDefaultAccount(connector, "alpha");
  }
});

describe("PRF-06 — Slack, Notion, Google (resolveConnectorAccount)", () => {
  for (const connector of ["slack", "notion", "google"] as const) {
    it(`PRF-06 — ${connector}: no limit = today's resolution`, async () => {
      const r = await runWithCallerMeta(meta(), () => resolveConnectorAccount(connector, {}));
      expect(r).toMatchObject({ account: { slug: "alpha" } });
      const other = await runWithCallerMeta(
        meta({ [connector === "slack" ? "notion" : "slack"]: ["beta"] }),
        () => resolveConnectorAccount(connector, { account: "gamma" })
      );
      expect(other).toMatchObject({ account: { slug: "gamma" } });
    });

    it(`PRF-06 — ${connector}: the default is used when allowed`, async () => {
      const r = await runWithCallerMeta(meta({ [connector]: ["gamma", "alpha"] }), () =>
        resolveConnectorAccount(connector, {})
      );
      expect(r).toMatchObject({ account: { slug: "alpha" } });
    });

    it(`PRF-06 — ${connector}: no argument ⇒ the first allowed account`, async () => {
      const r = await runWithCallerMeta(meta({ [connector]: ["gamma", "beta"] }), () =>
        resolveConnectorAccount(connector, {})
      );
      expect(r).toMatchObject({
        account: { slug: "gamma", tokens: { TOKEN: `${connector}-gamma` } },
      });
    });

    it(`PRF-06 — ${connector}: an explicit account the profile allows (slug or name)`, async () => {
      const m = meta({ [connector]: ["beta"] });
      expect(
        await runWithCallerMeta(m, () => resolveConnectorAccount(connector, { account: "beta" }))
      ).toMatchObject({ account: { slug: "beta" } });
      expect(
        await runWithCallerMeta(m, () => resolveConnectorAccount(connector, { account: "Beta" }))
      ).toMatchObject({ account: { slug: "beta" } });
    });

    it(`PRF-06 — ${connector}: an explicit account it does not allow is refused`, async () => {
      const m = meta({ [connector]: ["beta", "gamma"] });
      const r = await runWithCallerMeta(m, () =>
        resolveConnectorAccount(connector, { account: "alpha" })
      );
      expect(r).toEqual({
        error: "error_account_not_allowed",
        available_accounts: ["Beta", "Gamma"],
      });
      // An unknown account is refused the same way, naming only allowed ones.
      const unknown = await runWithCallerMeta(m, () =>
        resolveConnectorAccount(connector, { account: "ghost" })
      );
      expect(unknown).toEqual({
        error: "error_account_not_allowed",
        available_accounts: ["Beta", "Gamma"],
      });
    });

    it(`PRF-06 — ${connector}: compared on the slug, never the display name`, async () => {
      const r = await runWithCallerMeta(meta({ [connector]: ["Beta"] }), () =>
        resolveConnectorAccount(connector, {})
      );
      expect(r).toEqual({ error: "error_account_not_allowed", available_accounts: [] });
    });
  }

  it("PRF-06 — the tool wrappers answer with a refusal naming the allowed accounts", async () => {
    const m = meta({ slack: ["beta"], notion: ["beta"], google: ["beta"] });
    const slack = await runWithCallerMeta(m, () => resolveSlackTokens("alpha"));
    const notion = await runWithCallerMeta(m, () => resolveNotionTokens("alpha"));
    const google = await runWithCallerMeta(m, () => resolveGoogleTokens("alpha"));
    for (const [label, r] of [
      ["Slack", slack],
      ["Notion", notion],
      ["Google", google],
    ] as const) {
      expect(r.ok, label).toBe(false);
      if (r.ok) continue;
      const text = textOf(r.result);
      expect(text).toContain(`does not allow this ${label} account`);
      expect(text).toContain("one of: Beta");
      expect(text).toContain("Doggybrain → Profiles");
    }
    const ok = await runWithCallerMeta(m, () => resolveSlackTokens());
    expect(ok).toEqual({ ok: true, tokens: { TOKEN: "slack-beta" } });
  });
});

describe("PRF-06 — send previews pin the resolved, allowed account", () => {
  it("PRF-06 — slack_send: the preview stores the allowed account, not the default", async () => {
    const m = meta({ slack: ["gamma"] });
    const p = await runWithCallerMeta(m, () =>
      slackSendApproval.summarize({ channel: "C1", text: "hi" })
    );
    expect(p).toMatchObject({ pinned: { account: "gamma" }, summary: { account: "Slack: Gamma" } });
    const refused = await runWithCallerMeta(m, () =>
      slackSendApproval.summarize({ channel: "C1", text: "hi", account: "alpha" })
    );
    expect(textOf(refused as { content: { type: string; text?: string }[] })).toMatch(
      /does not allow this Slack account/
    );
  });
});

describe("PRF-06 — Unipile (its own resolver and env pin)", () => {
  beforeEach(() => {
    hoist.unipileAccounts.push(
      { id: "li_1", type: "LINKEDIN", name: "Me" },
      { id: "li_2", type: "LINKEDIN", name: "Team" },
      { id: "wa_1", type: "WHATSAPP", name: "Phone" }
    );
    hoist.config.set("UNIPILE_LINKEDIN_ACCOUNT_ID", "li_1");
  });

  it("PRF-06 — no limit: the env pin, and explicit ids pass", async () => {
    expect(await runWithCallerMeta(meta(), () => resolveAccountId({}))).toEqual({
      accountId: "li_1",
    });
    expect(await runWithCallerMeta(meta(), () => resolveAccountId({ account_id: "li_9" }))).toEqual(
      { accountId: "li_9" }
    );
  });

  it("PRF-06 — the pinned account outside the limit ⇒ the first allowed one of the type", async () => {
    const m = meta({ unipile: ["wa_1", "li_2"] });
    expect(await runWithCallerMeta(m, () => resolveAccountId({}))).toEqual({ accountId: "li_2" });
    expect(await runWithCallerMeta(m, () => resolveAccountIdForType("WHATSAPP", {}))).toEqual({
      accountId: "wa_1",
    });
    // The pin inside the limit is kept.
    expect(
      await runWithCallerMeta(meta({ unipile: ["li_2", "li_1"] }), () => resolveAccountId({}))
    ).toEqual({ accountId: "li_1" });
  });

  it("PRF-06 — an explicit account_id outside the limit is refused, naming the allowed ids", async () => {
    const m = meta({ unipile: ["li_2"] });
    expect(await runWithCallerMeta(m, () => resolveAccountId({ account_id: "li_1" }))).toEqual({
      error: "error_account_not_allowed",
      available_accounts: ["li_2"],
    });
    expect(await runWithCallerMeta(m, () => resolveAccountId({ account_id: "li_2" }))).toEqual({
      accountId: "li_2",
    });
  });

  it("PRF-06 — no allowed account of that type ⇒ refused", async () => {
    const m = meta({ unipile: ["li_2"] });
    expect(await runWithCallerMeta(m, () => resolveAccountIdForType("WHATSAPP", {}))).toEqual({
      error: "error_account_not_allowed",
      available_accounts: [],
    });
  });
});
