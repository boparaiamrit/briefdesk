import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BriefAggregator } from "./brief.js";
import { GwsAdapter } from "./gws.js";
import { BriefStore } from "./store.js";
import type { WaStatusSnapshot } from "./whatsapp.js";

export interface McpDeps {
  gws: GwsAdapter;
  store: BriefStore;
  aggregator: BriefAggregator;
  getWaStatus: () => WaStatusSnapshot;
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
    "Read-only recent message history for a specific WhatsApp contact or group by chat name or JID.",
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
          sender: m.senderName,
          body: m.body,
          msgType: m.msgType,
          fromMe: m.fromMe,
          ts: m.ts,
        })),
      });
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
