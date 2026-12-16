import crypto from "node:crypto";
import path from "node:path";
import { BriefStore, type RecipientCandidate } from "./store.js";

export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024; // 50 MB hard cap
const DRAFT_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_MESSAGE_CHARS = 4000;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_SENDS = 15;

const DANGEROUS_EXTS = new Set([
  ".exe",
  ".bat",
  ".cmd",
  ".com",
  ".msi",
  ".ps1",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".wsf",
  ".scr",
  ".hta",
  ".lnk",
  ".reg",
  ".dll",
  ".cpl",
]);

const RESERVED_WIN_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "audio/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "video/mp4": ".mp4",
  "text/plain": ".txt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/zip": ".zip",
};

function sanitizeSegment(raw: string, fallback: string): string {
  const base = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!base) return fallback;
  const stem = base.split(".")[0]?.toUpperCase() ?? "";
  const safe = RESERVED_WIN_NAMES.has(stem) ? `_${base}` : base;
  return safe.slice(0, 80);
}

export function sanitizeDownloadFilename(
  rawName: string | undefined,
  mimeType?: string,
): { safeName: string; warning: string } {
  const leaf = rawName ? rawName.split(/[\\/]/).pop() ?? "" : "";
  let clean = sanitizeSegment(leaf, "attachment");
  if (!path.extname(clean) && mimeType) {
    const cleanMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    const inferred = MIME_TO_EXT[cleanMime];
    if (inferred) clean = `${clean}${inferred}`;
  }

  const ext = path.extname(clean).toLowerCase();
  if (DANGEROUS_EXTS.has(ext)) {
    return {
      safeName: `${clean}.download`,
      warning: `Potentially executable file (${ext}) quarantined with .download suffix for safety.`,
    };
  }
  return { safeName: clean, warning: "" };
}

export function resolveSafeDownloadPath(
  downloadsRoot: string,
  chatName: string,
  messageId: string,
  rawFileName: string | undefined,
  mimeType?: string,
): { fullPath: string; safeName: string; warning: string } {
  const rootResolved = path.resolve(downloadsRoot);
  const safeChatDir = sanitizeSegment(chatName, "chat");
  const safeMsgPrefix = sanitizeSegment(messageId, "msg").slice(0, 14);
  const { safeName, warning } = sanitizeDownloadFilename(rawFileName, mimeType);
  const finalFile = `${safeMsgPrefix}_${safeName}`;
  const fullPath = path.resolve(rootResolved, safeChatDir, finalFile);

  if (!fullPath.startsWith(`${rootResolved}${path.sep}`)) {
    throw new Error("Blocked unsafe download path outside BriefDesk downloads directory.");
  }
  return { fullPath, safeName, warning };
}

export interface PendingSendDraft {
  draftId: string;
  confirmationCode: string;
  jid: string;
  recipientName: string;
  phone: string;
  isGroup: boolean;
  message: string;
  quotedMessageId?: string;
  createdAt: number;
  expiresAt: number;
}

export type PrepareSendResult =
  | { status: "not_found"; query: string; message: string }
  | {
      status: "ambiguous_recipient";
      query: string;
      candidates: RecipientCandidate[];
      instruction: string;
    }
  | {
      status: "blocked";
      recipient: RecipientCandidate;
      reason: string;
    }
  | {
      status: "invalid_message";
      reason: string;
    }
  | {
      status: "confirmation_required";
      draft_id: string;
      confirmation_code: string;
      expires_in_seconds: number;
      recipient: {
        jid: string;
        name: string;
        phone: string;
        isGroup: boolean;
        lastMessagePreview: string;
      };
      message: string;
      quoted_message_id?: string;
      instruction: string;
    };

export type ConfirmSendResult = {
  ok: boolean;
  messageId?: string;
  recipient?: { jid: string; name: string; isGroup: boolean };
  error?: string;
};

export class SendDraftManager {
  private readonly store: BriefStore;
  private readonly drafts = new Map<string, PendingSendDraft>();
  private readonly recentSendTimestamps: number[] = [];

  constructor(store: BriefStore) {
    this.store = store;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, d] of this.drafts) {
      if (d.expiresAt <= now) this.drafts.delete(id);
    }
  }

  prepareSend(opts: {
    recipient: string;
    message: string;
    quotedMessageId?: string;
  }): PrepareSendResult {
    this.pruneExpired();

    const body = opts.message.trim();
    if (!body) {
      return { status: "invalid_message", reason: "Message text cannot be empty." };
    }
    if (body.length > MAX_MESSAGE_CHARS) {
      return {
        status: "invalid_message",
        reason: `Message exceeds ${MAX_MESSAGE_CHARS} characters.`,
      };
    }

    const candidates = this.store.findRecipientsByQuery(opts.recipient, 12);
    if (candidates.length === 0) {
      return {
        status: "not_found",
        query: opts.recipient,
        message: `No WhatsApp contact or chat matched "${opts.recipient}". Call search_whatsapp_contacts with a different query or exact phone number/JID.`,
      };
    }

    // Disambiguation safety gate: NEVER guess when multiple people/chats match a name!
    if (candidates.length > 1 && !opts.recipient.includes("@")) {
      return {
        status: "ambiguous_recipient",
        query: opts.recipient,
        candidates,
        instruction:
          "Multiple WhatsApp contacts/chats match this name. STOP and ask the user which exact recipient they mean (showing full name, phone number, DM/Group, and last message preview), then call prepare_whatsapp_send again using the exact recipient JID.",
      };
    }

    const target = candidates[0];
    const policy = this.store.isSendAllowed(target.jid, target.isGroup);
    if (!policy.allowed) {
      this.store.recordSendAudit({
        draftId: "",
        recipientJid: target.jid,
        recipientName: target.name,
        isGroup: target.isGroup,
        body,
        quotedMessageId: opts.quotedMessageId ?? "",
        status: "blocked",
        error: policy.reason ?? "Blocked by Send Blocklist",
      });
      return {
        status: "blocked",
        recipient: target,
        reason: policy.reason ?? "Sending to this recipient is blocked in BriefDesk.",
      };
    }

    const draftId = `drf_${crypto.randomBytes(6).toString("hex")}`;
    const confirmationCode = crypto.randomBytes(3).toString("hex").toUpperCase();
    const now = Date.now();
    this.drafts.set(draftId, {
      draftId,
      confirmationCode,
      jid: target.jid,
      recipientName: target.name,
      phone: target.phone,
      isGroup: target.isGroup,
      message: body,
      quotedMessageId: opts.quotedMessageId?.trim() || undefined,
      createdAt: now,
      expiresAt: now + DRAFT_TTL_MS,
    });

    return {
      status: "confirmation_required",
      draft_id: draftId,
      confirmation_code: confirmationCode,
      expires_in_seconds: Math.round(DRAFT_TTL_MS / 1000),
      recipient: {
        jid: target.jid,
        name: target.name,
        phone: target.phone,
        isGroup: target.isGroup,
        lastMessagePreview: target.lastMessagePreview,
      },
      message: body,
      quoted_message_id: opts.quotedMessageId?.trim() || undefined,
      instruction:
        "STOP AND ASK THE USER FOR EXPLICIT CONFIRMATION before calling confirm_whatsapp_send. Show: (1) Recipient name & phone/group type, (2) Exact message text, and wait for the user to reply Yes/Confirm.",
    };
  }

  async confirmSend(opts: {
    draftId: string;
    confirmationCode: string;
    userConfirmed: boolean;
    sender: (
      jid: string,
      text: string,
      quotedMessageId?: string,
    ) => Promise<{ messageId?: string }>;
  }): Promise<ConfirmSendResult> {
    this.pruneExpired();

    if (opts.userConfirmed !== true) {
      return {
        ok: false,
        error: "user_confirmed must be true after explicit user confirmation.",
      };
    }

    const draft = this.drafts.get(opts.draftId);
    if (!draft) {
      return {
        ok: false,
        error: "Draft not found, already used, or expired (5-minute window). Call prepare_whatsapp_send again.",
      };
    }

    if (draft.confirmationCode !== opts.confirmationCode.trim().toUpperCase()) {
      return {
        ok: false,
        error: "Invalid confirmation_code for this draft.",
      };
    }

    // Re-check send blocklist & group policy right before sending!
    const policy = this.store.isSendAllowed(draft.jid, draft.isGroup);
    if (!policy.allowed) {
      this.drafts.delete(opts.draftId);
      this.store.recordSendAudit({
        draftId: draft.draftId,
        recipientJid: draft.jid,
        recipientName: draft.recipientName,
        isGroup: draft.isGroup,
        body: draft.message,
        quotedMessageId: draft.quotedMessageId ?? "",
        status: "blocked",
        error: policy.reason ?? "Blocked by Send Blocklist",
      });
      return { ok: false, error: policy.reason ?? "Blocked by Send Blocklist." };
    }

    // Rate limit safety guard
    const now = Date.now();
    while (
      this.recentSendTimestamps.length > 0 &&
      now - this.recentSendTimestamps[0] > RATE_LIMIT_WINDOW_MS
    ) {
      this.recentSendTimestamps.shift();
    }
    if (this.recentSendTimestamps.length >= RATE_LIMIT_MAX_SENDS) {
      return {
        ok: false,
        error: `Send rate limit reached (${RATE_LIMIT_MAX_SENDS} messages per 10 minutes). Wait a few minutes before sending more.`,
      };
    }

    // Consume draft atomically before invoking network send (prevents double-send replays)
    this.drafts.delete(opts.draftId);
    this.recentSendTimestamps.push(now);

    try {
      const sent = await opts.sender(draft.jid, draft.message, draft.quotedMessageId);
      this.store.recordSendAudit({
        draftId: draft.draftId,
        recipientJid: draft.jid,
        recipientName: draft.recipientName,
        isGroup: draft.isGroup,
        body: draft.message,
        quotedMessageId: draft.quotedMessageId ?? "",
        status: "sent",
        error: "",
      });
      return {
        ok: true,
        messageId: sent.messageId,
        recipient: { jid: draft.jid, name: draft.recipientName, isGroup: draft.isGroup },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.store.recordSendAudit({
        draftId: draft.draftId,
        recipientJid: draft.jid,
        recipientName: draft.recipientName,
        isGroup: draft.isGroup,
        body: draft.message,
        quotedMessageId: draft.quotedMessageId ?? "",
        status: "error",
        error: message,
      });
      return { ok: false, error: message };
    }
  }
}
