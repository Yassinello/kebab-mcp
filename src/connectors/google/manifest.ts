import { defineTool, type ConnectorManifest } from "@/core/types";
import { uiToolMeta } from "@/connectors/house/views/bridge";
import {
  OUTGOING_APPROVAL_HINT,
  gateOutgoingSend,
  previewIdSchemaField,
} from "@/core/approval-gate";
import { chatSendApproval, gmailReplyApproval, gmailSendApproval } from "./lib/send-approval";
import { getGoogleAccessToken } from "./lib/google-auth";
import { resolveGoogleTokens } from "./lib/resolve-account";
import { hasConfiguredAccountSync } from "@/core/connector-accounts";
import { gmailInboxSchema, handleGmailInbox } from "./tools/gmail-inbox";
import { gmailReadSchema, handleGmailRead } from "./tools/gmail-read";
import { gmailSendSchema, handleGmailSend } from "./tools/gmail-send";
import { gmailReplySchema, handleGmailReply } from "./tools/gmail-reply";
import { gmailTrashSchema, handleGmailTrash } from "./tools/gmail-trash";
import { gmailLabelSchema, handleGmailLabel } from "./tools/gmail-label";
import { gmailSearchSchema, handleGmailSearch } from "./tools/gmail-search";
import { gmailDraftSchema, handleGmailDraft } from "./tools/gmail-draft";
import { gmailAttachmentSchema, handleGmailAttachment } from "./tools/gmail-attachment";
import { calendarEventsSchema, handleCalendarEvents } from "./tools/calendar-events";
import { calendarCreateSchema, handleCalendarCreate } from "./tools/calendar-create";
import { calendarDeleteSchema, handleCalendarDelete } from "./tools/calendar-delete";
import { calendarUpdateSchema, handleCalendarUpdate } from "./tools/calendar-update";
import { calendarFindFreeSchema, handleCalendarFindFree } from "./tools/calendar-find-free";
import { calendarRsvpSchema, handleCalendarRsvp } from "./tools/calendar-rsvp";
import { contactsSearchSchema, handleContactsSearch } from "./tools/contacts-search";
import { driveSearchSchema, handleDriveSearch } from "./tools/drive-search";
import { driveReadSchema, handleDriveRead } from "./tools/drive-read";
import { chatListSpacesSchema, handleChatListSpaces } from "./tools/chat-list-spaces";
import { chatListMessagesSchema, handleChatListMessages } from "./tools/chat-list-messages";
import { chatSendMessageSchema, handleChatSendMessage } from "./tools/chat-send-message";

/** Audit 2026-11 (A4): previews of outgoing messages render in the review view. */
const APPROVE_VIEW_META = uiToolMeta("approve");

export const googleConnector: ConnectorManifest = {
  id: "google",
  label: "Google Workspace",
  description: "Gmail, Calendar, Contacts, Drive, Chat",
  guide: `Access Gmail, Google Calendar, Google Contacts, Google Drive, and Google Chat via a long-lived OAuth refresh token.

### Prerequisites
A Google account and a Google Cloud project where you can create an OAuth client. Works with both personal Gmail and Workspace accounts. _Google Chat tools require a Google Workspace account — Chat is not available on personal Gmail._

### How to get credentials
1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create (or pick) a project
2. Enable these APIs: **Gmail**, **Google Calendar**, **People**, **Google Drive**, **Google Chat**
3. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**, type **Desktop app**
4. Copy the client ID into \`GOOGLE_CLIENT_ID\` and the secret into \`GOOGLE_CLIENT_SECRET\`
5. Open **/config → Connectors** in your Kebab House dashboard, expand Google Workspace, and enter your credentials. Alternatively, use the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground) with your own client and exchange an auth code for a refresh token manually.

### Troubleshooting
- _invalid_grant_: the refresh token was revoked (password change, 6 months idle, or too many tokens) — re-run the credential flow from /config.
- _Insufficient scopes_: re-consent with all required scopes (gmail, calendar, drive, contacts, chat). Chat tools need \`chat.spaces.readonly\`, \`chat.messages.readonly\`, and \`chat.messages.create\` — re-run the credential flow after these are added.
- _App not verified_: for personal use, add your own email as a **Test user** on the OAuth consent screen.`,
  // v0.19 (multi-account primary): the connector is configured via the
  // multi-account store (cred:acct:google:*) OR the legacy GOOGLE_* env vars.
  // requiredEnvVars is therefore empty and gating defers to isActive() so an
  // account added purely through the selector activates the connector. The
  // reason string MUST keep the `missing env: <KEY>` shape —
  // app/config/tabs/connectors.tsx derives isConfigured from
  // `reason.startsWith("missing env")`.
  requiredEnvVars: [],
  isActive: (env) =>
    hasConfiguredAccountSync("google", env as Record<string, string | undefined>)
      ? { active: true }
      : { active: false, reason: "missing env: GOOGLE_REFRESH_TOKEN" },
  testConnection: async (credentials) => {
    const clientId = credentials.GOOGLE_CLIENT_ID;
    const clientSecret = credentials.GOOGLE_CLIENT_SECRET;
    const refreshToken = credentials.GOOGLE_REFRESH_TOKEN;

    if (!clientId || !clientSecret) {
      return {
        ok: false,
        message: "Client ID and Secret are required",
        detail: "Fill in both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET before testing.",
      };
    }
    if (!refreshToken) {
      return {
        ok: true,
        message:
          "Client ID & Secret provided — get Refresh Token after deploy via /api/auth/google",
      };
    }

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenRes.ok || !tokenData.access_token) {
      return {
        ok: false,
        message: "Google OAuth failed",
        detail: tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`,
      };
    }

    const profileRes = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (profileRes.ok) {
      const profile = (await profileRes.json()) as { emailAddress?: string };
      const email = profile.emailAddress;
      // account_name drives the auto-derived account name in the multi-account
      // store (route POST names the account from result.account_name).
      return {
        ok: true,
        message: `Connected as ${email || "Google user"}`,
        ...(email ? { account_name: email, account_id: email } : {}),
      };
    }

    // Gmail scope not granted — fall back to the People API (uses the
    // contacts.readonly scope already requested) to still derive an email
    // for the account name.
    const peopleRes = await fetch(
      "https://people.googleapis.com/v1/people/me?personFields=emailAddresses",
      { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
    );
    if (peopleRes.ok) {
      const people = (await peopleRes.json()) as {
        emailAddresses?: { value?: string }[];
      };
      const email = people.emailAddresses?.[0]?.value;
      if (email) {
        return {
          ok: true,
          message:
            "OAuth credentials valid (Gmail scope not granted — other Google APIs may still work)",
          account_name: email,
          account_id: email,
        };
      }
    }

    return {
      ok: true,
      message:
        "OAuth credentials valid (Gmail scope not granted — other Google APIs may still work)",
    };
  },
  diagnose: async () => {
    try {
      const resolved = await resolveGoogleTokens();
      if (!resolved.ok) {
        return { ok: false, message: "No Google account configured" };
      }
      await getGoogleAccessToken(resolved.ctx);
      return { ok: true, message: "Google OAuth token is valid" };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : "Failed to refresh Google token",
      };
    }
  },
  tools: [
    defineTool({
      name: "gmail_inbox",
      description:
        "List recent emails from Gmail. Supports Gmail search queries (is:unread, from:xxx, subject:xxx, newer_than:7d). Returns sender, subject, date, read/unread status, snippet, and message ID.",
      schema: gmailInboxSchema,
      handler: async (args) => handleGmailInbox(args),
      destructive: false,
    }),
    defineTool({
      name: "gmail_read",
      description:
        "Read the full content of an email (body, headers, attachments list). Use the message ID from gmail_inbox.",
      schema: gmailReadSchema,
      handler: async (args) => handleGmailRead(args),
      destructive: false,
    }),
    defineTool({
      name: "gmail_send",
      meta: APPROVE_VIEW_META,
      description:
        "Send a new email. Supports To, CC, BCC. Plain text body. " + OUTGOING_APPROVAL_HINT,
      schema: { ...gmailSendSchema, preview_id: previewIdSchemaField },
      handler: async (args) =>
        gateOutgoingSend(gmailSendApproval, args, (a) =>
          handleGmailSend(a as Parameters<typeof handleGmailSend>[0])
        ),
      destructive: true,
      effect: "outbound",
      approval: "own",
    }),
    defineTool({
      name: "gmail_reply",
      meta: APPROVE_VIEW_META,
      description:
        "Reply to an existing email thread. Automatically sets In-Reply-To, References, and thread ID. " +
        OUTGOING_APPROVAL_HINT,
      schema: { ...gmailReplySchema, preview_id: previewIdSchemaField },
      handler: async (args) =>
        gateOutgoingSend(gmailReplyApproval, args, (a) =>
          handleGmailReply(a as Parameters<typeof handleGmailReply>[0])
        ),
      destructive: true,
      effect: "outbound",
      approval: "own",
    }),
    defineTool({
      name: "gmail_trash",
      description: "Move an email to trash. Requires the message ID from gmail_inbox.",
      schema: gmailTrashSchema,
      handler: async (args) => handleGmailTrash(args),
      destructive: true,
      effect: "open",
    }),
    defineTool({
      name: "gmail_label",
      description:
        "Add or remove labels on an email. Use to archive (remove INBOX), mark read (remove UNREAD), star (add STARRED), etc.",
      schema: gmailLabelSchema,
      handler: async (args) => handleGmailLabel(args),
      destructive: true,
      effect: "external",
    }),
    defineTool({
      name: "gmail_search",
      description:
        "Search emails with full body content. Supports all Gmail operators (from:, subject:, has:attachment, after:, label:, etc.). Returns up to 10 results with full message body.",
      schema: gmailSearchSchema,
      handler: async (args) => handleGmailSearch(args),
      destructive: false,
    }),
    defineTool({
      name: "gmail_draft",
      description:
        "Create a draft email in Gmail without sending it. The user can review and send from Gmail. Safer than gmail_send for important emails.",
      schema: gmailDraftSchema,
      handler: async (args) => handleGmailDraft(args),
      destructive: true,
      effect: "external",
    }),
    defineTool({
      name: "gmail_attachment",
      description:
        "Download and read an email attachment. Returns text content for text files, or metadata for binary files. Get attachment IDs from gmail_read.",
      schema: gmailAttachmentSchema,
      handler: async (args) => handleGmailAttachment(args),
      destructive: false,
    }),
    defineTool({
      name: "calendar_events",
      description:
        "List upcoming events from all Google Calendars (personal, shared, etc.). Returns event title, time, calendar name, location, and Meet link.",
      schema: calendarEventsSchema,
      handler: async (args) => handleCalendarEvents(args),
      destructive: false,
    }),
    defineTool({
      name: "calendar_create",
      description:
        "Create a new event on Google Calendar. Supports datetime or all-day events, location, and description. Default calendar is primary.",
      schema: calendarCreateSchema,
      handler: async (args) => handleCalendarCreate(args),
      destructive: true,
      effect: "outbound",
    }),
    defineTool({
      name: "calendar_delete",
      description:
        "Delete/cancel an event from Google Calendar. Requires event ID from calendar_events.",
      schema: calendarDeleteSchema,
      handler: async (args) => handleCalendarDelete(args),
      destructive: true,
      effect: "outbound",
    }),
    defineTool({
      name: "calendar_update",
      description:
        "Update an existing calendar event (reschedule, rename, change location). Only pass the fields you want to change.",
      schema: calendarUpdateSchema,
      handler: async (args) => handleCalendarUpdate(args),
      destructive: true,
      effect: "outbound",
    }),
    defineTool({
      name: "calendar_find_free",
      description:
        "Find free time slots across all calendars. Checks busy times via FreeBusy API and returns available slots during configured working hours.",
      schema: calendarFindFreeSchema,
      handler: async (args) => handleCalendarFindFree(args),
      destructive: false,
    }),
    defineTool({
      name: "calendar_rsvp",
      description:
        "Accept, decline, or tentatively accept a calendar invitation. Sends update to organizer.",
      schema: calendarRsvpSchema,
      handler: async (args) => handleCalendarRsvp(args),
      destructive: true,
      effect: "outbound",
    }),
    defineTool({
      name: "contacts_search",
      description:
        "Search Google Contacts by name, email, phone, or company. Returns name, email, phone, organization, and job title. Use to find someone's email before sending.",
      schema: contactsSearchSchema,
      handler: async (args) => handleContactsSearch(args),
      destructive: false,
    }),
    defineTool({
      name: "drive_search",
      description:
        "Search Google Drive for files by name or content. Returns file name, type (Doc/Sheet/Slides/PDF), last modified date, and link. Searches across all shared drives.",
      schema: driveSearchSchema,
      handler: async (args) => handleDriveSearch(args),
      destructive: false,
    }),
    defineTool({
      name: "drive_read",
      description:
        "Read the content of a Google Drive file. Exports Google Docs as plain text, Sheets as CSV, Slides as text. For binary files (PDF, images), returns metadata with a link.",
      schema: driveReadSchema,
      handler: async (args) => handleDriveRead(args),
      destructive: false,
    }),
    defineTool({
      name: "google_chat_list_spaces",
      description: "List spaces and direct messages (DMs) in Google Chat.",
      schema: chatListSpacesSchema,
      handler: async (args) => handleChatListSpaces(args),
      destructive: false,
    }),
    defineTool({
      name: "google_chat_list_messages",
      description: "List messages in a Google Chat space / channel.",
      schema: chatListMessagesSchema,
      handler: async (args) => handleChatListMessages(args),
      destructive: false,
    }),
    defineTool({
      name: "google_chat_send_message",
      meta: APPROVE_VIEW_META,
      description:
        "Send a message to a Google Chat space / channel / DM. " + OUTGOING_APPROVAL_HINT,
      schema: { ...chatSendMessageSchema, preview_id: previewIdSchemaField },
      handler: async (args) =>
        gateOutgoingSend(chatSendApproval, args, (a) =>
          handleChatSendMessage(a as Parameters<typeof handleChatSendMessage>[0])
        ),
      destructive: true,
      effect: "outbound",
      approval: "own",
    }),
  ],
};
