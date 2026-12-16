import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BriefStore } from "../src/store.js";
import {
  classifyDisconnect,
  isIgnorableJid,
  normalizeWhatsAppMessage,
  reconcileUnreadUpdate,
  sanitizePhoneForPairing,
  shouldIgnoreQrWhilePairing,
} from "../src/whatsapp.js";

describe("WhatsApp message normalization & helpers", () => {
  it("extracts text and concise media placeholders from Baileys message payloads", () => {
    expect(normalizeWhatsAppMessage({ conversation: "Hey, are we still on at 4?" })).toEqual({
      body: "Hey, are we still on at 4?",
      msgType: "text",
    });

    expect(
      normalizeWhatsAppMessage({ extendedTextMessage: { text: "Replying to your doc link" } }),
    ).toEqual({
      body: "Replying to your doc link",
      msgType: "text",
    });

    expect(
      normalizeWhatsAppMessage({ imageMessage: { caption: "Whiteboard photo" } }),
    ).toEqual({
      body: "[Image] Whiteboard photo",
      msgType: "image",
    });

    expect(normalizeWhatsAppMessage({ imageMessage: {} })).toEqual({
      body: "[Image]",
      msgType: "image",
    });

    expect(normalizeWhatsAppMessage({ audioMessage: { seconds: 18, ptt: true } })).toEqual({
      body: "[Voice note 0:18]",
      msgType: "audio",
    });

    expect(
      normalizeWhatsAppMessage({ documentMessage: { fileName: "Q4-budget.pdf" } }),
    ).toEqual({
      body: "[Document: Q4-budget.pdf]",
      msgType: "document",
    });

    expect(normalizeWhatsAppMessage({ protocolMessage: { type: 0 } })).toBeNull();
    expect(normalizeWhatsAppMessage(undefined)).toBeNull();
  });

  it("ignores status broadcasts and newsletters while keeping DMs and groups", () => {
    expect(isIgnorableJid("status@broadcast")).toBe(true);
    expect(isIgnorableJid("120363000@newsletter")).toBe(true);
    expect(isIgnorableJid("")).toBe(true);
    expect(isIgnorableJid("919876543210@s.whatsapp.net")).toBe(false);
    expect(isIgnorableJid("1234567890@lid")).toBe(false);
    expect(isIgnorableJid("120363111222@g.us")).toBe(false);
  });

  it("sanitizes phone numbers for 8-digit pairing code and rejects invalid inputs", () => {
    expect(sanitizePhoneForPairing("+91 98765-43210")).toBe("919876543210");
    expect(sanitizePhoneForPairing("(415) 555-0199")).toBe("4155550199");
    expect(() => sanitizePhoneForPairing("12345")).toThrow(/phone number/i);
    expect(() => sanitizePhoneForPairing("")).toThrow(/phone number/i);
  });

  it("reconciles Baileys chats.update unreadCount without shrinking, double-counting, or zeroing manual mark-unread (-1)", () => {
    // Marked read on phone -> reset to 0
    expect(reconcileUnreadUpdate(5, 0)).toBe(0);
    // Marked unread manually on phone (Baileys emits -1) -> ensure at least 1
    expect(reconcileUnreadUpdate(0, -1)).toBe(1);
    expect(reconcileUnreadUpdate(4, -1)).toBe(4);
    // Per-batch notify delta (+1) must NOT overwrite existing 5 down to 1 or double-count with messages.upsert
    expect(reconcileUnreadUpdate(5, 1)).toBeUndefined();
    expect(reconcileUnreadUpdate(0, 1)).toBeUndefined();
  });

  it("returns inserted=false on duplicate upsertMessage so replayed notify events never double-increment unread", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "briefdesk-wa-dup-"));
    const store = new BriefStore(path.join(tmp, "store.sqlite"));
    try {
      const msg = {
        id: "dup-1",
        chatJid: "alice@s.whatsapp.net",
        senderJid: "alice@s.whatsapp.net",
        senderName: "Alice",
        body: "Ping",
        msgType: "text",
        fromMe: false,
        ts: 1700000000,
        isUnread: true,
      };
      expect(store.upsertMessage(msg)).toBe(true);
      expect(store.upsertMessage(msg)).toBe(false);
    } finally {
      store.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preserves active 8-digit pairing code state when background Baileys QR ticks fire", () => {
    expect(shouldIgnoreQrWhilePairing("pairing_code", "1234-5678")).toBe(true);
    expect(shouldIgnoreQrWhilePairing("qr_ready", undefined)).toBe(false);
    expect(shouldIgnoreQrWhilePairing("connecting", undefined)).toBe(false);
  });

  it("handles Baileys 515 (restartRequired after QR scan) and 408 (QR expired) cleanly without scary error or long backoff", () => {
    const postScan = classifyDisconnect(515);
    expect(postScan.action).toBe("immediate_restart");
    expect(postScan.state).toBe("connecting");
    expect(postScan.showError).toBe(false);
    expect(postScan.delayMs).toBeLessThanOrEqual(500);

    const qrExpired = classifyDisconnect(408);
    expect(qrExpired.action).toBe("qr_refresh");
    expect(qrExpired.state).toBe("connecting");
    expect(qrExpired.showError).toBe(false);
    expect(qrExpired.delayMs).toBeLessThanOrEqual(2000);

    const loggedOut = classifyDisconnect(401);
    expect(loggedOut.action).toBe("logged_out");
    expect(loggedOut.state).toBe("logged_out");

    const netDrop = classifyDisconnect(503);
    expect(netDrop.action).toBe("backoff");
    expect(netDrop.showError).toBe(true);
  });
});
