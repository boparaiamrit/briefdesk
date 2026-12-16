import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BriefAggregator } from "./brief.js";
import { GwsAdapter } from "./gws.js";
import { SendDraftManager } from "./safe-actions.js";
import { BriefStore, type DownloadedFileRecord } from "./store.js";
import type { WaStatusSnapshot } from "./whatsapp.js";

export interface McpDeps {
  gws: GwsAdapter;
  store: BriefStore;
  aggregator: BriefAggregator;
  draftManager: SendDraftManager;
  downloadsDir: string;
  getWaStatus: () => WaStatusSnapshot;
  sendWhatsAppText: (
    jid: string,
    text: string,
    quotedMessageId?: string,
  ) => Promise<{ messageId?: string }>;
  downloadWhatsAppMedia: (
    chatQueryOrJid: string,
    messageId: string,
    downloadsRoot: string,
  ) => Promise<{ record: DownloadedFileRecord; recalledFromCache: boolean }>;
  getWhatsAppGroupInfo: (chatQueryOrJid: string) => Promise<{
    jid: string;
    subject: string;
    description: string;
    participantCount: number;
    sendAllowed: boolean;
    blockReason?: string;
  }>;
}

function jsonText(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function createBriefMcpServer(deps: McpDeps): McpServer {
  const server = new McpServer({
    name: "briefdesk",
    version: "0.1.0",
  });

  server.tool(
    "get_today_brief",
    "Read-only executive summary of today's Google Calendar meetings, priority unread Gmail messages, open Google Tasks, and unread WhatsApp DMs & active groups.",
    {
      timezone: z.string().optional().describe("Optional IANA timezone override (e.g. Asia/Kolkata)"),
      refresh: z.boolean().optional().describe("Bypass short cache and fetch fresh Google Workspace data"),
      include_muted_groups: z.boolean().optional().describe("Include WhatsApp groups muted from daily briefs"),
    },
    async ({ timezone, refresh, include_muted_groups }) => {
      const brief = await deps.aggregator.getTodayBrief({
        timezone,
        refresh,
        includeMutedGroups: include_muted_groups,
      });
      return jsonText(brief);
    },
  );

  server.tool(
    "get_pending_notifications",
    "Read-only list of actionable pending items needing attention: unread emails (promotions excluded by default), unread WhatsApp DMs & groups with wait duration, and open tasks.",
    {
      hours_back: z.number().int().min(1).max(168).optional().describe("Lookback window in hours for WhatsApp unread (default 48)"),
      include_promotions: z.boolean().optional().describe("Include Gmail Promotions/Social tabs"),
      include_muted_groups: z.boolean().optional().describe("Include muted WhatsApp groups"),
      refresh: z.boolean().optional().describe("Bypass cache"),
    },
    async ({ hours_back, include_promotions, include_muted_groups, refresh }) => {
      const res = await deps.aggregator.getPendingNotifications({
        hoursBack: hours_back,
        includePromotions: include_promotions,
        includeMutedGroups: include_muted_groups,
        refresh,
      });
      return jsonText(res);
    },
  );

  server.tool(
    "list_calendar_events",
    "Read-only upcoming Google Calendar events across calendars, optionally with next-meeting prep (attendees, description, Meet link).",
    {
      days: z.number().int().min(1).max(14).optional().describe("Days ahead to list (default 1)"),
      timezone: z.string().optional().describe("Optional IANA timezone"),
      include_meeting_prep: z.boolean().optional().describe("Also include next-meeting prep details"),
      refresh: z.boolean().optional().describe("Bypass cache"),
    },
    async ({ days, timezone, include_meeting_prep, refresh }) => {
      const agenda = await deps.gws.getCalendarAgenda({ days, timezone, refresh });
      const nextMeetingPrep = include_meeting_prep ? await deps.gws.getMeetingPrep() : undefined;
      return jsonText({
        ...agenda,
        ...(nextMeetingPrep !== undefined ? { nextMeetingPrep } : {}),
      });
    },
  );

  server.tool(
    "list_unread_emails",
    "Read-only unread Gmail inbox triage (sender, subject, date, labels, message ID).",
    {
      limit: z.number().int().min(1).max(50).optional().describe("Max unread emails (default 20)"),
      include_promotions: z.boolean().optional().describe("Include Promotions and Social emails"),
      refresh: z.boolean().optional().describe("Bypass cache"),
    },
    async ({ limit, include_promotions, refresh }) => {
      const res = await deps.gws.getUnreadEmails({
        limit,
        includePromotions: include_promotions,
        refresh,
      });
      return jsonText(res);
    },
  );

  server.tool(
    "read_email",
    "Read-only full plain-text body and headers of a single Gmail message by message_id.",
    {
      message_id: z.string().min(1).describe("Gmail message ID returned by list_unread_emails or search_workspace"),
    },
    async ({ message_id }) => {
      const detail = await deps.gws.readEmail(message_id);
      return jsonText(detail);
    },
  );

  server.tool(
    "list_whatsapp_unread",
    "Read-only unread WhatsApp chats separated into Direct Messages and Groups, with recent messages and wait time. Never marks messages read.",
    {
      include_muted: z.boolean().optional().describe("Include groups muted in BriefDesk"),
      messages_per_chat: z.number().int().min(1).max(15).optional().describe("Recent messages per chat (default 5)"),
    },
    async ({ include_muted, messages_per_chat }) => {
      const wa = deps.getWaStatus();
      const nowSec = Math.floor(Date.now() / 1000);
      const unread = deps.store.getUnreadChats({
        includeMuted: Boolean(include_muted),
        messagesPerChat: messages_per_chat ?? 5,
      });
      const items = unread.map(({ chat, recentMessages }) => ({
        jid: chat.jid,
        chatName: chat.name,
        isGroup: chat.isGroup,
        unreadCount: chat.unreadCount,
        mutedInBrief: chat.mutedInBrief,
        lastMessageTs: chat.lastMessageTs,
        waitingMinutes: chat.lastMessageTs > 0 ? Math.max(0, Math.round((nowSec - chat.lastMessageTs) / 60)) : 0,
        recentMessages: recentMessages.map((m) => ({
          sender: m.senderName,
          body: m.body,
          ts: m.ts,
          fromMe: m.fromMe,
        })),
      }));
      return jsonText({
        whatsapp_state: wa.state,
        directMessages: items.filter((i) => !i.isGroup),
        groups: items.filter((i) => i.isGroup),
      });
    },
  );

  server.tool(
    "read_whatsapp_chat",
    "Read-only recent message history for a specific WhatsApp contact or group by chat name or JID. Includes message IDs and media attachment metadata for download_whatsapp_media.",
    {
      chat: z.string().min(1).describe("Contact/group name (partial match supported) or full WhatsApp JID"),
      limit: z.number().int().min(1).max(100).optional().describe("Number of recent messages to return (default 25)"),
    },
    async ({ chat, limit }) => {
      const wa = deps.getWaStatus();
      const result = deps.store.readChatMessages(chat, limit ?? 25);
      return jsonText({
        whatsapp_state: wa.state,
        chat: result.chat,
        messages: result.messages.map((m) => ({
          id: m.id,
          sender: m.senderName,
          body: m.body,
          msgType: m.msgType,
          fromMe: m.fromMe,
          ts: m.ts,
          hasMedia: Boolean(m.mediaJson),
          ...(m.fileName ? { fileName: m.fileName } : {}),
          ...(m.mimeType ? { mimeType: m.mimeType } : {}),
          ...(m.fileSize ? { fileSize: m.fileSize } : {}),
        })),
      });
    },
  );

  server.tool(
    "search_whatsapp_contacts",
    "Search WhatsApp contacts, DMs, and groups by name or phone number. Use to disambiguate people with similar names and inspect whether sending is allowed or blocked.",
    {
      query: z.string().min(1).describe("Contact name, group title, phone digits, or JID"),
      limit: z.number().int().min(1).max(30).optional().describe("Max matches (default 15)"),
    },
    async ({ query, limit }) => {
      const matches = deps.store.findRecipientsByQuery(query, limit ?? 15);
      return jsonText({
        query,
        count: matches.length,
        matches,
      });
    },
  );

  server.tool(
    "get_whatsapp_group_info",
    "Read-only WhatsApp group metadata (subject, description, participant count, and whether sending is allowed or blocked).",
    {
      group: z.string().min(1).describe("Group name or @g.us JID"),
    },
    async ({ group }) => {
      const info = await deps.getWhatsAppGroupInfo(group);
      return jsonText(info);
    },
  );

  server.tool(
    "list_send_blocklist",
    "Read-only list of all WhatsApp people and groups on your BriefDesk Send Blocklist plus the global Block-All-Groups default setting. Only the human in the BriefDesk desktop app can modify this list.",
    {},
    async () => {
      return jsonText({
        blockAllGroupsDefault: deps.store.getBlockAllGroupsDefault(),
        blocklist: deps.store.listSendBlocklist(),
        note: "Blocked people and groups can never be messaged via MCP. Changes are only permitted inside the BriefDesk desktop app.",
      });
    },
  );

  server.tool(
    "download_whatsapp_media",
    "Download a WhatsApp document, PDF, image, voice note, or video into BriefDesk's sandboxed safe downloads folder and index it for later recall. Executable extensions are automatically quarantined with .download.",
    {
      message_id: z.string().min(1).describe("WhatsApp message ID from read_whatsapp_chat"),
      chat: z.string().optional().describe("Optional chat name or JID to narrow lookup"),
    },
    async ({ message_id, chat }) => {
      const result = await deps.downloadWhatsAppMedia(chat ?? "", message_id, deps.downloadsDir);
      return jsonText({
        ok: true,
        recalledFromCache: result.recalledFromCache,
        downloadsDir: deps.downloadsDir,
        file: result.record,
      });
    },
  );

  server.tool(
    "list_downloaded_files",
    "Recall previously downloaded WhatsApp files stored in BriefDesk's safe downloads folder by filename, chat name, or recency.",
    {
      query: z.string().optional().describe("Optional filename, MIME type, or keyword filter"),
      chat: z.string().optional().describe("Optional sender/chat name filter"),
      limit: z.number().int().min(1).max(50).optional().describe("Max files to return (default 25)"),
    },
    async ({ query, chat, limit }) => {
      const files = deps.store.listDownloadedFiles({ query, chat, limit: limit ?? 25 });
      return jsonText({
        downloadsDir: deps.downloadsDir,
        count: files.length,
        files,
      });
    },
  );

  server.tool(
    "prepare_whatsapp_send",
    "STEP 1 OF 2 to send a WhatsApp reply. Checks for duplicate names (refuses to guess if multiple contacts match), enforces the Send Blocklist and Block-All-Groups safety default, and returns a single-use 5-minute draft_id + confirmation_code. You MUST ask the user to explicitly confirm the exact recipient and message before calling confirm_whatsapp_send.",
    {
      recipient: z.string().min(1).describe("Recipient name, phone number, or exact JID"),
      message: z.string().min(1).max(4000).describe("Exact plain-text WhatsApp message to prepare"),
      quoted_message_id: z.string().optional().describe("Optional message ID to reply to (threaded reply)"),
    },
    async ({ recipient, message, quoted_message_id }) => {
      const prep = deps.draftManager.prepareSend({
        recipient,
        message,
        quotedMessageId: quoted_message_id,
      });
      return jsonText(prep);
    },
  );

  server.tool(
    "confirm_whatsapp_send",
    "STEP 2 OF 2 to send a WhatsApp message. ONLY call this AFTER showing the recipient name, phone/group, and exact message to the user and receiving their explicit Yes/Confirm reply. Re-checks the Send Blocklist before sending.",
    {
      draft_id: z.string().min(1).describe("draft_id returned by prepare_whatsapp_send"),
      confirmation_code: z.string().min(1).describe("confirmation_code returned by prepare_whatsapp_send"),
      user_confirmed: z.boolean().describe("Must be true ONLY after the user explicitly confirmed sending this exact message"),
    },
    async ({ draft_id, confirmation_code, user_confirmed }) => {
      const res = await deps.draftManager.confirmSend({
        draftId: draft_id,
        confirmationCode: confirmation_code,
        userConfirmed: user_confirmed,
        sender: deps.sendWhatsAppText,
      });
      return jsonText(res);
    },
  );

  server.tool(
    "search_workspace",
    "Read-only unified search across Gmail, local WhatsApp message cache (FTS5), and upcoming Google Calendar events.",
    {
      query: z.string().min(1).describe("Search term or phrase"),
      sources: z
        .array(z.enum(["gmail", "whatsapp", "calendar"]))
        .optional()
        .describe("Sources to search (default: all three)"),
      limit: z.number().int().min(1).max(30).optional().describe("Max hits per source (default 15)"),
    },
    async ({ query, sources, limit }) => {
      const res = await deps.aggregator.searchWorkspace({ query, sources, limit });
      return jsonText(res);
    },
  );

  return server;
}
