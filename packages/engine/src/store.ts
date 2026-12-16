import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export interface ChatRecord {
  jid: string;
  name: string;
  phone?: string;
  isGroup: boolean;
  unreadCount: number;
  mutedInBrief: boolean;
  sendBlocked: boolean;
  groupSendAllowed: boolean;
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
  mediaJson?: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
}

export interface SendBlocklistEntry {
  jid: string;
  name: string;
  isGroup: boolean;
  reason: string;
  createdAt: number;
}

export interface DownloadedFileRecord {
  id: number;
  chatJid: string;
  chatName: string;
  messageId: string;
  fileName: string;
  savedPath: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  warning: string;
  downloadedAt: number;
}

export interface SendAuditRecord {
  id: number;
  draftId: string;
  recipientJid: string;
  recipientName: string;
  isGroup: boolean;
  body: string;
  quotedMessageId: string;
  status: string;
  error: string;
  createdAt: number;
}

export interface RecipientCandidate {
  jid: string;
  name: string;
  phone: string;
  isGroup: boolean;
  lastMessageTs: number;
  lastMessagePreview: string;
  sendAllowed: boolean;
  blockReason?: string;
}

export interface StoreStats {
  chatCount: number;
  messageCount: number;
  unreadChatCount: number;
  unreadMessageTotal: number;
}

const FTS_RESERVED = new Set(["AND", "OR", "NOT", "NEAR"]);

export function isPlaceholderName(name: string | null | undefined, jid: string): boolean {
  const n = (name ?? "").trim();
  if (!n) return true;
  if (n === jid) return true;
  const userPart = jid.split("@")[0] ?? "";
  if (userPart && n === userPart) return true;
  // Pure digits / phone-only string (e.g. "280367042957481" or "+919876543210")
  if (/^\+?[\d\s()-]{6,}$/.test(n)) return true;
  return false;
}

function normalizePnJid(input: string): { pnJid: string; phone: string } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const user = trimmed.split("@")[0]?.split(":")[0] ?? "";
  const digits = user.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return { pnJid: `${digits}@s.whatsapp.net`, phone: `+${digits}` };
}

function normalizeLidJid(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const user = trimmed.split("@")[0]?.split(":")[0] ?? "";
  const digits = user.replace(/\D/g, "");
  if (!digits) return null;
  return `${digits}@lid`;
}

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

      CREATE TABLE IF NOT EXISTS lid_mappings (
        lid TEXT PRIMARY KEY,
        pn_jid TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_lid_mappings_pn ON lid_mappings(pn_jid);

      CREATE TABLE IF NOT EXISTS sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS send_blocklist (
        jid TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        is_group INTEGER NOT NULL DEFAULT 0,
        reason TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS downloaded_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_jid TEXT NOT NULL,
        chat_name TEXT NOT NULL DEFAULT '',
        message_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        saved_path TEXT NOT NULL,
        mime_type TEXT NOT NULL DEFAULT '',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL DEFAULT '',
        warning TEXT NOT NULL DEFAULT '',
        downloaded_at INTEGER NOT NULL DEFAULT 0,
        UNIQUE(chat_jid, message_id)
      );

      CREATE TABLE IF NOT EXISTS send_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        draft_id TEXT NOT NULL DEFAULT '',
        recipient_jid TEXT NOT NULL,
        recipient_name TEXT NOT NULL DEFAULT '',
        is_group INTEGER NOT NULL DEFAULT 0,
        body TEXT NOT NULL,
        quoted_message_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0
      );
    `);

    // Idempotent column migrations so existing user databases upgrade cleanly with zero data loss
    const ensureColumn = (table: string, col: string, ddl: string) => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === col)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl};`);
      }
    };
    ensureColumn("chats", "send_blocked", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn("chats", "group_send_allowed", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn("messages", "media_json", "TEXT NOT NULL DEFAULT ''");
    ensureColumn("messages", "file_name", "TEXT NOT NULL DEFAULT ''");
    ensureColumn("messages", "mime_type", "TEXT NOT NULL DEFAULT ''");
    ensureColumn("messages", "file_size", "INTEGER NOT NULL DEFAULT 0");
  }

  upsertLidMapping(lidInput: string, pnInput: string): void {
    const lid = normalizeLidJid(lidInput);
    const pn = normalizePnJid(pnInput);
    if (!lid || !pn) return;

    this.db
      .prepare(`
        INSERT INTO lid_mappings (lid, pn_jid, phone)
        VALUES (?, ?, ?)
        ON CONFLICT(lid) DO UPDATE SET
          pn_jid = excluded.pn_jid,
          phone = excluded.phone
      `)
      .run(lid, pn.pnJid, pn.phone);

    // Immediately upgrade the @lid chat name if it only holds a placeholder
    const chat = this.db.prepare(`SELECT name, is_group FROM chats WHERE jid = ?`).get(lid) as
      | { name: string; is_group: number }
      | undefined;
    if (chat && chat.is_group === 0 && isPlaceholderName(chat.name, lid)) {
      const resolved = this.resolveDisplayName(lid);
      if (resolved && resolved !== chat.name) {
        this.db.prepare(`UPDATE chats SET name = ? WHERE jid = ?`).run(resolved, lid);
      }
    }
  }

  private resolvePhoneForJid(jid: string): string {
    if (jid.endsWith("@g.us")) return "";
    if (jid.endsWith("@s.whatsapp.net")) {
      const digits = (jid.split("@")[0]?.split(":")[0] ?? "").replace(/\D/g, "");
      return digits ? `+${digits}` : "";
    }
    if (jid.endsWith("@lid")) {
      const m = this.db.prepare(`SELECT phone FROM lid_mappings WHERE lid = ?`).get(jid) as
        | { phone?: string }
        | undefined;
      if (m?.phone) return m.phone;
    }
    const ct = this.db.prepare(`SELECT phone FROM contacts WHERE jid = ?`).get(jid) as
      | { phone?: string }
      | undefined;
    if (ct?.phone) {
      const digits = ct.phone.replace(/\D/g, "");
      return digits ? `+${digits}` : "";
    }
    return "";
  }

  upsertContact(jid: string, name?: string, notify?: string, phone?: string): void {
    if (!jid) return;
    const cleanName = name?.trim() ?? "";
    const cleanNotify = notify?.trim() ?? "";
    const cleanPhone = phone?.trim() ?? "";
    const stmt = this.db.prepare(`
      INSERT INTO contacts (jid, name, notify, phone)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END,
        notify = CASE WHEN excluded.notify != '' THEN excluded.notify ELSE contacts.notify END,
        phone = CASE WHEN excluded.phone != '' THEN excluded.phone ELSE contacts.phone END
    `);
    stmt.run(jid, cleanName, cleanNotify, cleanPhone);

    const bestName = cleanName || cleanNotify;
    if (bestName && !isPlaceholderName(bestName, jid)) {
      // Upgrade direct chat row if it currently has a numeric/raw placeholder
      const directChat = this.db.prepare(`SELECT name, is_group FROM chats WHERE jid = ?`).get(jid) as
        | { name: string; is_group: number }
        | undefined;
      if (directChat && directChat.is_group === 0 && isPlaceholderName(directChat.name, jid)) {
        this.db.prepare(`UPDATE chats SET name = ? WHERE jid = ?`).run(bestName, jid);
      }

      // Also upgrade any @lid chat mapped to this @s.whatsapp.net JID!
      const mappedLids = this.db
        .prepare(`SELECT lid FROM lid_mappings WHERE pn_jid = ?`)
        .all(jid) as Array<{ lid: string }>;
      for (const row of mappedLids) {
        const lidChat = this.db
          .prepare(`SELECT name, is_group FROM chats WHERE jid = ?`)
          .get(row.lid) as { name: string; is_group: number } | undefined;
        if (lidChat && lidChat.is_group === 0 && isPlaceholderName(lidChat.name, row.lid)) {
          this.db.prepare(`UPDATE chats SET name = ? WHERE jid = ?`).run(bestName, row.lid);
        }
      }
    }
  }

  resolveDisplayName(jid: string): string {
    // 1. Direct contact record on this JID
    const contact = this.db
      .prepare(`SELECT name, notify, phone FROM contacts WHERE jid = ?`)
      .get(jid) as { name?: string; notify?: string; phone?: string } | undefined;
    if (contact?.name && !isPlaceholderName(contact.name, jid)) return contact.name;
    if (contact?.notify && !isPlaceholderName(contact.notify, jid)) return contact.notify;

    // 2. Linked LID -> PN contact record
    let mappedPhone = "";
    if (jid.endsWith("@lid")) {
      const mapping = this.db
        .prepare(`SELECT pn_jid, phone FROM lid_mappings WHERE lid = ?`)
        .get(jid) as { pn_jid: string; phone: string } | undefined;
      if (mapping) {
        mappedPhone = mapping.phone;
        const pnContact = this.db
          .prepare(`SELECT name, notify FROM contacts WHERE jid = ?`)
          .get(mapping.pn_jid) as { name?: string; notify?: string } | undefined;
        if (pnContact?.name && !isPlaceholderName(pnContact.name, mapping.pn_jid)) {
          return pnContact.name;
        }
        if (pnContact?.notify && !isPlaceholderName(pnContact.notify, mapping.pn_jid)) {
          return pnContact.notify;
        }
      }
    }

    // 3. Existing non-placeholder chat name
    const chat = this.db.prepare(`SELECT name, is_group FROM chats WHERE jid = ?`).get(jid) as
      | { name?: string; is_group: number }
      | undefined;
    if (chat?.name && (chat.is_group === 1 || !isPlaceholderName(chat.name, jid))) {
      return chat.name;
    }

    // 4. Latest non-placeholder incoming pushName from messages in this DM
    if (!jid.endsWith("@g.us")) {
      const msg = this.db
        .prepare(`
          SELECT sender_name FROM messages
          WHERE chat_jid = ? AND from_me = 0 AND sender_name != '' AND sender_name != 'Me'
          ORDER BY ts DESC
          LIMIT 5
        `)
        .all(jid) as Array<{ sender_name: string }>;
      for (const row of msg) {
        if (!isPlaceholderName(row.sender_name, jid)) {
          return row.sender_name;
        }
      }
    }

    // 5. Real mapped phone number (+91...) instead of raw opaque @lid digits
    if (mappedPhone) return mappedPhone;
    if (contact?.phone) {
      const digits = contact.phone.replace(/\D/g, "");
      if (digits) return `+${digits}`;
    }
    return jid.split("@")[0] || jid;
  }

  backfillChatNames(): number {
    const dmChats = this.db
      .prepare(`SELECT jid, name FROM chats WHERE is_group = 0`)
      .all() as Array<{ jid: string; name: string }>;
    const updateStmt = this.db.prepare(`UPDATE chats SET name = ? WHERE jid = ?`);
    let updated = 0;
    for (const ch of dmChats) {
      if (!isPlaceholderName(ch.name, ch.jid)) continue;
      const resolved = this.resolveDisplayName(ch.jid);
      if (resolved && resolved !== ch.name) {
        updateStmt.run(resolved, ch.jid);
        updated++;
      }
    }
    return updated;
  }

  upsertChat(chat: Partial<ChatRecord> & { jid: string }): void {
    const now = Math.floor(Date.now() / 1000);
    const existing = this.db
      .prepare(
        `SELECT jid, name, is_group, unread_count, muted_in_brief, send_blocked, group_send_allowed, last_message_ts FROM chats WHERE jid = ?`,
      )
      .get(chat.jid) as
      | {
          jid: string;
          name: string;
          is_group: number;
          unread_count: number;
          muted_in_brief: number;
          send_blocked: number;
          group_send_allowed: number;
          last_message_ts: number;
        }
      | undefined;

    const isGroup = chat.isGroup ?? (existing ? existing.is_group === 1 : chat.jid.endsWith("@g.us"));
    const incomingName = chat.name && chat.name.trim() ? chat.name.trim() : "";
    const existingName = existing?.name ?? "";
    const name =
      (incomingName && (isGroup || !isPlaceholderName(incomingName, chat.jid)))
        ? incomingName
        : (existingName && (isGroup || !isPlaceholderName(existingName, chat.jid)))
          ? existingName
          : this.resolveDisplayName(chat.jid) || incomingName || existingName;
    const unreadCount =
      chat.unreadCount !== undefined ? Math.max(0, chat.unreadCount) : (existing?.unread_count ?? 0);
    const mutedInBrief =
      chat.mutedInBrief !== undefined ? (chat.mutedInBrief ? 1 : 0) : (existing?.muted_in_brief ?? 0);
    const sendBlocked =
      chat.sendBlocked !== undefined ? (chat.sendBlocked ? 1 : 0) : (existing?.send_blocked ?? 0);
    const groupSendAllowed =
      chat.groupSendAllowed !== undefined
        ? (chat.groupSendAllowed ? 1 : 0)
        : (existing?.group_send_allowed ?? 0);
    const lastMessageTs = Math.max(chat.lastMessageTs ?? 0, existing?.last_message_ts ?? 0);

    this.db
      .prepare(`
        INSERT INTO chats (jid, name, is_group, unread_count, muted_in_brief, send_blocked, group_send_allowed, last_message_ts, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(jid) DO UPDATE SET
          name = excluded.name,
          is_group = excluded.is_group,
          unread_count = excluded.unread_count,
          muted_in_brief = excluded.muted_in_brief,
          send_blocked = excluded.send_blocked,
          group_send_allowed = excluded.group_send_allowed,
          last_message_ts = excluded.last_message_ts,
          updated_at = excluded.updated_at
      `)
      .run(
        chat.jid,
        name,
        isGroup ? 1 : 0,
        unreadCount,
        mutedInBrief,
        sendBlocked,
        groupSendAllowed,
        lastMessageTs,
        now,
      );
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
        INSERT INTO messages (chat_jid, id, sender_jid, sender_name, body, msg_type, from_me, ts, is_unread, media_json, file_name, mime_type, file_size)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_jid, id) DO UPDATE SET
          sender_name = CASE WHEN excluded.sender_name != '' THEN excluded.sender_name ELSE messages.sender_name END,
          body = CASE WHEN excluded.body != '' THEN excluded.body ELSE messages.body END,
          ts = MAX(messages.ts, excluded.ts),
          media_json = CASE WHEN excluded.media_json != '' THEN excluded.media_json ELSE messages.media_json END,
          file_name = CASE WHEN excluded.file_name != '' THEN excluded.file_name ELSE messages.file_name END,
          mime_type = CASE WHEN excluded.mime_type != '' THEN excluded.mime_type ELSE messages.mime_type END,
          file_size = CASE WHEN excluded.file_size > 0 THEN excluded.file_size ELSE messages.file_size END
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
        msg.mediaJson ?? "",
        msg.fileName ?? "",
        msg.mimeType ?? "",
        msg.fileSize ?? 0,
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
        SELECT c.jid, c.name, c.is_group, c.unread_count, c.muted_in_brief,
               CASE WHEN c.send_blocked = 1 OR b.jid IS NOT NULL THEN 1 ELSE 0 END AS send_blocked,
               c.group_send_allowed, c.last_message_ts
        FROM chats c
        LEFT JOIN send_blocklist b ON b.jid = c.jid
        ORDER BY c.last_message_ts DESC
        LIMIT ?
      `)
      .all(limit) as Array<{
      jid: string;
      name: string;
      is_group: number;
      unread_count: number;
      muted_in_brief: number;
      send_blocked: number;
      group_send_allowed: number;
      last_message_ts: number;
    }>;

    return rows.map((r) => ({
      jid: r.jid,
      name: r.name || r.jid.split("@")[0] || r.jid,
      phone: r.is_group === 1 ? "" : this.resolvePhoneForJid(r.jid),
      isGroup: r.is_group === 1,
      unreadCount: r.unread_count,
      mutedInBrief: r.muted_in_brief === 1,
      sendBlocked: r.send_blocked === 1,
      groupSendAllowed: r.group_send_allowed === 1,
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
        SELECT c.jid, c.name, c.is_group, c.unread_count, c.muted_in_brief,
               CASE WHEN c.send_blocked = 1 OR b.jid IS NOT NULL THEN 1 ELSE 0 END AS send_blocked,
               c.group_send_allowed, c.last_message_ts
        FROM chats c
        LEFT JOIN send_blocklist b ON b.jid = c.jid
        WHERE c.unread_count > 0
          ${includeMuted ? "" : "AND c.muted_in_brief = 0"}
        ORDER BY c.last_message_ts DESC
        LIMIT 50
      `)
      .all() as Array<{
      jid: string;
      name: string;
      is_group: number;
      unread_count: number;
      muted_in_brief: number;
      send_blocked: number;
      group_send_allowed: number;
      last_message_ts: number;
    }>;

    const msgStmt = this.db.prepare(`
      SELECT id, chat_jid, sender_jid, sender_name, body, msg_type, from_me, ts, is_unread, media_json, file_name, mime_type, file_size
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
        sendBlocked: r.send_blocked === 1,
        groupSendAllowed: r.group_send_allowed === 1,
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
        media_json: string;
        file_name: string;
        mime_type: string;
        file_size: number;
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
          mediaJson: m.media_json || undefined,
          fileName: m.file_name || undefined,
          mimeType: m.mime_type || undefined,
          fileSize: m.file_size || undefined,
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
        `SELECT c.jid, c.name, c.is_group, c.unread_count, c.muted_in_brief,
                CASE WHEN c.send_blocked = 1 OR b.jid IS NOT NULL THEN 1 ELSE 0 END AS send_blocked,
                c.group_send_allowed, c.last_message_ts
         FROM chats c LEFT JOIN send_blocklist b ON b.jid = c.jid WHERE c.jid = ?`,
      )
      .get(trimmed) as
      | {
          jid: string;
          name: string;
          is_group: number;
          unread_count: number;
          muted_in_brief: number;
          send_blocked: number;
          group_send_allowed: number;
          last_message_ts: number;
        }
      | undefined;

    if (!row) {
      row = this.db
        .prepare(`
          SELECT c.jid, c.name, c.is_group, c.unread_count, c.muted_in_brief,
                 CASE WHEN c.send_blocked = 1 OR b.jid IS NOT NULL THEN 1 ELSE 0 END AS send_blocked,
                 c.group_send_allowed, c.last_message_ts
          FROM chats c LEFT JOIN send_blocklist b ON b.jid = c.jid
          WHERE LOWER(c.name) LIKE LOWER(?) OR LOWER(c.jid) LIKE LOWER(?)
          ORDER BY c.last_message_ts DESC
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
      sendBlocked: row.send_blocked === 1,
      groupSendAllowed: row.group_send_allowed === 1,
      lastMessageTs: row.last_message_ts,
    };

    const rawMsgs = this.db
      .prepare(`
        SELECT id, chat_jid, sender_jid, sender_name, body, msg_type, from_me, ts, is_unread, media_json, file_name, mime_type, file_size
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
      media_json: string;
      file_name: string;
      mime_type: string;
      file_size: number;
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
          mediaJson: m.media_json || undefined,
          fileName: m.file_name || undefined,
          mimeType: m.mime_type || undefined,
          fileSize: m.file_size || undefined,
        }))
        .reverse(),
    };
  }

  getBlockAllGroupsDefault(): boolean {
    const val = this.getMeta("block_all_groups_by_default");
    return val === null ? true : val !== "0";
  }

  setBlockAllGroupsDefault(enabled: boolean): void {
    this.setMeta("block_all_groups_by_default", enabled ? "1" : "0");
  }

  setSendBlocked(jid: string, blocked: boolean, name?: string, reason?: string): void {
    const cleanJid = jid.trim();
    if (!cleanJid) return;
    const isGroup = cleanJid.endsWith("@g.us");
    const display = (name && name.trim()) || this.resolveDisplayName(cleanJid);
    this.db.prepare(`UPDATE chats SET send_blocked = ? WHERE jid = ?`).run(blocked ? 1 : 0, cleanJid);
    if (blocked) {
      this.db
        .prepare(`
          INSERT INTO send_blocklist (jid, name, is_group, reason, created_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(jid) DO UPDATE SET
            name = CASE WHEN excluded.name != '' THEN excluded.name ELSE send_blocklist.name END,
            reason = CASE WHEN excluded.reason != '' THEN excluded.reason ELSE send_blocklist.reason END
        `)
        .run(cleanJid, display, isGroup ? 1 : 0, reason?.trim() ?? "", Math.floor(Date.now() / 1000));
    } else {
      this.db.prepare(`DELETE FROM send_blocklist WHERE jid = ?`).run(cleanJid);
    }
  }

  setGroupSendAllowed(jid: string, allowed: boolean): boolean {
    const cleanJid = jid.trim();
    if (!cleanJid) return false;
    const res = this.db
      .prepare(`UPDATE chats SET group_send_allowed = ? WHERE jid = ?`)
      .run(allowed ? 1 : 0, cleanJid);
    return Number(res.changes) > 0;
  }

  listSendBlocklist(): SendBlocklistEntry[] {
    const rows = this.db
      .prepare(`SELECT jid, name, is_group, reason, created_at FROM send_blocklist ORDER BY created_at DESC, name ASC`)
      .all() as Array<{
      jid: string;
      name: string;
      is_group: number;
      reason: string;
      created_at: number;
    }>;
    return rows.map((r) => ({
      jid: r.jid,
      name: r.name || this.resolveDisplayName(r.jid),
      isGroup: r.is_group === 1,
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }

  isSendAllowed(jid: string, isGroupHint?: boolean): { allowed: boolean; reason?: string } {
    const cleanJid = jid.trim();
    if (!cleanJid) return { allowed: false, reason: "Empty recipient JID." };

    const blockedRow = this.db
      .prepare(`SELECT reason FROM send_blocklist WHERE jid = ?`)
      .get(cleanJid) as { reason?: string } | undefined;
    const chatRow = this.db
      .prepare(`SELECT is_group, send_blocked, group_send_allowed FROM chats WHERE jid = ?`)
      .get(cleanJid) as
      | { is_group: number; send_blocked: number; group_send_allowed: number }
      | undefined;

    if (blockedRow || chatRow?.send_blocked === 1) {
      const detail = blockedRow?.reason ? ` (${blockedRow.reason})` : "";
      return {
        allowed: false,
        reason: `Recipient is on your BriefDesk Send Blocklist${detail}. Claude/Codex cannot send messages to blocked contacts or groups.`,
      };
    }

    const isGroup = isGroupHint ?? (chatRow ? chatRow.is_group === 1 : cleanJid.endsWith("@g.us"));
    if (isGroup && this.getBlockAllGroupsDefault() && chatRow?.group_send_allowed !== 1) {
      return {
        allowed: false,
        reason:
          "Sending to WhatsApp groups is blocked by default for safety. Open BriefDesk -> WhatsApp -> Send Safety to explicitly allow this group.",
      };
    }

    return { allowed: true };
  }

  findRecipientsByQuery(query: string, limit = 15): RecipientCandidate[] {
    const q = query.trim();
    if (!q) return [];
    const safeLimit = Math.max(1, Math.min(limit, 30));

    // Exact JID shortcut
    if (q.includes("@")) {
      const chatRow = this.db
        .prepare(`SELECT jid, name, is_group, last_message_ts FROM chats WHERE LOWER(jid) = LOWER(?)`)
        .get(q) as
        | { jid: string; name: string; is_group: number; last_message_ts: number }
        | undefined;
      const lastMsg = this.db
        .prepare(`SELECT body FROM messages WHERE chat_jid = ? ORDER BY ts DESC LIMIT 1`)
        .get(chatRow?.jid ?? q) as { body?: string } | undefined;
      const isGroup = chatRow ? chatRow.is_group === 1 : q.endsWith("@g.us");
      const jid = chatRow?.jid ?? q;
      const policy = this.isSendAllowed(jid, isGroup);
      return [
        {
          jid,
          name: chatRow?.name || this.resolveDisplayName(jid),
          phone: isGroup ? "" : jid.split("@")[0] || "",
          isGroup,
          lastMessageTs: chatRow?.last_message_ts ?? 0,
          lastMessagePreview: (lastMsg?.body ?? "").slice(0, 120),
          sendAllowed: policy.allowed,
          blockReason: policy.reason,
        },
      ];
    }

    const digits = q.replace(/\D/g, "");
    const likeName = `%${q}%`;
    const likeDigits = digits.length >= 4 ? `%${digits}%` : likeName;

    const chatRows = this.db
      .prepare(`
        SELECT c.jid, c.name, c.is_group, c.last_message_ts
        FROM chats c
        LEFT JOIN lid_mappings lm ON lm.lid = c.jid
        WHERE LOWER(c.name) LIKE LOWER(?) OR LOWER(c.jid) LIKE LOWER(?) OR c.jid LIKE ? OR lm.phone LIKE ? OR lm.pn_jid LIKE ?
        ORDER BY c.last_message_ts DESC
        LIMIT ?
      `)
      .all(likeName, likeName, likeDigits, likeDigits, likeDigits, safeLimit) as Array<{
      jid: string;
      name: string;
      is_group: number;
      last_message_ts: number;
    }>;

    const contactRows = this.db
      .prepare(`
        SELECT jid, name, notify, phone
        FROM contacts
        WHERE LOWER(name) LIKE LOWER(?) OR LOWER(notify) LIKE LOWER(?) OR phone LIKE ? OR LOWER(jid) LIKE LOWER(?)
        LIMIT ?
      `)
      .all(likeName, likeName, likeDigits, likeName, safeLimit) as Array<{
      jid: string;
      name: string;
      notify: string;
      phone: string;
    }>;

    const byJid = new Map<string, { jid: string; name: string; isGroup: boolean; lastMessageTs: number }>();
    for (const c of chatRows) {
      byJid.set(c.jid, {
        jid: c.jid,
        name: c.name || this.resolveDisplayName(c.jid),
        isGroup: c.is_group === 1,
        lastMessageTs: c.last_message_ts,
      });
    }
    for (const ct of contactRows) {
      if (!byJid.has(ct.jid)) {
        byJid.set(ct.jid, {
          jid: ct.jid,
          name: ct.name || ct.notify || ct.phone || ct.jid.split("@")[0],
          isGroup: ct.jid.endsWith("@g.us"),
          lastMessageTs: 0,
        });
      }
    }

    const lastMsgStmt = this.db.prepare(`SELECT body FROM messages WHERE chat_jid = ? ORDER BY ts DESC LIMIT 1`);
    return [...byJid.values()]
      .sort((a, b) => b.lastMessageTs - a.lastMessageTs)
      .slice(0, safeLimit)
      .map((item) => {
        const last = lastMsgStmt.get(item.jid) as { body?: string } | undefined;
        const policy = this.isSendAllowed(item.jid, item.isGroup);
      return {
        jid: item.jid,
        name: item.name,
        phone: item.isGroup ? "" : this.resolvePhoneForJid(item.jid) || item.jid.split("@")[0] || "",
        isGroup: item.isGroup,
          lastMessageTs: item.lastMessageTs,
          lastMessagePreview: (last?.body ?? "").slice(0, 120),
          sendAllowed: policy.allowed,
          blockReason: policy.reason,
        };
      });
  }

  getMessageMediaMeta(
    chatJid: string,
    messageId: string,
  ): {
    chatJid: string;
    chatName: string;
    id: string;
    msgType: string;
    mediaJson: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
  } | null {
    const row = this.db
      .prepare(`
        SELECT m.chat_jid, COALESCE(NULLIF(c.name, ''), m.chat_jid) AS chat_name,
               m.id, m.msg_type, m.media_json, m.file_name, m.mime_type, m.file_size
        FROM messages m
        LEFT JOIN chats c ON c.jid = m.chat_jid
        WHERE m.id = ? AND (? = '' OR m.chat_jid = ?)
        LIMIT 1
      `)
      .get(messageId, chatJid, chatJid) as
      | {
          chat_jid: string;
          chat_name: string;
          id: string;
          msg_type: string;
          media_json: string;
          file_name: string;
          mime_type: string;
          file_size: number;
        }
      | undefined;
    if (!row) return null;
    return {
      chatJid: row.chat_jid,
      chatName: row.chat_name,
      id: row.id,
      msgType: row.msg_type,
      mediaJson: row.media_json,
      fileName: row.file_name,
      mimeType: row.mime_type,
      fileSize: row.file_size,
    };
  }

  getDownloadedFileByMessage(chatJid: string, messageId: string): DownloadedFileRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM downloaded_files WHERE chat_jid = ? AND message_id = ? LIMIT 1`)
      .get(chatJid, messageId) as
      | {
          id: number;
          chat_jid: string;
          chat_name: string;
          message_id: string;
          file_name: string;
          saved_path: string;
          mime_type: string;
          size_bytes: number;
          sha256: string;
          warning: string;
          downloaded_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      chatJid: row.chat_jid,
      chatName: row.chat_name,
      messageId: row.message_id,
      fileName: row.file_name,
      savedPath: row.saved_path,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      warning: row.warning,
      downloadedAt: row.downloaded_at,
    };
  }

  recordDownloadedFile(entry: Omit<DownloadedFileRecord, "id" | "downloadedAt">): DownloadedFileRecord {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(`
        INSERT INTO downloaded_files (chat_jid, chat_name, message_id, file_name, saved_path, mime_type, size_bytes, sha256, warning, downloaded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_jid, message_id) DO UPDATE SET
          file_name = excluded.file_name,
          saved_path = excluded.saved_path,
          mime_type = excluded.mime_type,
          size_bytes = excluded.size_bytes,
          sha256 = excluded.sha256,
          warning = excluded.warning,
          downloaded_at = excluded.downloaded_at
      `)
      .run(
        entry.chatJid,
        entry.chatName,
        entry.messageId,
        entry.fileName,
        entry.savedPath,
        entry.mimeType,
        entry.sizeBytes,
        entry.sha256,
        entry.warning,
        now,
      );
    return this.getDownloadedFileByMessage(entry.chatJid, entry.messageId)!;
  }

  listDownloadedFiles(opts: { query?: string; chat?: string; limit?: number } = {}): DownloadedFileRecord[] {
    const safeLimit = Math.max(1, Math.min(opts.limit ?? 30, 100));
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (opts.query?.trim()) {
      const q = `%${opts.query.trim()}%`;
      where.push(`(LOWER(file_name) LIKE LOWER(?) OR LOWER(chat_name) LIKE LOWER(?) OR LOWER(mime_type) LIKE LOWER(?))`);
      params.push(q, q, q);
    }
    if (opts.chat?.trim()) {
      const c = `%${opts.chat.trim()}%`;
      where.push(`(LOWER(chat_name) LIKE LOWER(?) OR LOWER(chat_jid) LIKE LOWER(?))`);
      params.push(c, c);
    }
    const sql = `SELECT * FROM downloaded_files ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY downloaded_at DESC LIMIT ?`;
    params.push(safeLimit);
    const rows = this.db.prepare(sql).all(...params) as Array<{
      id: number;
      chat_jid: string;
      chat_name: string;
      message_id: string;
      file_name: string;
      saved_path: string;
      mime_type: string;
      size_bytes: number;
      sha256: string;
      warning: string;
      downloaded_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      chatJid: r.chat_jid,
      chatName: r.chat_name,
      messageId: r.message_id,
      fileName: r.file_name,
      savedPath: r.saved_path,
      mimeType: r.mime_type,
      sizeBytes: r.size_bytes,
      sha256: r.sha256,
      warning: r.warning,
      downloadedAt: r.downloaded_at,
    }));
  }

  recordSendAudit(entry: Omit<SendAuditRecord, "id" | "createdAt">): void {
    this.db
      .prepare(`
        INSERT INTO send_audit_log (draft_id, recipient_jid, recipient_name, is_group, body, quoted_message_id, status, error, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        entry.draftId,
        entry.recipientJid,
        entry.recipientName,
        entry.isGroup ? 1 : 0,
        entry.body,
        entry.quotedMessageId,
        entry.status,
        entry.error,
        Math.floor(Date.now() / 1000),
      );
  }

  listSendAudit(limit = 30): SendAuditRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .prepare(`SELECT * FROM send_audit_log ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(safeLimit) as Array<{
      id: number;
      draft_id: string;
      recipient_jid: string;
      recipient_name: string;
      is_group: number;
      body: string;
      quoted_message_id: string;
      status: string;
      error: string;
      created_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      draftId: r.draft_id,
      recipientJid: r.recipient_jid,
      recipientName: r.recipient_name,
      isGroup: r.is_group === 1,
      body: r.body,
      quotedMessageId: r.quoted_message_id,
      status: r.status,
      error: r.error,
      createdAt: r.created_at,
    }));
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
      DELETE FROM lid_mappings;
      DELETE FROM sync_meta;
    `);
  }

  close(): void {
    this.db.close();
  }
}
