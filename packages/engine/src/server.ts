import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { BriefAggregator } from "./brief.js";
import { verifyBearerHeader, type EngineConfig } from "./config.js";
import { GwsAdapter } from "./gws.js";
import {
  checkOnboardingPrereqs,
  importClientSecret,
  installGwsCli,
  launchGwsAuthLogin,
} from "./gws-onboarding.js";
import { createBriefMcpServer } from "./mcp.js";
import { SendDraftManager } from "./safe-actions.js";
import { BriefStore } from "./store.js";
import type { WhatsAppHolder, WaStatusSnapshot } from "./whatsapp.js";

export interface VsCodeRouteHandler {
  getStatus: () => unknown;
  wire: (target: "claude" | "codex" | "both") => Promise<unknown>;
  exportBundle: (destDir: string) => unknown;
}

export interface ServerDeps {
  config: EngineConfig;
  gws: GwsAdapter;
  store: BriefStore;
  whatsapp: Pick<
    WhatsAppHolder,
    | "getStatus"
    | "reconnect"
    | "requestPairingCode"
    | "unlinkAndWipe"
    | "sendTextMessage"
    | "downloadMediaToSafeFolder"
    | "getGroupInfo"
    | "on"
    | "off"
  >;
  aggregator: BriefAggregator;
  draftManager?: SendDraftManager;
  downloadsDir?: string;
  vscode?: VsCodeRouteHandler;
  getLogs: () => string[];
  addLog: (line: string) => void;
}

export interface StartedServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error("Request body too large");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

export async function startControlAndMcpServer(deps: ServerDeps): Promise<StartedServer> {
  const sseClients = new Set<http.ServerResponse>();
  const draftManager = deps.draftManager ?? new SendDraftManager(deps.store);
  const downloadsDir = deps.downloadsDir ?? path.join(deps.config.dataDir, "downloads");

  const broadcastEvent = (event: string, data: unknown) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const onWaUpdate = (snap: WaStatusSnapshot) => {
    broadcastEvent("whatsapp", snap);
  };
  deps.whatsapp.on("update", onWaUpdate);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${deps.config.host}:${deps.config.port}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    // Every endpoint requires Bearer auth (strict localhost isolation)
    const authHeader = req.headers.authorization;
    if (!verifyBearerHeader(authHeader, deps.config.authToken)) {
      sendJson(res, 401, { error: "Unauthorized — valid Bearer token required." });
      return;
    }

    try {
      // --- Unified Read-Only MCP Endpoint (Streamable HTTP, stateless per request) ---
      if (pathname === "/mcp") {
        if (method === "POST") {
          const parsedBody = await readJsonBody(req);
          const mcpServer = createBriefMcpServer({
            gws: deps.gws,
            store: deps.store,
            aggregator: deps.aggregator,
            draftManager,
            downloadsDir,
            getWaStatus: () => deps.whatsapp.getStatus(),
            sendWhatsAppText: (jid, text, quotedId) =>
              deps.whatsapp.sendTextMessage(jid, text, quotedId),
            downloadWhatsAppMedia: (chat, msgId, root) =>
              deps.whatsapp.downloadMediaToSafeFolder(chat, msgId, root),
            getWhatsAppGroupInfo: (group) => deps.whatsapp.getGroupInfo(group),
          });
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
          });
          res.on("close", () => {
            void transport.close();
            void mcpServer.close();
          });
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, parsedBody);
          return;
        }
        sendJson(res, 405, { error: "Use POST /mcp for JSON-RPC requests." });
        return;
      }

      // --- Authenticated Health & Status ---
      if (pathname === "/api/health" && method === "GET") {
        sendJson(res, 200, {
          ok: true,
          service: "briefdesk-engine",
          version: "0.1.0",
          port: (server.address() as AddressInfo | null)?.port ?? deps.config.port,
        });
        return;
      }

      if (pathname === "/api/status" && method === "GET") {
        const prereqs = await checkOnboardingPrereqs(deps.gws);
        const actualPort = (server.address() as AddressInfo | null)?.port ?? deps.config.port;
        sendJson(res, 200, {
          version: "0.1.0",
          mcpUrl: `http://127.0.0.1:${actualPort}/mcp`,
          dataDir: deps.config.dataDir,
          prereqs,
          gws: prereqs.gwsStatus,
          whatsapp: deps.whatsapp.getStatus(),
          vscode: deps.vscode ? deps.vscode.getStatus() : null,
        });
        return;
      }

      if (pathname === "/api/events" && method === "GET") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(`event: whatsapp\ndata: ${JSON.stringify(deps.whatsapp.getStatus())}\n\n`);
        sseClients.add(res);
        req.on("close", () => {
          sseClients.delete(res);
        });
        return;
      }

      if (pathname === "/api/brief/preview" && method === "GET") {
        const refresh = url.searchParams.get("refresh") === "1";
        const brief = await deps.aggregator.getTodayBrief({
          timezone: deps.config.timezone,
          refresh,
        });
        sendJson(res, 200, brief);
        return;
      }

      // --- GWS Onboarding Routes ---
      if (pathname === "/api/gws/status" && method === "GET") {
        const prereqs = await checkOnboardingPrereqs(deps.gws);
        sendJson(res, 200, prereqs);
        return;
      }

      if (pathname === "/api/gws/verify" && method === "POST") {
        deps.gws.clearCache();
        const probes = await deps.gws.verifyReadAccess();
        sendJson(res, 200, probes);
        return;
      }

      if (pathname === "/api/gws/install" && method === "POST") {
        const result = await installGwsCli((line) => {
          deps.addLog(`[gws-install] ${line}`);
          broadcastEvent("log", { line: `[gws-install] ${line}` });
        });
        deps.gws.clearCache();
        sendJson(res, result.ok ? 200 : 500, result);
        return;
      }

      if (pathname === "/api/gws/import-secret" && method === "POST") {
        const body = await readJsonBody(req);
        const sourcePath = typeof body.sourcePath === "string" ? body.sourcePath : "";
        const result = importClientSecret(sourcePath);
        if (result.ok) {
          deps.addLog(`Imported client_secret.json -> ${result.destPath}`);
        }
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (pathname === "/api/gws/login" && method === "POST") {
        const result = await launchGwsAuthLogin((line) => {
          deps.addLog(`[gws-login] ${line}`);
          broadcastEvent("log", { line: `[gws-login] ${line}` });
        });
        deps.gws.clearCache();
        const status = await deps.gws.getAuthStatus();
        sendJson(res, result.ok ? 200 : 500, { ...result, status });
        return;
      }

      // --- WhatsApp Control Routes ---
      if (pathname === "/api/whatsapp/reconnect" && method === "POST") {
        await deps.whatsapp.reconnect();
        sendJson(res, 200, { ok: true, status: deps.whatsapp.getStatus() });
        return;
      }

      if (pathname === "/api/whatsapp/pair-code" && method === "POST") {
        const body = await readJsonBody(req);
        const phone = typeof body.phone === "string" ? body.phone : "";
        const code = await deps.whatsapp.requestPairingCode(phone);
        sendJson(res, 200, { ok: true, pairingCode: code, status: deps.whatsapp.getStatus() });
        return;
      }

      if (pathname === "/api/whatsapp/unlink" && method === "POST") {
        await deps.whatsapp.unlinkAndWipe();
        sendJson(res, 200, { ok: true, status: deps.whatsapp.getStatus() });
        return;
      }

      if (pathname === "/api/whatsapp/chats" && method === "GET") {
        const chats = deps.store.listChats(100);
        sendJson(res, 200, { chats });
        return;
      }

      if (pathname === "/api/whatsapp/mute" && method === "POST") {
        const body = await readJsonBody(req);
        const jid = typeof body.jid === "string" ? body.jid : "";
        const muted = Boolean(body.muted);
        const updated = deps.store.setChatMuted(jid, muted);
        sendJson(res, updated ? 200 : 404, { ok: updated, jid, muted });
        return;
      }

      // --- Human-Only WhatsApp Send Guardrails, Blocklist & Safe Downloads API ---
      if (pathname === "/api/whatsapp/guardrails" && method === "GET") {
        sendJson(res, 200, {
          blockAllGroupsDefault: deps.store.getBlockAllGroupsDefault(),
          blocklist: deps.store.listSendBlocklist(),
          downloads: deps.store.listDownloadedFiles({ limit: 40 }),
          auditLog: deps.store.listSendAudit(30),
          downloadsDir,
        });
        return;
      }

      if (pathname === "/api/whatsapp/block-groups-default" && method === "POST") {
        const body = await readJsonBody(req);
        const enabled = Boolean(body.enabled);
        deps.store.setBlockAllGroupsDefault(enabled);
        deps.addLog(
          enabled
            ? "Enabled Block ALL WhatsApp groups from sending by default."
            : "Disabled global group send block (per-chat blocklist still enforced).",
        );
        sendJson(res, 200, { ok: true, blockAllGroupsDefault: enabled });
        return;
      }

      if (pathname === "/api/whatsapp/send-block" && method === "POST") {
        const body = await readJsonBody(req);
        const jid = typeof body.jid === "string" ? body.jid.trim() : "";
        const blocked = Boolean(body.blocked);
        const name = typeof body.name === "string" ? body.name : undefined;
        const reason = typeof body.reason === "string" ? body.reason : undefined;
        if (!jid) {
          sendJson(res, 400, { ok: false, error: "jid is required" });
          return;
        }
        deps.store.setSendBlocked(jid, blocked, name, reason);
        deps.addLog(
          blocked
            ? `Added ${name || jid} to WhatsApp Send Blocklist.`
            : `Removed ${name || jid} from WhatsApp Send Blocklist.`,
        );
        sendJson(res, 200, { ok: true, jid, blocked });
        return;
      }

      if (pathname === "/api/whatsapp/group-allow-send" && method === "POST") {
        const body = await readJsonBody(req);
        const jid = typeof body.jid === "string" ? body.jid.trim() : "";
        const allowed = Boolean(body.allowed);
        const updated = deps.store.setGroupSendAllowed(jid, allowed);
        deps.addLog(
          allowed
            ? `Allowed sending to WhatsApp group ${jid} (explicit opt-in).`
            : `Revoked send opt-in for WhatsApp group ${jid}.`,
        );
        sendJson(res, updated ? 200 : 404, { ok: updated, jid, allowed });
        return;
      }

      // --- VS Code Wiring Routes ---
      if (pathname === "/api/vscode/status" && method === "GET") {
        sendJson(res, 200, deps.vscode ? deps.vscode.getStatus() : { available: false });
        return;
      }

      if (pathname === "/api/vscode/wire" && method === "POST") {
        if (!deps.vscode) {
          sendJson(res, 501, { ok: false, error: "VS Code wirer not configured." });
          return;
        }
        const body = await readJsonBody(req);
        const target =
          body.target === "claude" || body.target === "codex" || body.target === "both"
            ? body.target
            : "both";
        const result = await deps.vscode.wire(target);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/vscode/export" && method === "POST") {
        if (!deps.vscode) {
          sendJson(res, 501, { ok: false, error: "VS Code wirer not configured." });
          return;
        }
        const body = await readJsonBody(req);
        const destDir = typeof body.destDir === "string" ? body.destDir : "";
        const result = deps.vscode.exportBundle(destDir);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/logs" && method === "GET") {
        sendJson(res, 200, { logs: deps.getLogs() });
        return;
      }

      sendJson(res, 404, { error: `Unknown route: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      deps.addLog(`[http-error] ${method} ${pathname}: ${message}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: message });
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(deps.config.port, deps.config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const actualPort = addr.port;
  const actualUrl = `http://${deps.config.host}:${actualPort}`;

  return {
    url: actualUrl,
    port: actualPort,
    close: async () => {
      deps.whatsapp.off("update", onWaUpdate);
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
