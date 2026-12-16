import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BriefStore, sanitizeFtsQuery } from "../src/store.js";

const tmpDirs: string[] = [];

function makeStore(): BriefStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "briefdesk-store-"));
  tmpDirs.push(dir);
  return new BriefStore(path.join(dir, "store.sqlite"));
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("BriefStore (node:sqlite)", () => {
  it("separates DMs vs groups and orders unread chats by recency", () => {
    const store = makeStore();
    try {
      store.upsertChat({
        jid: "111@s.whatsapp.net",
        name: "Alice",
        isGroup: false,
        unreadCount: 2,
        lastMessageTs: 1000,
      });
      store.upsertChat({
        jid: "222@g.us",
        name: "Engineering Ops",
        isGroup: true,
        unreadCount: 5,
        lastMessageTs: 2000,
      });
      store.upsertMessage({
        id: "m1",
        chatJid: "111@s.whatsapp.net",
        senderJid: "111@s.whatsapp.net",
        senderName: "Alice",
        body: "Can you review the PR before noon?",
        msgType: "text",
        fromMe: false,
        ts: 1000,
        isUnread: true,
      });
      store.upsertMessage({
        id: "m2",
        chatJid: "222@g.us",
        senderJid: "333@s.whatsapp.net",
        senderName: "Bob",
        body: "Staging deploy finished",
        msgType: "text",
        fromMe: false,
        ts: 2000,
        isUnread: true,
      });

      const unread = store.getUnreadChats({ includeMuted: false, messagesPerChat: 3 });
      expect(unread).toHaveLength(2);
      expect(unread[0].chat.jid).toBe("222@g.us");
      expect(unread[0].chat.isGroup).toBe(true);
      expect(unread[1].chat.jid).toBe("111@s.whatsapp.net");
      expect(unread[1].chat.isGroup).toBe(false);
      expect(unread[1].recentMessages[0].body).toContain("review the PR");
    } finally {
      store.close();
    }
  });

  it("filters muted groups from unread briefs unless includeMuted is true", () => {
    const store = makeStore();
    try {
      store.upsertChat({
        jid: "noisy@g.us",
        name: "Random Memes",
        isGroup: true,
        unreadCount: 42,
        lastMessageTs: 5000,
      });
      store.upsertChat({
        jid: "dm@s.whatsapp.net",
        name: "Priya",
        isGroup: false,
        unreadCount: 1,
        lastMessageTs: 4000,
      });

      expect(store.setChatMuted("noisy@g.us", true)).toBe(true);
      const filtered = store.getUnreadChats({ includeMuted: false });
      expect(filtered.map((x) => x.chat.jid)).toEqual(["dm@s.whatsapp.net"]);

      const all = store.getUnreadChats({ includeMuted: true });
      expect(all.map((x) => x.chat.jid)).toEqual(["noisy@g.us", "dm@s.whatsapp.net"]);
    } finally {
      store.close();
    }
  });

  it("resolves readChatMessages by partial case-insensitive name or exact JID", () => {
    const store = makeStore();
    try {
      store.upsertContact("919900@s.whatsapp.net", "Rohan Sharma", "Rohan", "919900");
      store.upsertChat({
        jid: "919900@s.whatsapp.net",
        name: "Rohan Sharma",
        isGroup: false,
        unreadCount: 1,
        lastMessageTs: 3000,
      });
      store.upsertMessage({
        id: "m10",
        chatJid: "919900@s.whatsapp.net",
        senderJid: "919900@s.whatsapp.net",
        senderName: "Rohan Sharma",
        body: "See you at 3pm",
        msgType: "text",
        fromMe: false,
        ts: 3000,
        isUnread: true,
      });

      const byName = store.readChatMessages("rohan", 10);
      expect(byName.chat?.jid).toBe("919900@s.whatsapp.net");
      expect(byName.messages).toHaveLength(1);
      expect(byName.messages[0].body).toBe("See you at 3pm");

      const byJid = store.readChatMessages("919900@s.whatsapp.net", 10);
      expect(byJid.messages).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("handles FTS5 queries with punctuation, colons, hyphens, and boolean keywords without throwing", () => {
    const store = makeStore();
    try {
      store.upsertChat({
        jid: "ops@g.us",
        name: "Ops",
        isGroup: true,
        unreadCount: 1,
        lastMessageTs: 6000,
      });
      store.upsertMessage({
        id: "m20",
        chatJid: "ops@g.us",
        senderJid: "bob@s.whatsapp.net",
        senderName: "Bob",
        body: "foo-bar deploy urgent @bob check",
        msgType: "text",
        fromMe: false,
        ts: 6000,
        isUnread: true,
      });

      expect(sanitizeFtsQuery('foo-bar: "deploy" OR (urgent) @bob*')).toBeTruthy();
      const hits = store.searchMessages('foo-bar: "deploy" OR (urgent) @bob*', 10);
      expect(hits.length).toBeGreaterThanOrEqual(1);
      expect(hits[0].id).toBe("m20");

      const punctuationOnly = store.searchMessages("::: --- () ***", 10);
      expect(punctuationOnly).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("wipes all cached chats, messages, and contacts cleanly", () => {
    const store = makeStore();
    try {
      store.upsertChat({ jid: "1@s.whatsapp.net", name: "Test", isGroup: false, unreadCount: 1, lastMessageTs: 100 });
      store.upsertMessage({
        id: "m1",
        chatJid: "1@s.whatsapp.net",
        senderJid: "1@s.whatsapp.net",
        senderName: "Test",
        body: "hello",
        msgType: "text",
        fromMe: false,
        ts: 100,
        isUnread: true,
      });
      expect(store.getStats().messageCount).toBe(1);

      store.wipe();
      expect(store.getStats()).toEqual({
        chatCount: 0,
        messageCount: 0,
        unreadChatCount: 0,
        unreadMessageTotal: 0,
      });
    } finally {
      store.close();
    }
  });

  it("resolves @lid chat names via lid_mappings -> contacts, same-JID contact updates, message pushName, and phone fallback", () => {
    const store = makeStore();
    try {
      // 1. @lid chat arrives before contact & lid mapping (gets numeric placeholder initially)
      store.upsertChat({ jid: "280367042957481@lid", isGroup: false, unreadCount: 3, lastMessageTs: 3000 });
      expect(store.listChats()[0].name).toBe("280367042957481");

      // Contact exists under @s.whatsapp.net; lid mapping links @lid -> @s.whatsapp.net
      store.upsertContact("919876543210@s.whatsapp.net", "Rohan Sharma", "Rohan", "919876543210");
      store.upsertLidMapping("280367042957481@lid", "919876543210@s.whatsapp.net");

      // 2. Same-JID numeric placeholder upgraded when contact arrives later (fixes Bug #1)
      store.upsertChat({ jid: "911111111111@s.whatsapp.net", isGroup: false, lastMessageTs: 2000 });
      store.upsertContact("911111111111@s.whatsapp.net", "Priya Nair");

      // 3. @lid chat with no saved contact but incoming pushName in messages
      store.upsertChat({ jid: "64133055647786@lid", isGroup: false, lastMessageTs: 1500 });
      store.upsertMessage({
        id: "m-push",
        chatJid: "64133055647786@lid",
        senderJid: "64133055647786@lid",
        senderName: "Ananya Kapoor",
        body: "Hello!",
        msgType: "text",
        fromMe: false,
        ts: 1500,
        isUnread: true,
      });

      // 4. @lid chat mapped to phone number only (no name anywhere -> shows +phone instead of raw LID)
      store.upsertChat({ jid: "999888777666555@lid", isGroup: false, lastMessageTs: 1000 });
      store.upsertLidMapping("999888777666555@lid", "919900112233@s.whatsapp.net");

      store.backfillChatNames();

      const chats = new Map(store.listChats().map((c) => [c.jid, c]));
      expect(chats.get("280367042957481@lid")?.name).toBe("Rohan Sharma");
      expect(chats.get("280367042957481@lid")?.phone).toBe("+919876543210");
      expect(chats.get("911111111111@s.whatsapp.net")?.name).toBe("Priya Nair");
      expect(chats.get("64133055647786@lid")?.name).toBe("Ananya Kapoor");
      expect(chats.get("999888777666555@lid")?.name).toBe("+919900112233");
    } finally {
      store.close();
    }
  });
});
