import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Boom } from "@hapi/boom";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import pino from "pino";
import { MAX_DOWNLOAD_BYTES, resolveSafeDownloadPath } from "./safe-actions.js";
import { BriefStore, isPlaceholderName, type DownloadedFileRecord, type StoreStats } from "./store.js";

export type WaConnectionState =
  | "disconnected"
  | "connecting"
  | "qr_ready"
  | "pairing_code"
  | "connected"
  | "logged_out"
  | "error";

export interface WaStatusSnapshot {
  state: WaConnectionState;
  qr?: string;
  qrGeneratedAt?: number;
  pairingCode?: string;
  phoneNumber?: string;
  selfName?: string;
  selfJid?: string;
  connectedSince?: number;
  lastError?: string;
  stats: StoreStats;
}

export function isIgnorableJid(jid: string | null | undefined): boolean {
  if (!jid || typeof jid !== "string") return true;
  const trimmed = jid.trim();
  if (!trimmed) return true;
  if (trimmed === "status@broadcast") return true;
  if (trimmed.endsWith("@broadcast") || trimmed.endsWith("@newsletter")) return true;
  return false;
}

export function sanitizePhoneForPairing(input: string): string {
  const digits = input.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) {
    throw new Error(
      "Enter a valid phone number including country code (e.g. +91 98765 43210, 8-15 digits).",
    );
  }
  return digits;
}

/**
 * Reconciles Baileys `chats.update` unreadCount semantics:
 * - `0`: user read the chat on phone -> reset unread count to 0.
 * - `< 0` (typically `-1`): user manually marked chat unread on phone -> ensure at least 1.
 * - `> 0`: per-batch notify delta emitted alongside `messages.upsert` -> return `undefined`
 *   so we never shrink existing counts or double-count with `messages.upsert`.
 */
export function reconcileUnreadUpdate(existing: number, incoming: number): number | undefined {
  if (incoming === 0) return 0;
  if (incoming < 0) return Math.max(existing, 1);
  return undefined;
}

export function shouldIgnoreQrWhilePairing(
  state: WaConnectionState,
  pairingCode: string | undefined,
): boolean {
  return state === "pairing_code" && Boolean(pairingCode);
}

export interface DisconnectDecision {
  action: "logged_out" | "immediate_restart" | "qr_refresh" | "backoff";
  delayMs: number;
  state: WaConnectionState;
  showError: boolean;
}

/**
 * Classifies Baileys connection close status codes:
 * - 401 (loggedOut): phone unlinked this device; stop and ask user to re-scan.
 * - 515 (restartRequired): normal post-QR handshake step; reconnect immediately without showing an error.
 * - 408 (timedOut): QR window expired before scan; smoothly generate a fresh QR without backoff penalty.
 */
export function classifyDisconnect(statusCode: number | undefined): DisconnectDecision {
  if (statusCode === DisconnectReason.loggedOut) {
    return { action: "logged_out", delayMs: 0, state: "logged_out", showError: true };
  }
  if (statusCode === DisconnectReason.restartRequired) {
    return { action: "immediate_restart", delayMs: 300, state: "connecting", showError: false };
  }
  if (statusCode === DisconnectReason.timedOut) {
    return { action: "qr_refresh", delayMs: 1200, state: "connecting", showError: false };
  }
  return { action: "backoff", delayMs: 1500, state: "disconnected", showError: true };
}

function formatDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return "";
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return ` ${mins}:${String(rem).padStart(2, "0")}`;
}

function unwrapMessagePayload(raw: Record<string, unknown>): Record<string, unknown> {
  let current = raw;
  for (let depth = 0; depth < 4; depth++) {
    const nested =
      (current.ephemeralMessage as { message?: Record<string, unknown> } | undefined)?.message ??
      (current.viewOnceMessage as { message?: Record<string, unknown> } | undefined)?.message ??
      (current.viewOnceMessageV2 as { message?: Record<string, unknown> } | undefined)?.message ??
      (current.documentWithCaptionMessage as { message?: Record<string, unknown> } | undefined)?.message ??
      (current.editedMessage as { message?: Record<string, unknown> } | undefined)?.message;
    if (nested && typeof nested === "object") {
      current = nested;
    } else {
      break;
    }
  }
  return current;
}

export function extractMediaMeta(rawMsg: unknown): {
  hasMedia: boolean;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
} {
  if (!rawMsg || typeof rawMsg !== "object") return { hasMedia: false };
  const msg = unwrapMessagePayload(rawMsg as Record<string, unknown>);
  const mediaObj =
    (msg.documentMessage as Record<string, unknown> | undefined) ??
    (msg.imageMessage as Record<string, unknown> | undefined) ??
    (msg.videoMessage as Record<string, unknown> | undefined) ??
    (msg.audioMessage as Record<string, unknown> | undefined) ??
    (msg.stickerMessage as Record<string, unknown> | undefined);
  if (!mediaObj) return { hasMedia: false };
  const fileName =
    typeof mediaObj.fileName === "string"
      ? mediaObj.fileName
      : typeof mediaObj.title === "string"
        ? mediaObj.title
        : undefined;
  const mimeType = typeof mediaObj.mimetype === "string" ? mediaObj.mimetype : undefined;
  const rawLen = mediaObj.fileLength;
  const fileSize =
    typeof rawLen === "number"
      ? rawLen
      : typeof rawLen === "bigint"
        ? Number(rawLen)
        : rawLen && typeof rawLen === "object" && "low" in rawLen
          ? Number((rawLen as { low: number }).low)
          : undefined;
  return { hasMedia: true, fileName, mimeType, fileSize };
}

export function normalizeWhatsAppMessage(
  rawMsg: unknown,
): { body: string; msgType: string } | null {
  if (!rawMsg || typeof rawMsg !== "object") return null;
  const msg = unwrapMessagePayload(rawMsg as Record<string, unknown>);

  if (typeof msg.conversation === "string" && msg.conversation.trim()) {
    return { body: msg.conversation.trim(), msgType: "text" };
  }

  const ext = msg.extendedTextMessage as { text?: string } | undefined;
  if (ext && typeof ext.text === "string" && ext.text.trim()) {
    return { body: ext.text.trim(), msgType: "text" };
  }

  const img = msg.imageMessage as { caption?: string } | undefined;
  if (img) {
    const caption = img.caption?.trim();
    return { body: caption ? `[Image] ${caption}` : "[Image]", msgType: "image" };
  }

  const vid = msg.videoMessage as { caption?: string; seconds?: number } | undefined;
  if (vid) {
    const caption = vid.caption?.trim();
    const dur = formatDuration(vid.seconds);
    return { body: caption ? `[Video${dur}] ${caption}` : `[Video${dur}]`, msgType: "video" };
  }

  const aud = msg.audioMessage as { seconds?: number; ptt?: boolean } | undefined;
  if (aud) {
    const label = aud.ptt ? "Voice note" : "Audio";
    return { body: `[${label}${formatDuration(aud.seconds)}]`, msgType: "audio" };
  }

  const doc = msg.documentMessage as { fileName?: string; title?: string; caption?: string } | undefined;
  if (doc) {
    const name = doc.fileName || doc.title || "file";
    const caption = doc.caption?.trim();
    return {
      body: caption ? `[Document: ${name}] ${caption}` : `[Document: ${name}]`,
      msgType: "document",
    };
  }

  if (msg.stickerMessage) {
    return { body: "[Sticker]", msgType: "sticker" };
  }

  const loc = msg.locationMessage as { name?: string; address?: string } | undefined;
  if (loc) {
    const detail = loc.name || loc.address;
    return { body: detail ? `[Location: ${detail}]` : "[Location]", msgType: "location" };
  }

  const contact = msg.contactMessage as { displayName?: string } | undefined;
  if (contact) {
    return { body: `[Contact: ${contact.displayName || "Shared contact"}]`, msgType: "contact" };
  }

  const poll = msg.pollCreationMessage as { name?: string } | undefined;
  if (poll) {
    return { body: `[Poll: ${poll.name || "Untitled"}]`, msgType: "poll" };
  }

  return null;
}

function toUnixSeconds(ts: unknown): number {
  if (typeof ts === "number") {
    return ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts);
  }
  if (typeof ts === "bigint") {
    const n = Number(ts);
    return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  }
  if (ts && typeof ts === "object" && "low" in ts) {
    const low = Number((ts as { low: number }).low);
    return low > 0 ? low : Math.floor(Date.now() / 1000);
  }
  return Math.floor(Date.now() / 1000);
}

export class WhatsAppHolder extends EventEmitter {
  private readonly authDir: string;
  private readonly store: BriefStore;
  private readonly log: (msg: string) => void;
  private sock: WASocket | null = null;
  private state: WaConnectionState = "disconnected";
  private qr?: string;
  private qrGeneratedAt?: number;
  private pairingCode?: string;
  private phoneNumber?: string;
  private selfName?: string;
  private selfJid?: string;
  private connectedSince?: number;
  private lastError?: string;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopped = false;

  constructor(opts: { authDir: string; store: BriefStore; onLog?: (msg: string) => void }) {
    super();
    this.authDir = opts.authDir;
    this.store = opts.store;
    this.log = opts.onLog ?? (() => {});
  }

  getStatus(): WaStatusSnapshot {
    return {
      state: this.state,
      qr: this.qr,
      qrGeneratedAt: this.qrGeneratedAt,
      pairingCode: this.pairingCode,
      phoneNumber: this.phoneNumber,
      selfName: this.selfName,
      selfJid: this.selfJid,
      connectedSince: this.connectedSince,
      lastError: this.lastError,
      stats: this.store.getStats(),
    };
  }

  private emitUpdate(): void {
    this.emit("update", this.getStatus());
  }

  private setState(next: WaConnectionState, patch?: Partial<WaStatusSnapshot>): void {
    this.state = next;
    if (patch) {
      if ("qr" in patch) this.qr = patch.qr;
      if ("qrGeneratedAt" in patch) this.qrGeneratedAt = patch.qrGeneratedAt;
      if ("pairingCode" in patch) this.pairingCode = patch.pairingCode;
      if ("phoneNumber" in patch) this.phoneNumber = patch.phoneNumber;
      if ("selfName" in patch) this.selfName = patch.selfName;
      if ("selfJid" in patch) this.selfJid = patch.selfJid;
      if ("connectedSince" in patch) this.connectedSince = patch.connectedSince;
      if ("lastError" in patch) this.lastError = patch.lastError;
    }
    this.emitUpdate();
  }

  private ingestContact(c: {
    id?: string | null;
    lid?: string | null;
    phoneNumber?: string | null;
    name?: string | null;
    verifiedName?: string | null;
    notify?: string | null;
  }): void {
    const bestName = (c.name || c.verifiedName || "").trim() || undefined;
    const notify = c.notify?.trim() || undefined;
    const phone = c.phoneNumber?.trim() || undefined;
    if (c.id && !isIgnorableJid(c.id)) {
      this.store.upsertContact(c.id, bestName, notify, phone);
    }
    if (c.lid && !isIgnorableJid(c.lid)) {
      this.store.upsertContact(c.lid, bestName, notify, phone);
      if (phone) {
        this.store.upsertLidMapping(c.lid, phone);
      } else if (c.id && c.id.endsWith("@s.whatsapp.net")) {
        this.store.upsertLidMapping(c.lid, c.id);
      }
    }
    if (c.id && c.id.endsWith("@lid") && phone) {
      this.store.upsertLidMapping(c.id, phone);
    }
  }

  /**
   * Imports persisted Baileys v7 LID <-> Phone Number mappings from wa-auth/lid-mapping-*_reverse.json
   * and immediately upgrades @lid chats from raw numeric IDs to saved contact names / phone numbers.
   */
  importLidMappingsFromAuthDir(): { mapped: number; updatedChats: number } {
    if (!fs.existsSync(this.authDir)) return { mapped: 0, updatedChats: 0 };
    let mapped = 0;
    try {
      const files = fs.readdirSync(this.authDir);
      for (const file of files) {
        const m = /^lid-mapping-(\d+)_reverse\.json$/.exec(file);
        if (!m) continue;
        try {
          const raw = fs.readFileSync(path.join(this.authDir, file), "utf8");
          const pn = JSON.parse(raw);
          if (typeof pn === "string" && pn.trim()) {
            this.store.upsertLidMapping(`${m[1]}@lid`, pn);
            mapped++;
          }
        } catch {
          // skip malformed mapping file
        }
      }
    } catch {
      // ignore read errors
    }
    const updatedChats = this.store.backfillChatNames();
    if (mapped > 0 || updatedChats > 0) {
      this.log(`Resolved WhatsApp contact names (${mapped} LID mappings, upgraded ${updatedChats} chats).`);
    }
    return { mapped, updatedChats };
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      this.teardownSocket();
    }

    fs.mkdirSync(this.authDir, { recursive: true });
    this.importLidMappingsFromAuthDir();
    this.setState("connecting", { lastError: undefined, pairingCode: undefined });
    this.log("Starting WhatsApp Linked Device socket...");

    try {
      const { state: authState, saveCreds } = await useMultiFileAuthState(this.authDir);
      let version: [number, number, number] | undefined;
      try {
        const fetched = await fetchLatestBaileysVersion();
        version = fetched.version;
      } catch {
        this.log("Could not fetch latest WA Web version; falling back to bundled Baileys version.");
      }

      const logger = pino({ level: "silent" });
      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: authState,
        logger,
        browser: Browsers.windows("BriefDesk"),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        shouldIgnoreJid: (jid) => isIgnorableJid(jid),
      });

      this.sock = sock;
      sock.ev.on("creds.update", () => {
        saveCreds().catch((err) => {
          this.log(`Failed saving WhatsApp creds: ${String(err)}`);
        });
      });

      sock.ev.on("connection.update", (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          if (shouldIgnoreQrWhilePairing(this.state, this.pairingCode)) {
            this.qr = qr;
            this.qrGeneratedAt = Date.now();
          } else {
            this.log("WhatsApp QR code ready for scan.");
            this.setState("qr_ready", {
              qr,
              qrGeneratedAt: Date.now(),
              pairingCode: undefined,
              lastError: undefined,
            });
          }
        }

        if (connection === "open") {
          this.reconnectAttempts = 0;
          const user = sock.user;
          this.log(`WhatsApp Linked Device connected as ${user?.name || user?.id || "linked user"}.`);
          this.setState("connected", {
            qr: undefined,
            qrGeneratedAt: undefined,
            pairingCode: undefined,
            selfName: user?.name || undefined,
            selfJid: user?.id || undefined,
            connectedSince: Date.now(),
            lastError: undefined,
          });
        } else if (connection === "close") {
          const err = lastDisconnect?.error as Boom | Error | undefined;
          const statusCode =
            err && "output" in err && err.output ? err.output.statusCode : undefined;
          const message = err?.message || "Connection closed";
          const decision = classifyDisconnect(statusCode);

          if (decision.action === "logged_out") {
            this.log(`WhatsApp connection closed (code=${statusCode}): ${message}`);
            this.setState("logged_out", {
              qr: undefined,
              connectedSince: undefined,
              lastError: "Device was unlinked from WhatsApp on your phone. Click Reconnect to scan a fresh QR.",
            });
            return;
          }

          if (decision.action === "immediate_restart") {
            this.reconnectAttempts = 0;
            this.log("WhatsApp pairing accepted — completing encrypted handshake...");
            this.setState("connecting", {
              qr: undefined,
              connectedSince: undefined,
              lastError: undefined,
            });
            if (!this.stopped) {
              this.scheduleReconnect(decision.delayMs);
            }
            return;
          }

          if (decision.action === "qr_refresh") {
            this.reconnectAttempts = 0;
            this.log("WhatsApp QR expired — generating a fresh QR code...");
            this.setState("connecting", {
              qr: undefined,
              connectedSince: undefined,
              lastError: undefined,
            });
            if (!this.stopped) {
              this.scheduleReconnect(decision.delayMs);
            }
            return;
          }

          this.log(`WhatsApp connection closed (code=${statusCode ?? "unknown"}): ${message}`);
          this.setState("disconnected", {
            qr: undefined,
            connectedSince: undefined,
            lastError: message,
          });

          if (!this.stopped) {
            this.scheduleReconnect();
          }
        }
      });

      sock.ev.on("lid-mapping.update", (mapping) => {
        if (mapping?.lid && mapping?.pn) {
          this.store.upsertLidMapping(mapping.lid, mapping.pn);
          this.emitUpdate();
        }
      });

      sock.ev.on("messaging-history.set", ({ chats, contacts, messages, lidPnMappings }) => {
        let addedChats = 0;
        let addedMsgs = 0;
        for (const lm of lidPnMappings ?? []) {
          if (lm?.lid && lm?.pn) {
            this.store.upsertLidMapping(lm.lid, lm.pn);
          }
        }
        for (const c of contacts ?? []) {
          this.ingestContact(c);
        }
        for (const ch of chats ?? []) {
          if (!ch.id || isIgnorableJid(ch.id)) continue;
          this.store.upsertChat({
            jid: ch.id,
            name: ch.name ?? undefined,
            isGroup: ch.id.endsWith("@g.us"),
            unreadCount: typeof ch.unreadCount === "number" ? Math.max(0, ch.unreadCount) : undefined,
            lastMessageTs: toUnixSeconds(ch.conversationTimestamp),
          });
          addedChats++;
        }
        for (const m of messages ?? []) {
          if (this.ingestMessage(m, false)) addedMsgs++;
        }
        this.importLidMappingsFromAuthDir();
        if (addedChats > 0 || addedMsgs > 0) {
          this.log(`WhatsApp history sync: ${addedChats} chats, ${addedMsgs} messages cached.`);
          this.emitUpdate();
        }
      });

      sock.ev.on("contacts.upsert", (contacts) => {
        for (const c of contacts) {
          this.ingestContact(c);
        }
        this.store.backfillChatNames();
      });

      sock.ev.on("contacts.update", (contacts) => {
        for (const c of contacts) {
          this.ingestContact(c);
        }
        this.store.backfillChatNames();
      });

      sock.ev.on("groups.upsert", (groups) => {
        for (const g of groups) {
          if (g.id && !isIgnorableJid(g.id)) {
            this.store.upsertChat({ jid: g.id, name: g.subject, isGroup: true });
          }
        }
      });

      sock.ev.on("groups.update", (groups) => {
        for (const g of groups) {
          if (g.id && g.subject && !isIgnorableJid(g.id)) {
            this.store.upsertChat({ jid: g.id, name: g.subject, isGroup: true });
          }
        }
      });

      sock.ev.on("chats.upsert", (chats) => {
        for (const ch of chats) {
          if (!ch.id || isIgnorableJid(ch.id)) continue;
          this.store.upsertChat({
            jid: ch.id,
            name: ch.name ?? undefined,
            isGroup: ch.id.endsWith("@g.us"),
            unreadCount: typeof ch.unreadCount === "number" ? Math.max(0, ch.unreadCount) : undefined,
            lastMessageTs: toUnixSeconds(ch.conversationTimestamp),
          });
        }
        this.emitUpdate();
      });

      sock.ev.on("chats.update", (updates) => {
        let changed = false;
        for (const u of updates) {
          if (!u.id || isIgnorableJid(u.id)) continue;
          const patch: {
            jid: string;
            name?: string;
            unreadCount?: number;
            lastMessageTs?: number;
          } = { jid: u.id };
          if (typeof u.name === "string" && u.name.trim()) patch.name = u.name;
          if (typeof u.unreadCount === "number") {
            const existing = this.store.getChatUnreadCount(u.id);
            const reconciled = reconcileUnreadUpdate(existing, u.unreadCount);
            if (reconciled !== undefined) {
              patch.unreadCount = reconciled;
              changed = true;
            }
          }
          if (u.conversationTimestamp) {
            patch.lastMessageTs = toUnixSeconds(u.conversationTimestamp);
          }
          this.store.upsertChat(patch);
        }
        if (changed) this.emitUpdate();
      });

      sock.ev.on("messages.upsert", ({ messages, type }) => {
        let ingested = 0;
        const isLiveNotify = type === "notify";
        for (const m of messages) {
          if (this.ingestMessage(m, isLiveNotify)) {
            ingested++;
          }
        }
        if (ingested > 0) {
          this.emitUpdate();
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`WhatsApp startup failed: ${msg}`);
      this.setState("error", { lastError: msg });
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    }
  }

  private ingestMessage(
    m: {
      key?: { remoteJid?: string | null; id?: string | null; fromMe?: boolean | null; participant?: string | null };
      message?: unknown;
      pushName?: string | null;
      messageTimestamp?: unknown;
    },
    isLiveNotify: boolean,
  ): boolean {
    const chatJid = m.key?.remoteJid;
    const msgId = m.key?.id;
    if (!chatJid || !msgId || isIgnorableJid(chatJid)) return false;

    const normalized = normalizeWhatsAppMessage(m.message);
    if (!normalized) return false;

    const fromMe = Boolean(m.key?.fromMe);
    const senderJid = fromMe
      ? this.selfJid || "me"
      : (m.key?.participant || chatJid);
    const pushName = m.pushName?.trim();
    if (!fromMe && pushName && !isIgnorableJid(senderJid)) {
      this.store.upsertContact(senderJid, undefined, pushName);
      if (!chatJid.endsWith("@g.us") && !isPlaceholderName(pushName, chatJid)) {
        this.store.upsertContact(chatJid, undefined, pushName);
      }
    }
    const senderName = fromMe
      ? "Me"
      : pushName || this.store.resolveDisplayName(senderJid);
    const ts = toUnixSeconds(m.messageTimestamp);

    const mediaMeta = extractMediaMeta(m.message);
    let mediaJson = "";
    if (mediaMeta.hasMedia) {
      try {
        mediaJson = JSON.stringify({ key: m.key, message: m.message });
      } catch {
        mediaJson = "";
      }
    }

    const inserted = this.store.upsertMessage({
      id: msgId,
      chatJid,
      senderJid,
      senderName,
      body: normalized.body,
      msgType: normalized.msgType,
      fromMe,
      ts,
      isUnread: isLiveNotify && !fromMe,
      mediaJson,
      fileName: mediaMeta.fileName,
      mimeType: mediaMeta.mimeType,
      fileSize: mediaMeta.fileSize,
    });

    if (inserted && isLiveNotify && !fromMe) {
      this.store.incrementUnread(chatJid, 1, ts);
    }
    return true;
  }

  private scheduleReconnect(explicitDelayMs?: number): void {
    if (this.reconnectTimer || this.stopped) return;
    let delayMs: number;
    if (explicitDelayMs !== undefined) {
      delayMs = explicitDelayMs;
    } else {
      this.reconnectAttempts++;
      delayMs = Math.min(30_000, 1500 * Math.pow(2, Math.min(this.reconnectAttempts - 1, 4)));
      this.log(`Scheduling WhatsApp reconnect in ${Math.round(delayMs / 1000)}s...`);
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        void this.start();
      }
    }, delayMs);
  }

  async requestPairingCode(phoneInput: string): Promise<string> {
    const digits = sanitizePhoneForPairing(phoneInput);
    if (this.state === "logged_out") {
      fs.rmSync(this.authDir, { recursive: true, force: true });
    }
    if (!this.sock || this.state === "disconnected" || this.state === "logged_out" || this.state === "error") {
      await this.start();
    }
    // Wait up to 8s for Baileys socket handshake / QR phase before requesting pairing code
    const deadline = Date.now() + 8000;
    while (
      this.sock &&
      this.state === "connecting" &&
      !this.qr &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!this.sock) {
      throw new Error("WhatsApp socket is not ready for pairing.");
    }
    if (this.state === "connected") {
      throw new Error("WhatsApp is already connected.");
    }

    const rawCode = await this.sock.requestPairingCode(digits);
    const formatted =
      rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
    this.log(`Generated WhatsApp pairing code for +${digits}.`);
    this.setState("pairing_code", {
      pairingCode: formatted,
      phoneNumber: `+${digits}`,
      lastError: undefined,
    });
    return formatted;
  }

  async reconnect(): Promise<void> {
    if (this.state === "logged_out") {
      fs.rmSync(this.authDir, { recursive: true, force: true });
    }
    await this.start();
  }

  async unlinkAndWipe(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        await this.sock.logout();
      } catch {
        // Socket may already be disconnected; still wipe local auth state cleanly.
      }
      this.teardownSocket();
    }
    fs.rmSync(this.authDir, { recursive: true, force: true });
    this.store.wipe();
    this.log("Unlinked WhatsApp session and wiped local cache.");
    this.setState("disconnected", {
      qr: undefined,
      qrGeneratedAt: undefined,
      pairingCode: undefined,
      phoneNumber: undefined,
      selfName: undefined,
      selfJid: undefined,
      connectedSince: undefined,
      lastError: undefined,
    });
  }

  private teardownSocket(): void {
    if (!this.sock) return;
    try {
      this.sock.ev.removeAllListeners("connection.update");
      this.sock.ev.removeAllListeners("creds.update");
      this.sock.ev.removeAllListeners("messaging-history.set");
      this.sock.ev.removeAllListeners("messages.upsert");
      this.sock.ev.removeAllListeners("chats.upsert");
      this.sock.ev.removeAllListeners("chats.update");
      this.sock.ev.removeAllListeners("lid-mapping.update");
      this.sock.ev.removeAllListeners("contacts.upsert");
      this.sock.ev.removeAllListeners("contacts.update");
      this.sock.ev.removeAllListeners("groups.upsert");
      this.sock.ev.removeAllListeners("groups.update");
      this.sock.end(undefined);
    } catch {
      // Ignore teardown errors
    }
    this.sock = null;
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.teardownSocket();
  }

  /**
   * Defense-in-depth guarded send: re-checks BriefStore send policy/blocklist
   * directly inside WhatsAppHolder before transmitting on Baileys.
   */
  async sendTextMessage(
    jid: string,
    text: string,
    quotedMessageId?: string,
  ): Promise<{ messageId?: string }> {
    const policy = this.store.isSendAllowed(jid);
    if (!policy.allowed) {
      throw new Error(policy.reason ?? "Recipient is blocked from sending in BriefDesk.");
    }
    if (!this.sock || this.state !== "connected") {
      throw new Error("WhatsApp Linked Device is not connected right now.");
    }

    let quoted: WAMessage | undefined;
    if (quotedMessageId) {
      const orig = this.store.getMessageMediaMeta(jid, quotedMessageId);
      if (orig?.mediaJson) {
        try {
          quoted = JSON.parse(orig.mediaJson) as WAMessage;
        } catch {
          // fallback without quoted payload
        }
      }
    }

    const sent = await this.sock.sendMessage(
      jid,
      { text },
      quoted ? { quoted } : undefined,
    );
    const sentId = sent?.key?.id ?? `sent_${Date.now()}`;
    const nowSec = Math.floor(Date.now() / 1000);
    this.store.upsertMessage({
      id: sentId,
      chatJid: jid,
      senderJid: this.selfJid || "me",
      senderName: "Me",
      body: text,
      msgType: "text",
      fromMe: true,
      ts: nowSec,
      isUnread: false,
    });
    this.log(`Sent confirmed WhatsApp message to ${this.store.resolveDisplayName(jid)}.`);
    return { messageId: sentId };
  }

  async downloadMediaToSafeFolder(
    chatQueryOrJid: string,
    messageId: string,
    downloadsRoot: string,
  ): Promise<{ record: DownloadedFileRecord; recalledFromCache: boolean }> {
    let targetChatJid = "";
    if (chatQueryOrJid.trim()) {
      const resolved = this.store.readChatMessages(chatQueryOrJid, 1);
      targetChatJid = resolved.chat?.jid ?? (chatQueryOrJid.includes("@") ? chatQueryOrJid.trim() : "");
    }

    const meta = this.store.getMessageMediaMeta(targetChatJid, messageId.trim());
    if (!meta) {
      throw new Error(`Message "${messageId}" not found in local WhatsApp cache.`);
    }

    // Recall already-downloaded file cleanly if it still exists on disk
    const existing = this.store.getDownloadedFileByMessage(meta.chatJid, meta.id);
    if (existing && fs.existsSync(existing.savedPath)) {
      return { record: existing, recalledFromCache: true };
    }

    if (!meta.mediaJson) {
      throw new Error(
        `Message "${messageId}" has no cached media descriptor (only messages synced after BriefDesk v0.2.0 or live incoming media carry downloadable keys).`,
      );
    }
    if (meta.fileSize > MAX_DOWNLOAD_BYTES) {
      throw new Error(
        `Attachment exceeds BriefDesk's ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB safety limit.`,
      );
    }
    if (!this.sock || this.state !== "connected") {
      throw new Error("WhatsApp Linked Device must be connected to download media.");
    }

    const rawMsg = JSON.parse(meta.mediaJson) as WAMessage;
    const buffer = await downloadMediaMessage(
      rawMsg,
      "buffer",
      {},
      {
        logger: pino({ level: "silent" }) as any,
        reuploadRequest: this.sock.updateMediaMessage,
      },
    );

    if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error("Downloaded media exceeded 50 MB safety limit and was discarded.");
    }

    const dest = resolveSafeDownloadPath(
      downloadsRoot,
      meta.chatName,
      meta.id,
      meta.fileName || undefined,
      meta.mimeType || undefined,
    );
    fs.mkdirSync(path.dirname(dest.fullPath), { recursive: true });
    fs.writeFileSync(dest.fullPath, buffer);

    const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
    const record = this.store.recordDownloadedFile({
      chatJid: meta.chatJid,
      chatName: meta.chatName,
      messageId: meta.id,
      fileName: dest.safeName,
      savedPath: dest.fullPath,
      mimeType: meta.mimeType || "application/octet-stream",
      sizeBytes: buffer.byteLength,
      sha256,
      warning: dest.warning,
    });
    this.log(`Downloaded WhatsApp media -> ${dest.fullPath} (${buffer.byteLength} bytes)`);
    return { record, recalledFromCache: false };
  }

  async getGroupInfo(chatQueryOrJid: string): Promise<{
    jid: string;
    subject: string;
    description: string;
    participantCount: number;
    sendAllowed: boolean;
    blockReason?: string;
  }> {
    const resolved = this.store.readChatMessages(chatQueryOrJid, 1);
    const jid = resolved.chat?.jid ?? chatQueryOrJid.trim();
    if (!jid.endsWith("@g.us")) {
      throw new Error(`"${chatQueryOrJid}" does not resolve to a WhatsApp group (@g.us).`);
    }
    const policy = this.store.isSendAllowed(jid, true);
    if (!this.sock || this.state !== "connected") {
      return {
        jid,
        subject: resolved.chat?.name || jid,
        description: "",
        participantCount: 0,
        sendAllowed: policy.allowed,
        blockReason: policy.reason,
      };
    }
    const meta = await this.sock.groupMetadata(jid);
    return {
      jid,
      subject: meta.subject || resolved.chat?.name || jid,
      description: meta.desc || "",
      participantCount: meta.participants?.length ?? 0,
      sendAllowed: policy.allowed,
      blockReason: policy.reason,
    };
  }
}
