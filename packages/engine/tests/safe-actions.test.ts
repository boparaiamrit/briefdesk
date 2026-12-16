import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BriefStore } from "../src/store.js";
import {
  resolveSafeDownloadPath,
  sanitizeDownloadFilename,
  SendDraftManager,
} from "../src/safe-actions.js";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "briefdesk-safe-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("WhatsApp Send Blocklist, Duplicate Disambiguation, Two-Step Confirmation & Safe Downloads", () => {
  it("blocks ALL groups by default, allows per-group opt-in, and permanently enforces Send Blocklist", () => {
    const dir = makeTmp();
    const store = new BriefStore(path.join(dir, "store.sqlite"));
    try {
      store.upsertChat({ jid: "111@s.whatsapp.net", name: "Alice", isGroup: false, lastMessageTs: 100 });
      store.upsertChat({ jid: "222@g.us", name: "Ops Team", isGroup: true, lastMessageTs: 200 });

      expect(store.getBlockAllGroupsDefault()).toBe(true);
      expect(store.isSendAllowed("111@s.whatsapp.net").allowed).toBe(true);
      expect(store.isSendAllowed("222@g.us").allowed).toBe(false);

      // Opt-in one specific group
      store.setGroupSendAllowed("222@g.us", true);
      expect(store.isSendAllowed("222@g.us").allowed).toBe(true);

      // Explicit blocklist overrides opt-in and blocks DMs too
      store.setSendBlocked("222@g.us", true, "Ops Team", "Never send automated replies");
      store.setSendBlocked("111@s.whatsapp.net", true, "Alice", "Personal contact");
      expect(store.isSendAllowed("222@g.us").allowed).toBe(false);
      expect(store.isSendAllowed("111@s.whatsapp.net").allowed).toBe(false);

      const blocklist = store.listSendBlocklist();
      expect(blocklist.map((b) => b.jid).sort()).toEqual(["111@s.whatsapp.net", "222@g.us"]);
    } finally {
      store.close();
    }
  });

  it("refuses to guess when multiple people share the same name and returns all candidates", () => {
    const dir = makeTmp();
    const store = new BriefStore(path.join(dir, "store.sqlite"));
    try {
      store.upsertChat({ jid: "911111111111@s.whatsapp.net", name: "Rahul Sharma", isGroup: false, lastMessageTs: 2000 });
      store.upsertChat({ jid: "912222222222@s.whatsapp.net", name: "Rahul Verma", isGroup: false, lastMessageTs: 1500 });
      store.upsertMessage({
        id: "m1",
        chatJid: "911111111111@s.whatsapp.net",
        senderJid: "911111111111@s.whatsapp.net",
        senderName: "Rahul Sharma",
        body: "Invoice attached",
        msgType: "text",
        fromMe: false,
        ts: 2000,
        isUnread: true,
      });

      const mgr = new SendDraftManager(store);
      const res = mgr.prepareSend({ recipient: "Rahul", message: "Got it, thanks!" });
      expect(res.status).toBe("ambiguous_recipient");
      if (res.status === "ambiguous_recipient") {
        expect(res.candidates).toHaveLength(2);
        expect(res.candidates[0].name).toBe("Rahul Sharma");
        expect(res.candidates[0].lastMessagePreview).toContain("Invoice");
      }

      // Exact JID disambiguates cleanly and creates a single-use confirmation draft
      const exact = mgr.prepareSend({
        recipient: "911111111111@s.whatsapp.net",
        message: "Got it, thanks!",
      });
      expect(exact.status).toBe("confirmation_required");
    } finally {
      store.close();
    }
  });

  it("enforces two-step confirmation, re-checks blocklist on confirm, prevents double-send, and audits sends", async () => {
    const dir = makeTmp();
    const store = new BriefStore(path.join(dir, "store.sqlite"));
    try {
      store.upsertChat({ jid: "91111@s.whatsapp.net", name: "Priya", isGroup: false, lastMessageTs: 1000 });
      const mgr = new SendDraftManager(store);

      const prep = mgr.prepareSend({ recipient: "Priya", message: "Joining in 5 mins" });
      expect(prep.status).toBe("confirmation_required");
      if (prep.status !== "confirmation_required") throw new Error("expected draft");

      const sentCalls: Array<{ jid: string; text: string }> = [];
      const sender = async (jid: string, text: string) => {
        sentCalls.push({ jid, text });
        return { messageId: "wa-sent-1" };
      };

      // Rejects when userConfirmed is false
      const denied = await mgr.confirmSend({
        draftId: prep.draft_id,
        confirmationCode: prep.confirmation_code,
        userConfirmed: false,
        sender,
      });
      expect(denied.ok).toBe(false);
      expect(sentCalls).toHaveLength(0);

      // Rejects wrong confirmation code
      const badCode = await mgr.confirmSend({
        draftId: prep.draft_id,
        confirmationCode: "WRONG",
        userConfirmed: true,
        sender,
      });
      expect(badCode.ok).toBe(false);

      // Succeeds with valid confirmation
      const ok = await mgr.confirmSend({
        draftId: prep.draft_id,
        confirmationCode: prep.confirmation_code,
        userConfirmed: true,
        sender,
      });
      expect(ok.ok).toBe(true);
      expect(sentCalls).toEqual([{ jid: "91111@s.whatsapp.net", text: "Joining in 5 mins" }]);

      // Cannot replay the same draft twice
      const replay = await mgr.confirmSend({
        draftId: prep.draft_id,
        confirmationCode: prep.confirmation_code,
        userConfirmed: true,
        sender,
      });
      expect(replay.ok).toBe(false);
      expect(sentCalls).toHaveLength(1);

      // If recipient is added to blocklist AFTER prepare but BEFORE confirm -> blocked!
      const prep2 = mgr.prepareSend({ recipient: "Priya", message: "Second message" });
      if (prep2.status !== "confirmation_required") throw new Error("expected draft2");
      store.setSendBlocked("91111@s.whatsapp.net", true, "Priya", "Blocked before confirm");
      const blockedConfirm = await mgr.confirmSend({
        draftId: prep2.draft_id,
        confirmationCode: prep2.confirmation_code,
        userConfirmed: true,
        sender,
      });
      expect(blockedConfirm.ok).toBe(false);
      expect(blockedConfirm.error).toMatch(/blocklist/i);

      // Audit log recorded the sent message
      const audit = store.listSendAudit(10);
      expect(audit.some((a) => a.status === "sent" && a.body === "Joining in 5 mins")).toBe(true);
    } finally {
      store.close();
    }
  });

  it("sanitizes dangerous filenames, prevents path traversal, and indexes downloaded files for recall", () => {
    const dir = makeTmp();
    const downloadsRoot = path.join(dir, "downloads");

    // Path traversal & executable quarantine
    const exeCheck = sanitizeDownloadFilename("..\\..\\evil\\payload.exe", "application/octet-stream");
    expect(exeCheck.safeName).not.toContain("..");
    expect(exeCheck.safeName).not.toContain("\\");
    expect(exeCheck.safeName.endsWith(".download")).toBe(true);
    expect(exeCheck.warning).toMatch(/executable/i);

    const safeDest = resolveSafeDownloadPath(
      downloadsRoot,
      "../Client: Acme/Team",
      "msg123",
      "Q4 Report.pdf",
      "application/pdf",
    );
    expect(path.resolve(safeDest.fullPath).startsWith(path.resolve(downloadsRoot) + path.sep)).toBe(true);
    expect(safeDest.safeName).toContain("Q4 Report.pdf");
    expect(safeDest.warning).toBe("");

    // Recall via store
    const store = new BriefStore(path.join(dir, "store.sqlite"));
    try {
      store.recordDownloadedFile({
        chatJid: "alice@s.whatsapp.net",
        chatName: "Alice",
        messageId: "msg123",
        fileName: "Q4 Report.pdf",
        savedPath: safeDest.fullPath,
        mimeType: "application/pdf",
        sizeBytes: 20480,
        sha256: "abc123",
        warning: "",
      });
      const recalled = store.listDownloadedFiles({ query: "Q4" });
      expect(recalled).toHaveLength(1);
      expect(recalled[0].fileName).toBe("Q4 Report.pdf");
      expect(recalled[0].savedPath).toBe(safeDest.fullPath);
    } finally {
      store.close();
    }
  });
});
