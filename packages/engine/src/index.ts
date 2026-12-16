#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BriefAggregator } from "./brief.js";
import { loadOrCreateConfig } from "./config.js";
import { GwsAdapter } from "./gws.js";
import { startControlAndMcpServer } from "./server.js";
import { BriefStore } from "./store.js";
import {
  detectVsCodeAgents,
  exportSkillBundle,
  wireClaudeCode,
  wireCodex,
} from "./vscode-wire.js";
import { WhatsAppHolder } from "./whatsapp.js";

const MAX_LOGS = 200;
const logs: string[] = [];

function addLog(line: string): void {
  const stamp = new Date().toISOString().slice(11, 19);
  const entry = `[${stamp}] ${line}`;
  logs.push(entry);
  if (logs.length > MAX_LOGS) {
    logs.splice(0, logs.length - MAX_LOGS);
  }
  process.stderr.write(`${entry}\n`);
}

function resolveSkillsRoot(): string {
  if (process.env.BRIEFDESK_SKILLS_DIR && fs.existsSync(process.env.BRIEFDESK_SKILLS_DIR)) {
    return process.env.BRIEFDESK_SKILLS_DIR;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "..", "..", "skills"),
    path.resolve(here, "..", "skills"),
    path.resolve(process.cwd(), "skills"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

async function main(): Promise<void> {
  const config = loadOrCreateConfig();
  addLog(`BriefDesk engine starting (dataDir=${config.dataDir}, port=${config.port})`);

  const store = new BriefStore(path.join(config.dataDir, "store.sqlite"));
  const gws = new GwsAdapter();
  const whatsapp = new WhatsAppHolder({
    authDir: path.join(config.dataDir, "wa-auth"),
    store,
    onLog: addLog,
  });
  const aggregator = new BriefAggregator({
    gws,
    store,
    getWaStatus: () => whatsapp.getStatus(),
  });

  const skillsRoot = resolveSkillsRoot();
  const mcpUrl = `http://${config.host}:${config.port}/mcp`;
  const vscodeHandler = {
    getStatus: () => detectVsCodeAgents(),
    wire: async (target: "claude" | "codex" | "both") => {
      const opts = { mcpUrl, bearerToken: config.authToken, skillsRoot, onLog: addLog };
      if (target === "claude") return { claude: await wireClaudeCode(opts) };
      if (target === "codex") return { codex: await wireCodex(opts) };
      const claude = await wireClaudeCode(opts);
      const codex = await wireCodex(opts);
      return { claude, codex };
    },
    exportBundle: (destDir: string) => exportSkillBundle(destDir, skillsRoot),
  };

  const started = await startControlAndMcpServer({
    config,
    gws,
    store,
    whatsapp,
    aggregator,
    vscode: vscodeHandler,
    getLogs: () => [...logs],
    addLog,
  });

  addLog(`Listening on ${started.url} (MCP: ${started.url}/mcp)`);

  // Auto-start WhatsApp socket in background so QR or existing session activates immediately
  if (process.env.BRIEFDESK_DISABLE_WA_AUTOSTART !== "1") {
    void whatsapp.start();
  }

  const shutdown = async () => {
    addLog("Shutting down BriefDesk engine...");
    whatsapp.stop();
    await started.close();
    store.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  process.stderr.write(`Fatal engine error: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
