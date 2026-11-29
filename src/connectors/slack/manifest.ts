import { defineTool, type ConnectorManifest } from "@/core/types";
import { uiToolMeta } from "@/connectors/house/views/bridge";
import {
  OUTGOING_APPROVAL_HINT,
  gateOutgoingSend,
  previewIdSchemaField,
} from "@/core/approval-gate";
import { slackSendApproval, slackSendDmApproval } from "./lib/send-approval";
import { slackChannelsSchema, handleSlackChannels } from "./tools/slack-channels";
import { slackReadSchema, handleSlackRead } from "./tools/slack-read";
import { slackSendSchema, handleSlackSend } from "./tools/slack-send";
import { slackSendDmSchema, handleSlackSendDm } from "./tools/slack-send-dm";
import { slackSearchSchema, handleSlackSearch } from "./tools/slack-search";
import { slackThreadSchema, handleSlackThread } from "./tools/slack-thread";
import { slackProfileSchema, handleSlackProfile } from "./tools/slack-profile";
import { slackGuide } from "./guide";
import { hasConfiguredAccountSync } from "@/core/connector-accounts";
import { getConfig } from "@/core/config-facade";

/** Audit 2026-11 (A4): previews of outgoing messages render in the review view. */
const APPROVE_VIEW_META = uiToolMeta("approve");

export const slackConnector: ConnectorManifest = {
  id: "slack",
  label: "Slack",
  description: "Channels, messages, threads, profiles, search, send",
  guide: slackGuide,
  // Phase 76 (multi-account primary): the connector is configured via the
  // multi-account store (cred:acct:slack:*) OR the legacy SLACK_BOT_TOKEN.
  // requiredEnvVars is therefore empty and gating defers to isActive() so a
  // workspace added purely through the account selector activates the
  // connector. The reason string MUST keep the `missing env: <KEY>` shape —
  // app/config/tabs/connectors.tsx derives isConfigured from
  // `reason.startsWith("missing env")`.
  requiredEnvVars: [],
  isActive: (env) =>
    hasConfiguredAccountSync("slack", env as Record<string, string | undefined>)
      ? { active: true }
      : { active: false, reason: "missing env: SLACK_BOT_TOKEN" },
  testConnection: async (credentials) => {
    const token = credentials.SLACK_BOT_TOKEN;
    if (!token) return { ok: false, message: "Missing token" };
    const res = await fetch("https://slack.com/api/auth.test", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await res.json()) as {
      ok: boolean;
      team?: string;
      team_id?: string;
      error?: string;
      user?: string;
    };
    if (data.ok) {
      // Phase 75 (MAUI): also surface the raw workspace name + id so the
      // multi-account selector can auto-derive the saved account's display
      // name (auth.test returns `team` = workspace name, `team_id` = its id).
      // `message` is left UNCHANGED — setup-test-dispatch + other callers
      // assert against it. exactOptionalPropertyTypes: only attach
      // account_id when present.
      return {
        ok: true,
        message: `Connected to ${data.team} as ${data.user || "bot"}`,
        account_name: data.team || "Slack workspace",
        ...(data.team_id ? { account_id: data.team_id } : {}),
      };
    }
    return {
      ok: false,
      message: "Slack auth failed",
      detail: data.error || "Unknown Slack error",
    };
  },
  diagnose: async () => {
    try {
      const res = await fetch("https://slack.com/api/auth.test", {
        method: "POST",
        headers: { Authorization: `Bearer ${getConfig("SLACK_BOT_TOKEN") ?? ""}` },
      });
      const data = (await res.json()) as { ok: boolean; team?: string; error?: string };
      if (data.ok) return { ok: true, message: `Connected to ${data.team}` };
      return { ok: false, message: `Slack auth failed: ${data.error}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Cannot reach Slack" };
    }
  },
  tools: [
    defineTool({
      name: "slack_channels",
      description:
        "List Slack channels the bot has access to. Returns channel name, topic, member count, and ID.",
      schema: slackChannelsSchema,
      handler: async (args) => handleSlackChannels(args),
      destructive: false,
    }),
    defineTool({
      name: "slack_read",
      description:
        "Read recent messages from a Slack channel. Returns sender, text, timestamp, and thread info. Use slack_channels to find the channel ID.",
      schema: slackReadSchema,
      handler: async (args) => handleSlackRead(args),
      destructive: false,
    }),
    defineTool({
      name: "slack_send",
      meta: APPROVE_VIEW_META,
      description:
        "Send a message to a Slack channel. Supports Slack markdown. Can reply in a thread using thread_ts. " +
        OUTGOING_APPROVAL_HINT,
      schema: { ...slackSendSchema, preview_id: previewIdSchemaField },
      handler: async (args) =>
        gateOutgoingSend(slackSendApproval, args, (a) =>
          handleSlackSend(a as Parameters<typeof handleSlackSend>[0])
        ),
      destructive: true,
      effect: "outbound",
      approval: "own",
    }),
    defineTool({
      name: "slack_send_dm",
      meta: APPROVE_VIEW_META,
      description:
        "Send a direct message to a person by user id, email, or name (auto-resolved). Use this instead of slack_send when the target is a person, not a channel. " +
        OUTGOING_APPROVAL_HINT,
      schema: { ...slackSendDmSchema, preview_id: previewIdSchemaField },
      handler: async (args) =>
        gateOutgoingSend(slackSendDmApproval, args, (a) =>
          handleSlackSendDm(a as Parameters<typeof handleSlackSendDm>[0])
        ),
      destructive: true,
      effect: "outbound",
      approval: "own",
    }),
    defineTool({
      name: "slack_search",
      description:
        "Search Slack messages. Supports Slack search operators: from:user, in:channel, has:link, before:date, after:date.",
      schema: slackSearchSchema,
      handler: async (args) => handleSlackSearch(args),
      destructive: false,
    }),
    defineTool({
      name: "slack_thread",
      description:
        "Read replies in a Slack thread. Provide the channel ID and parent message timestamp (thread_ts from slack_read).",
      schema: slackThreadSchema,
      handler: async (args) => handleSlackThread(args),
      destructive: false,
    }),
    defineTool({
      name: "slack_profile",
      description:
        "Get a Slack user's profile: name, title, email, timezone, status. Use the user ID from slack_read results.",
      schema: slackProfileSchema,
      handler: async (args) => handleSlackProfile(args),
      destructive: false,
    }),
  ],
};
