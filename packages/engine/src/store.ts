import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export interface ChatRecord {
  jid: string;
  name: string;
  isGroup: boolean;
  unreadCount: number;
  mutedInBrief: boolean;
  lastMessageTs: number;
}

export interface MessageRecord {
  id: string;
  chatJid: string;
  senderJid: string;
  senderName: string;
  body: string;
  msgType: string;
  fromMe: boolean;
  ts: number;
  isUnread: boolean;
}

export interface StoreStats {
  chatCount: number;
  messageCount: number;
  unreadChatCount: number;
  unreadMessageTotal: number;
}

const FTS_RESERVED = new Set(["AND", "OR", "NOT", "NEAR"]);

/**
 * Safely converts free-text user queries into an FTS5 MATCH query without
 * triggering syntax errors on punctuation, colons, hyphens, or boolean ops.
 */
export function sanitizeFtsQuery(raw: string): string {
  const cleaned = raw
    .replace(/["'`*^():@]/g, " ")
    .replace(/[^\p{L}\p{N}_-]+/gu, " ")
    .trim();
  if (!cleaned) return "";

  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter((t) => t.length > 0 && !FTS_RESERVED.has(t.toUpperCase()));

  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
}

export class BriefStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chats (
        jid TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        is_group INTEGER NOT NULL DEFAULT 0,
        unread_count INTEGER NOT NULL DEFAULT 0,
        muted_in_brief INTEGER NOT NULL DEFAULT 0,
        last_message_ts INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS messages (
        chat_jid TEXT NOT NULL,
        id TEXT NOT NULL,
        sender_jid TEXT NOT NULL DEFAULT '',
        sender_name TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        msg_type TEXT NOT NULL DEFAULT 'text',
        from_me INTEGER NOT NULL DEFAULT 0,
        ts INTEGER NOT NULL DEFAULT 0,
        is_unread INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (chat_jid, id)
      );

      CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages(chat_jid, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        chat_jid UNINDEXED,
        msg_id UNINDEXED,
        sender_name,
        body
      );

      CREATE TABLE IF NOT EXISTS contacts (
        jid TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        notify TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  upsertContact(jid: string, name?: string, notify?: string, phone?: string): void {
    if (!jid) return;
    const stmt = this.db.prepare(`
      INSERT INTO contacts (jid, name, notify, phone)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END,
        notify = CASE WHEN excluded.notify != '' THEN excluded.notify ELSE contacts.notify END,
        phone = CASE WHEN excluded.phone != '' THEN excluded.phone ELSE contacts.phone END
    `);
    stmt.run(jid, name?.trim() ?? "", notify?.trim() ?? "", phone?.trim() ?? "");

    const bestName = name?.trim() || notify?.trim();
    if (bestName) {
      this.db
        .prepare(`UPDATE chats SET name = ? WHERE jid = ? AND (name = '' OR name = jid)`)
        .run(bestName, jid);
    }
  }

  resolveDisplayName(jid: string): string {
    const contact = this.db
      .prepare(`SELECT name, notify, phone FROM contacts WHERE jid = ?`)
      .get(jid) as { name?: string; notify?: string; phone?: string } | undefined;
    if (contact?.name) return contact.name;
    if (contact?.notify) return contact.notify;

    const chat = this.db.prepare(`SELECT name FROM chats WHERE jid = ?`).get(jid) as
      | { name?: string }
      | undefined;
    if (chat?.name) return chat.name;
    if (contact?.phone) return contact.phone;
    return jid.split("@")[0] || jid;
  }

  upsertChat(chat: Partial<ChatRecord> & { jid: string }): void {
    const now = Math.floor(Date.now() / 1000);
    const existing = this.db
      .prepare(`SELECT jid, name, is_group, unread_count, muted_in_brief, last_message_ts FROM chats WHERE jid = ?`)
      .get(chat.jid) as
      | {
          jid: string;
          name: string;
          is_group: number;
          unread_count: number;
          muted_in_brief: number;
          last_message_ts: number;
        }
      | undefined;

    const isGroup = chat.isGroup ?? (existing ? existing.is_group === 1 : chat.jid.endsWith("@g.us"));
    const name =
      (chat.name && chat.name.trim()) ||
      existing?.name ||
      this.resolveDisplayName(chat.jid);
    const unreadCount =
      chat.unreadCount !== undefined ? Math.max(0, chat.unreadCount) : (existing?.unread_count ?? 0);
    const mutedInBrief =
      chat.mutedInBrief !== undefined ? (chat.mutedInBrief ? 1 : 0) : (existing?.muted_in_brief ?? 0);
    const lastMessageTs = Math.max(chat.lastMessageTs ?? 0, existing?.last_message_ts ?? 0);

    this.db
      .prepare(`
        INSERT INTO chats (jid, name, is_group, unread_count, muted_in_brief, last_message_ts, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(jid) DO UPDATE SET
          name = excluded.name,
          is_group = excluded.is_group,
          unread_count = excluded.unread_count,
          muted_in_brief = excluded.muted_in_brief,
          last_message_ts = excluded.last_message_ts,
          updated_at = excluded.updated_at
      `)
      .run(chat.jid, name, isGroup ? 1 : 0, unreadCount, mutedInBrief, lastMessageTs, now);
  }

  getChatUnreadCount(jid: string): number {
    const existing = this.db.prepare(`SELECT unread_count FROM chats WHERE jid = ?`).get(jid) as
      | { unread_count: number }
      | undefined;
    return existing?.unread_count ?? 0;
  }

  incrementUnread(jid: string, delta: number, lastMessageTs: number): void {
    const nextUnread = Math.max(0, this.getChatUnreadCount(jid) + delta);
    this.upsertChat({ jid, unreadCount: nextUnread, lastMessageTs });
  }

  upsertMessage(msg: MessageRecord): boolean {
    if (!msg.chatJid || !msg.id) return false;
    const existed = this.db
      .prepare(`SELECT 1 FROM messages WHERE chat_jid = ? AND id = ?`)
      .get(msg.chatJid, msg.id);

    this.db
      .prepare(`
        INSERT INTO messages (chat_jid, id, sender_jid, sender_name, body, msg_type, from_me, ts, is_unread)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_jid, id) DO UPDATE SET
          sender_name = CASE WHEN excluded.sender_name != '' THEN excluded.sender_name ELSE messages.sender_name END,
          body = CASE WHEN excluded.body != '' THEN excluded.body ELSE messages.body END,
          ts = MAX(messages.ts, excluded.ts)
      `)
      .run(
        msg.chatJid,
        msg.id,
        msg.senderJid,
        msg.senderName,
        msg.body,
        msg.msgType,
        msg.fromMe ? 1 : 0,
        msg.ts,
        msg.isUnread ? 1 : 0,
      );

    if (!existed && msg.body.trim().length > 0) {
      this.db
        .prepare(`INSERT INTO messages_fts (chat_jid, msg_id, sender_name, body) VALUES (?, ?, ?, ?)`)
        .run(msg.chatJid, msg.id, msg.senderName, msg.body);
    }

    this.upsertChat({
      jid: msg.chatJid,
      isGroup: msg.chatJid.endsWith("@g.us"),
      lastMessageTs: msg.ts,
    });
    return !existed;
  }

  listChats(limit = 100): ChatRecord[] {
    const rows = this.db
      .prepare(`
        SELECT jid, name, is_group, unread_count, muted_in_brief, last_message_ts
        FROM chats
        ORDER BY last_message_ts DESC
        LIMIT ?
      `)
      .all(limit) as Array<{
      jid: string;
      name: string;
      is_group: number;
      unread_count: number;
      muted_in_brief: number;
      last_message_ts: number;
    }>;

    return rows.map((r) => ({
      jid: r.jid,
      name: r.name || r.jid.split("@")[0] || r.jid,
      isGroup: r.is_group === 1,
      unreadCount: r.unread_count,
      mutedInBrief: r.muted_in_brief === 1,
      lastMessageTs: r.last_message_ts,
    }));
  }

  getUnreadChats(opts: { includeMuted?: boolean; messagesPerChat?: number } = {}): Array<{
    chat: ChatRecord;
    recentMessages: MessageRecord[];
  }> {
    const includeMuted = opts.includeMuted ?? false;
    const messagesPerChat = Math.max(1, Math.min(opts.messagesPerChat ?? 5, 25));
    const rows = this.db
      .prepare(`
        SELECT jid, name, is_group, unread_count, muted_in_brief, last_message_ts
        FROM chats
        WHERE unread_count > 0
          ${includeMuted ? "" : "AND muted_in_brief = 0"}
        ORDER BY last_message_ts DESC
        LIMIT 50
      `)
      .all() as Array<{
      jid: string;
      name: string;
      is_group: number;
      unread_count: number;
      muted_in_brief: number;
      last_message_ts: number;
    }>;

    const msgStmt = this.db.prepare(`
      SELECT id, chat_jid, sender_jid, sender_name, body, msg_type, from_me, ts, is_unread
      FROM messages
      WHERE chat_jid = ?
      ORDER BY ts DESC
      LIMIT ?
    `);

    return rows.map((r) => {
      const chat: ChatRecord = {
        jid: r.jid,
        name: r.name || r.jid.split("@")[0] || r.jid,
        isGroup: r.is_group === 1,
        unreadCount: r.unread_count,
        mutedInBrief: r.muted_in_brief === 1,
        lastMessageTs: r.last_message_ts,
      };
      const rawMsgs = msgStmt.all(r.jid, messagesPerChat) as Array<{
        id: string;
        chat_jid: string;
        sender_jid: string;
        sender_name: string;
        body: string;
        msg_type: string;
        from_me: number;
        ts: number;
        is_unread: number;
      }>;
      const recentMessages = rawMsgs
        .map((m) => ({
          id: m.id,
          chatJid: m.chat_jid,
          senderJid: m.sender_jid,
          senderName: m.sender_name || this.resolveDisplayName(m.sender_jid),
          body: m.body,
          msgType: m.msg_type,
          fromMe: m.from_me === 1,
          ts: m.ts,
          isUnread: m.is_unread === 1,
        }))
        .reverse();
      return { chat, recentMessages };
    });
  }

  readChatMessages(
    chatQueryOrJid: string,
    limit = 25,
  ): { chat: ChatRecord | null; messages: MessageRecord[] } {
    const trimmed = chatQueryOrJid.trim();
    if (!trimmed) return { chat: null, messages: [] };
    const safeLimit = Math.max(1, Math.min(limit, 100));

    let row = this.db
      .prepare(
        `SELECT jid, name, is_group, unread_count, muted_in_brief, last_message_ts FROM chats WHERE jid = ?`,
      )
      .get(trimmed) as
      | {
          jid: string;
          name: string;
          is_group: number;
          unread_count: number;
          muted_in_brief: number;
          last_message_ts: number;
        }
      | undefined;

    if (!row) {
      row = this.db
        .prepare(`
          SELECT jid, name, is_group, unread_count, muted_in_brief, last_message_ts
          FROM chats
          WHERE LOWER(name) LIKE LOWER(?) OR LOWER(jid) LIKE LOWER(?)
          ORDER BY last_message_ts DESC
          LIMIT 1
        `)
        .get(`%${trimmed}%`, `%${trimmed}%`) as typeof row;
    }

    if (!row) return { chat: null, messages: [] };

    const chat: ChatRecord = {
      jid: row.jid,
      name: row.name || row.jid.split("@")[0] || row.jid,
      isGroup: row.is_group === 1,
      unreadCount: row.unread_count,
      mutedInBrief: row.muted_in_brief === 1,
      lastMessageTs: row.last_message_ts,
    };

    const rawMsgs = this.db
      .prepare(`
        SELECT id, chat_jid, sender_jid, sender_name, body, msg_type, from_me, ts, is_unread
        FROM messages
        WHERE chat_jid = ?
        ORDER BY ts DESC
        LIMIT ?
      `)
      .all(chat.jid, safeLimit) as Array<{
      id: string;
      chat_jid: string;
      sender_jid: string;
      sender_name: string;
      body: string;
      msg_type: string;
      from_me: number;
      ts: number;
      is_unread: number;
    }>;

    return {
      chat,
      messages: rawMsgs
        .map((m) => ({
          id: m.id,
          chatJid: m.chat_jid,
          senderJid: m.sender_jid,
          senderName: m.sender_name || this.resolveDisplayName(m.sender_jid),
          body: m.body,
          msgType: m.msg_type,
          fromMe: m.from_me === 1,
          ts: m.ts,
          isUnread: m.is_unread === 1,
        }))
        .reverse(),
    };
  }

  setChatMuted(jid: string, muted: boolean): boolean {
    const res = this.db
      .prepare(`UPDATE chats SET muted_in_brief = ? WHERE jid = ?`)
      .run(muted ? 1 : 0, jid);
    return Number(res.changes) > 0;
  }

  searchMessages(
    query: string,
    limit = 20,
  ): Array<MessageRecord & { chatName: string; isGroup: boolean }> {
    const ftsQuery = sanitizeFtsQuery(query);
    if (!ftsQuery) return [];
    const safeLimit = Math.max(1, Math.min(limit, 50));

    try {
      const rows = this.db
        .prepare(`
          SELECT m.id, m.chat_jid, m.sender_jid, m.sender_name, m.body, m.msg_type, m.from_me, m.ts, m.is_unread,
                 COALESCE(c.name, m.chat_jid) AS chat_name,
                 COALESCE(c.is_group, 0) AS is_group
          FROM messages_fts f
          JOIN messages m ON m.chat_jid = f.chat_jid AND m.id = f.msg_id
          LEFT JOIN chats c ON c.jid = m.chat_jid
          WHERE messages_fts MATCH ?
          ORDER BY m.ts DESC
          LIMIT ?
        `)
        .all(ftsQuery, safeLimit) as Array<{
        id: string;
        chat_jid: string;
        sender_jid: string;
        sender_name: string;
        body: string;
        msg_type: string;
        from_me: number;
        ts: number;
        is_unread: number;
        chat_name: string;
        is_group: number;
      }>;

      return rows.map((r) => ({
        id: r.id,
        chatJid: r.chat_jid,
        senderJid: r.sender_jid,
        senderName: r.sender_name,
        body: r.body,
        msgType: r.msg_type,
        fromMe: r.from_me === 1,
        ts: r.ts,
        isUnread: r.is_unread === 1,
        chatName: r.chat_name,
        isGroup: r.is_group === 1,
      }));
    } catch {
      return [];
    }
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(`INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(key, value);
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare(`SELECT value FROM sync_meta WHERE key = ?`).get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  getStats(): StoreStats {
    const chatRow = this.db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN unread_count > 0 AND muted_in_brief = 0 THEN 1 ELSE 0 END) AS unread_chats, COALESCE(SUM(CASE WHEN muted_in_brief = 0 THEN unread_count ELSE 0 END), 0) AS unread_msgs FROM chats`,
      )
      .get() as { total: number; unread_chats: number | null; unread_msgs: number | null };
    const msgRow = this.db.prepare(`SELECT COUNT(*) AS total FROM messages`).get() as {
      total: number;
    };

    return {
      chatCount: Number(chatRow.total ?? 0),
      messageCount: Number(msgRow.total ?? 0),
      unreadChatCount: Number(chatRow.unread_chats ?? 0),
      unreadMessageTotal: Number(chatRow.unread_msgs ?? 0),
    };
  }

  wipe(): void {
    this.db.exec(`
      DELETE FROM messages;
      DELETE FROM messages_fts;
      DELETE FROM chats;
      DELETE FROM contacts;
      DELETE FROM sync_meta;
    `);
  }

  close(): void {
    this.db.close();
  }
}
