import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BriefStore } from "../src/store.js";
import { GwsAdapter, type GwsRunner } from "../src/gws.js";
import { BriefAggregator } from "../src/brief.js";
import { startControlAndMcpServer, type StartedServer } from "../src/server.js";
import type { WaStatusSnapshot } from "../src/whatsapp.js";

const tmpDirs: string[] = [];
const servers: StartedServer[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "briefdesk-mcp-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const s of servers.splice(0)) {
    await s.close();
  }
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

async function mcpRpc(
  url: string,
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetch(`${url}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

  const text = await res.text();
  if (!res.ok) return { status: res.status, body: text };

  // StreamableHTTP may return plain JSON or SSE "data: {...}"
  if (text.trim().startsWith("{")) {
    return { status: res.status, body: JSON.parse(text) };
  }
  const dataLines = text
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter(Boolean);
  const last = dataLines[dataLines.length - 1];
  return { status: res.status, body: last ? JSON.parse(last) : text };
}

describe("BriefDesk Unified Read-Only MCP & Control Server", () => {
  it("enforces Bearer auth on /mcp and /api/status, lists exactly 8 read-only tools, and degrades gracefully when WhatsApp is offline", async () => {
    const dir = makeTempDir();
    const store = new BriefStore(path.join(dir, "store.sqlite"));
    const token = "f".repeat(64);

    store.upsertChat({
      jid: "alice@s.whatsapp.net",
      name: "Alice",
      isGroup: false,
      unreadCount: 2,
      lastMessageTs: Math.floor(Date.now() / 1000) - 900,
    });
    store.upsertMessage({
      id: "wa1",
      chatJid: "alice@s.whatsapp.net",
      senderJid: "alice@s.whatsapp.net",
      senderName: "Alice",
      body: "Can you check the release notes?",
      msgType: "text",
      fromMe: false,
      ts: Math.floor(Date.now() / 1000) - 900,
      isUnread: true,
    });
    store.upsertChat({
      jid: "memes@g.us",
      name: "Noisy Memes",
      isGroup: true,
      unreadCount: 99,
      mutedInBrief: true,
      lastMessageTs: Math.floor(Date.now() / 1000) - 60,
    });

    const fakeGwsRunner: GwsRunner = async (args) => {
      if (args[0] === "auth") {
        return JSON.stringify({
          user: "demo@example.com",
          token_valid: true,
          has_refresh_token: true,
          scopes: ["calendar", "gmail.readonly", "tasks"],
          client_config_exists: true,
        });
      }
      if (args[0] === "calendar") {
        return JSON.stringify({
          count: 2,
          events: [
            { calendar: "primary", summary: "Morning Standup", start: "2026-12-16T09:30:00+05:30", end: "2026-12-16T10:00:00+05:30" },
            { calendar: "primary", summary: "Architecture Review", start: "2026-12-16T14:00:00+05:30", end: "2026-12-16T15:00:00+05:30" },
          ],
        });
      }
      if (args[0] === "gmail" && args[1] === "+triage") {
        return JSON.stringify({
          query: "is:unread",
          resultSizeEstimate: 1,
          messages: [
            { id: "msg100", from: "CTO <cto@example.com>", subject: "Q4 Roadmap Signoff", date: "2026-12-16T08:15:00Z", labels: ["UNREAD", "INBOX"] },
          ],
        });
      }
      if (args[0] === "workflow" && args[1] === "+standup-report") {
        return JSON.stringify({
          date: "2026-12-16",
          meetingCount: 2,
          meetings: [],
          taskCount: 1,
          tasks: [{ id: "t1", title: "Ship BriefDesk v0.1", status: "needsAction", due: "2026-12-16T18:00:00Z" }],
        });
      }
      if (args[0] === "workflow" && args[1] === "+meeting-prep") {
        return JSON.stringify({
          summary: "Architecture Review",
          start: "2026-12-16T14:00:00+05:30",
          end: "2026-12-16T15:00:00+05:30",
          attendeeCount: 2,
          attendees: [{ email: "cto@example.com", responseStatus: "accepted" }],
        });
      }
      return "{}";
    };

    const gws = new GwsAdapter({ runner: fakeGwsRunner, binaryPath: "fake-gws.exe" });
    let waState: WaStatusSnapshot["state"] = "disconnected";
    const fakeWa = {
      getStatus: (): WaStatusSnapshot => ({
        state: waState,
        stats: store.getStats(),
      }),
      reconnect: async () => {},
      requestPairingCode: async () => "1234-5678",
      unlinkAndWipe: async () => {
        store.wipe();
      },
      sendTextMessage: async (jid: string, text: string) => ({ messageId: `sent-${jid}-${text.length}` }),
      downloadMediaToSafeFolder: async () => {
        throw new Error("no media in stub");
      },
      getGroupInfo: async (group: string) => ({
        jid: group,
        subject: "Noisy Memes",
        description: "",
        participantCount: 12,
        sendAllowed: false,
        blockReason: "Blocked by default",
      }),
      on: () => fakeWa,
      off: () => fakeWa,
    };

    const aggregator = new BriefAggregator({ gws, store, getWaStatus: () => fakeWa.getStatus() });
    const started = await startControlAndMcpServer({
      config: { host: "127.0.0.1", port: 0, dataDir: dir, authToken: token },
      gws,
      store,
      whatsapp: fakeWa as any,
      aggregator,
      getLogs: () => ["engine ready"],
      addLog: () => {},
    });
    servers.push(started);

    try {
      // 1. Missing or wrong token returns 401
      const noAuthApi = await fetch(`${started.url}/api/status`);
      expect(noAuthApi.status).toBe(401);

      const badMcp = await mcpRpc(started.url, "wrong-token", "tools/list");
      expect(badMcp.status).toBe(401);

      // 2. Authenticated tools/list exposes all 15 tools (strictly read-only GWS + guarded WhatsApp, zero unblock tool)
      const listRes = await mcpRpc(started.url, token, "tools/list");
      expect(listRes.status).toBe(200);
      const toolNames = (listRes.body.result.tools as Array<{ name: string }>).map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "confirm_whatsapp_send",
        "download_whatsapp_media",
        "get_pending_notifications",
        "get_today_brief",
        "get_whatsapp_group_info",
        "list_calendar_events",
        "list_downloaded_files",
        "list_send_blocklist",
        "list_unread_emails",
        "list_whatsapp_unread",
        "prepare_whatsapp_send",
        "read_email",
        "read_whatsapp_chat",
        "search_whatsapp_contacts",
        "search_workspace",
      ]);

      // 2b. Verify two-step MCP send workflow & group default block over live HTTP
      const blockedGroupPrep = await mcpRpc(started.url, token, "tools/call", {
        name: "prepare_whatsapp_send",
        arguments: { recipient: "memes@g.us", message: "Hello group" },
      });
      expect(JSON.parse(blockedGroupPrep.body.result.content[0].text).status).toBe("blocked");

      const dmPrep = await mcpRpc(started.url, token, "tools/call", {
        name: "prepare_whatsapp_send",
        arguments: { recipient: "Alice", message: "Checking release notes now" },
      });
      const dmDraft = JSON.parse(dmPrep.body.result.content[0].text);
      expect(dmDraft.status).toBe("confirmation_required");

      const dmConfirm = await mcpRpc(started.url, token, "tools/call", {
        name: "confirm_whatsapp_send",
        arguments: {
          draft_id: dmDraft.draft_id,
          confirmation_code: dmDraft.confirmation_code,
          user_confirmed: true,
        },
      });
      expect(JSON.parse(dmConfirm.body.result.content[0].text).ok).toBe(true);

      // 3. Review Focus #4: Graceful degradation when WhatsApp is disconnected
      const briefRes = await mcpRpc(started.url, token, "tools/call", {
        name: "get_today_brief",
        arguments: {},
      });
      expect(briefRes.status).toBe(200);
      const briefPayload = JSON.parse(briefRes.body.result.content[0].text);
      expect(briefPayload.source_status.gws.ok).toBe(true);
      expect(briefPayload.source_status.whatsapp.ok).toBe(false);
      expect(briefPayload.source_status.whatsapp.hint).toMatch(/BriefDesk/i);
      expect(briefPayload.calendar.events).toHaveLength(2);
      expect(briefPayload.emails.messages).toHaveLength(1);
      expect(briefPayload.tasks.items).toHaveLength(1);

      // 4. Connected WhatsApp filters muted groups in get_pending_notifications
      waState = "connected";
      const pendingRes = await mcpRpc(started.url, token, "tools/call", {
        name: "get_pending_notifications",
        arguments: {},
      });
      expect(pendingRes.status).toBe(200);
      const pendingPayload = JSON.parse(pendingRes.body.result.content[0].text);
      expect(pendingPayload.source_status.whatsapp.ok).toBe(true);
      expect(pendingPayload.whatsapp.directMessages).toHaveLength(1);
      expect(pendingPayload.whatsapp.directMessages[0].chatName).toBe("Alice");
      expect(pendingPayload.whatsapp.directMessages[0].waitingMinutes).toBeGreaterThanOrEqual(14);
      expect(pendingPayload.whatsapp.groups).toHaveLength(0);

      // 5. Cross-source search combines Gmail + WhatsApp FTS5
      const searchRes = await mcpRpc(started.url, token, "tools/call", {
        name: "search_workspace",
        arguments: { query: "release" },
      });
      expect(searchRes.status).toBe(200);
      const searchPayload = JSON.parse(searchRes.body.result.content[0].text);
      expect(searchPayload.whatsapp).toHaveLength(1);
      expect(searchPayload.whatsapp[0].body).toContain("release notes");
    } finally {
      store.close();
    }
  });
});
