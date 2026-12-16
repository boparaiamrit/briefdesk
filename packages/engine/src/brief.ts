import {
  GwsAdapter,
  type CalendarEvent,
  type EmailSummary,
  type MeetingPrep,
  type TaskItem,
} from "./gws.js";
import { BriefStore, type ChatRecord, type MessageRecord } from "./store.js";
import type { WaStatusSnapshot } from "./whatsapp.js";

export interface SourceHealth {
  ok: boolean;
  state: string;
  user?: string;
  hint?: string;
}

export interface WhatsAppUnreadItem {
  jid: string;
  chatName: string;
  isGroup: boolean;
  unreadCount: number;
  mutedInBrief: boolean;
  lastMessageTs: number;
  waitingMinutes: number;
  recentMessages: Array<{
    sender: string;
    body: string;
    ts: number;
    fromMe: boolean;
  }>;
}

export interface TodayBriefResult {
  generatedAt: string;
  source_status: {
    gws: SourceHealth;
    whatsapp: SourceHealth;
  };
  calendar: {
    count: number;
    events: CalendarEvent[];
    nextMeetingPrep: MeetingPrep | null;
  };
  emails: {
    unreadEstimate: number;
    messages: EmailSummary[];
  };
  tasks: {
    count: number;
    items: TaskItem[];
  };
  whatsapp: {
    unreadChatCount: number;
    unreadMessageTotal: number;
    directMessages: WhatsAppUnreadItem[];
    groups: WhatsAppUnreadItem[];
  };
}

export interface PendingNotificationsResult {
  generatedAt: string;
  source_status: {
    gws: SourceHealth;
    whatsapp: SourceHealth;
  };
  emails: {
    count: number;
    items: EmailSummary[];
  };
  whatsapp: {
    directMessages: WhatsAppUnreadItem[];
    groups: WhatsAppUnreadItem[];
  };
  tasks: {
    count: number;
    items: TaskItem[];
  };
}

export interface SearchWorkspaceResult {
  query: string;
  source_status: {
    gws: SourceHealth;
    whatsapp: SourceHealth;
  };
  emails: EmailSummary[];
  calendar: CalendarEvent[];
  whatsapp: Array<{
    chatJid: string;
    chatName: string;
    isGroup: boolean;
    sender: string;
    body: string;
    ts: number;
  }>;
}

function toUnreadItem(
  entry: { chat: ChatRecord; recentMessages: MessageRecord[] },
  nowSec: number,
): WhatsAppUnreadItem {
  const waitingMinutes =
    entry.chat.lastMessageTs > 0
      ? Math.max(0, Math.round((nowSec - entry.chat.lastMessageTs) / 60))
      : 0;
  return {
    jid: entry.chat.jid,
    chatName: entry.chat.name,
    isGroup: entry.chat.isGroup,
    unreadCount: entry.chat.unreadCount,
    mutedInBrief: entry.chat.mutedInBrief,
    lastMessageTs: entry.chat.lastMessageTs,
    waitingMinutes,
    recentMessages: entry.recentMessages.map((m) => ({
      sender: m.senderName,
      body: m.body,
      ts: m.ts,
      fromMe: m.fromMe,
    })),
  };
}

export class BriefAggregator {
  private readonly gws: GwsAdapter;
  private readonly store: BriefStore;
  private readonly getWaStatus: () => WaStatusSnapshot;

  constructor(deps: {
    gws: GwsAdapter;
    store: BriefStore;
    getWaStatus: () => WaStatusSnapshot;
  }) {
    this.gws = deps.gws;
    this.store = deps.store;
    this.getWaStatus = deps.getWaStatus;
  }

  private buildWaHealth(wa: WaStatusSnapshot): SourceHealth {
    if (wa.state === "connected") {
      return {
        ok: true,
        state: wa.state,
        user: wa.selfName || wa.selfJid,
      };
    }
    const hint =
      wa.state === "qr_ready"
        ? "Open BriefDesk -> WhatsApp and scan the QR code to link your phone."
        : wa.state === "logged_out"
          ? "WhatsApp session was unlinked. Open BriefDesk -> WhatsApp -> Reconnect and scan a new QR code."
          : "WhatsApp is not linked yet. Open BriefDesk -> WhatsApp to link via QR or pairing code.";
    return {
      ok: false,
      state: wa.state,
      hint,
    };
  }

  async getTodayBrief(opts: {
    timezone?: string;
    refresh?: boolean;
    includeMutedGroups?: boolean;
  } = {}): Promise<TodayBriefResult> {
    const refresh = Boolean(opts.refresh);
    const waSnapshot = this.getWaStatus();
    const waHealth = this.buildWaHealth(waSnapshot);

    const [authRes, agendaRes, emailsRes, standupRes, prepRes] = await Promise.allSettled([
      this.gws.getAuthStatus(),
      this.gws.getCalendarAgenda({ days: 1, timezone: opts.timezone, refresh }),
      this.gws.getUnreadEmails({ limit: 15, includePromotions: false, refresh }),
      this.gws.getStandupReport(refresh),
      this.gws.getMeetingPrep(),
    ]);

    const auth = authRes.status === "fulfilled" ? authRes.value : null;
    const gwsOk = Boolean(
      auth?.authenticated &&
        (agendaRes.status === "fulfilled" || emailsRes.status === "fulfilled"),
    );

    const gwsHealth: SourceHealth = gwsOk
      ? { ok: true, state: "connected", user: auth?.user }
      : {
          ok: false,
          state: auth?.installed ? "unauthenticated" : "not_installed",
          hint: auth?.installed
            ? "Open BriefDesk -> Google Workspace and click Authorize with Google."
            : "Open BriefDesk -> Google Workspace to install and authorize the gws CLI.",
        };

    const events = agendaRes.status === "fulfilled" ? agendaRes.value.events : [];
    const emails = emailsRes.status === "fulfilled" ? emailsRes.value.messages : [];
    const emailEst = emailsRes.status === "fulfilled" ? emailsRes.value.resultSizeEstimate : 0;
    const tasks = standupRes.status === "fulfilled" ? standupRes.value.tasks : [];
    const nextMeetingPrep = prepRes.status === "fulfilled" ? prepRes.value : null;

    const nowSec = Math.floor(Date.now() / 1000);
    const waUnread = this.store
      .getUnreadChats({
        includeMuted: Boolean(opts.includeMutedGroups),
        messagesPerChat: 4,
      })
      .map((entry) => toUnreadItem(entry, nowSec));

    const directMessages = waUnread.filter((c) => !c.isGroup);
    const groups = waUnread.filter((c) => c.isGroup);
    const stats = this.store.getStats();

    return {
      generatedAt: new Date().toISOString(),
      source_status: {
        gws: gwsHealth,
        whatsapp: waHealth,
      },
      calendar: {
        count: events.length,
        events,
        nextMeetingPrep,
      },
      emails: {
        unreadEstimate: emailEst,
        messages: emails,
      },
      tasks: {
        count: tasks.length,
        items: tasks,
      },
      whatsapp: {
        unreadChatCount: stats.unreadChatCount,
        unreadMessageTotal: stats.unreadMessageTotal,
        directMessages,
        groups,
      },
    };
  }

  async getPendingNotifications(opts: {
    hoursBack?: number;
    includePromotions?: boolean;
    includeMutedGroups?: boolean;
    refresh?: boolean;
  } = {}): Promise<PendingNotificationsResult> {
    const refresh = Boolean(opts.refresh);
    const hoursBack = Math.max(1, Math.min(opts.hoursBack ?? 48, 168));
    const cutoffSec = Math.floor(Date.now() / 1000) - hoursBack * 3600;
    const waSnapshot = this.getWaStatus();
    const waHealth = this.buildWaHealth(waSnapshot);

    const [authRes, emailsRes, standupRes] = await Promise.allSettled([
      this.gws.getAuthStatus(),
      this.gws.getUnreadEmails({
        limit: 25,
        includePromotions: Boolean(opts.includePromotions),
        refresh,
      }),
      this.gws.getStandupReport(refresh),
    ]);

    const auth = authRes.status === "fulfilled" ? authRes.value : null;
    const gwsOk = Boolean(auth?.authenticated && emailsRes.status === "fulfilled");
    const gwsHealth: SourceHealth = gwsOk
      ? { ok: true, state: "connected", user: auth?.user }
      : {
          ok: false,
          state: auth?.installed ? "unauthenticated" : "not_installed",
          hint: "Open BriefDesk -> Google Workspace to finish authorizing gws CLI.",
        };

    const emails = emailsRes.status === "fulfilled" ? emailsRes.value.messages : [];
    const tasks = standupRes.status === "fulfilled" ? standupRes.value.tasks : [];

    const nowSec = Math.floor(Date.now() / 1000);
    const waUnread = this.store
      .getUnreadChats({
        includeMuted: Boolean(opts.includeMutedGroups),
        messagesPerChat: 4,
      })
      .filter((entry) => entry.chat.lastMessageTs === 0 || entry.chat.lastMessageTs >= cutoffSec)
      .map((entry) => toUnreadItem(entry, nowSec));

    return {
      generatedAt: new Date().toISOString(),
      source_status: {
        gws: gwsHealth,
        whatsapp: waHealth,
      },
      emails: {
        count: emails.length,
        items: emails,
      },
      whatsapp: {
        directMessages: waUnread.filter((c) => !c.isGroup),
        groups: waUnread.filter((c) => c.isGroup),
      },
      tasks: {
        count: tasks.length,
        items: tasks,
      },
    };
  }

  async searchWorkspace(opts: {
    query: string;
    sources?: Array<"gmail" | "whatsapp" | "calendar">;
    limit?: number;
  }): Promise<SearchWorkspaceResult> {
    const query = opts.query.trim();
    const limit = Math.max(1, Math.min(opts.limit ?? 15, 30));
    const sources = new Set(opts.sources ?? ["gmail", "whatsapp", "calendar"]);
    const waSnapshot = this.getWaStatus();
    const waHealth = this.buildWaHealth(waSnapshot);

    const [authRes, gmailRes, calRes] = await Promise.allSettled([
      this.gws.getAuthStatus(),
      sources.has("gmail") && query ? this.gws.searchEmails(query, limit) : Promise.resolve([]),
      sources.has("calendar") && query
        ? this.gws.getCalendarAgenda({ days: 14 })
        : Promise.resolve({ count: 0, events: [] }),
    ]);

    const auth = authRes.status === "fulfilled" ? authRes.value : null;
    const gwsHealth: SourceHealth = auth?.authenticated
      ? { ok: true, state: "connected", user: auth.user }
      : {
          ok: false,
          state: auth?.installed ? "unauthenticated" : "not_installed",
          hint: "Authorize Google Workspace in BriefDesk to search Gmail and Calendar.",
        };

    const emails = gmailRes.status === "fulfilled" ? gmailRes.value : [];
    const lowerQ = query.toLowerCase();
    const calendar =
      calRes.status === "fulfilled"
        ? calRes.value.events
            .filter(
              (ev) =>
                ev.summary.toLowerCase().includes(lowerQ) ||
                (ev.location ?? "").toLowerCase().includes(lowerQ),
            )
            .slice(0, limit)
        : [];

    const waHits =
      sources.has("whatsapp") && query
        ? this.store.searchMessages(query, limit).map((m) => ({
            chatJid: m.chatJid,
            chatName: m.chatName,
            isGroup: m.isGroup,
            sender: m.senderName,
            body: m.body,
            ts: m.ts,
          }))
        : [];

    return {
      query,
      source_status: {
        gws: gwsHealth,
        whatsapp: waHealth,
      },
      emails,
      calendar,
      whatsapp: waHits,
    };
  }
}
