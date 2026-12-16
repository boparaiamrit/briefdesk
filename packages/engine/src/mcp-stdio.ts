#!/usr/bin/env node
/**
 * Lightweight stdio-to-HTTP MCP shim.
 * Allows any stdio-only MCP client to talk to the single running BriefDesk daemon
 * at http://127.0.0.1:<port>/mcp without spawning a competing WhatsApp socket.
 */
import readline from "node:readline";
import { loadOrCreateConfig } from "./config.js";

const cfg = loadOrCreateConfig();
const mcpUrl = `http://${cfg.host}:${cfg.port}/mcp`;

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  try {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${cfg.authToken}`,
      },
      body: trimmed,
    });
    const text = await res.text();
    if (!text.trim()) return;

    if (text.trim().startsWith("{")) {
      process.stdout.write(`${text.trim()}\n`);
      return;
    }
    for (const sseLine of text.split(/\r?\n/)) {
      if (sseLine.startsWith("data:")) {
        const payload = sseLine.slice(5).trim();
        if (payload) process.stdout.write(`${payload}\n`);
      }
    }
  } catch (err) {
    let id: unknown = null;
    try {
      id = JSON.parse(trimmed).id ?? null;
    } catch {
      // ignore
    }
    const errPayload = {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message: `BriefDesk engine unreachable at ${mcpUrl}: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
    process.stdout.write(`${JSON.stringify(errPayload)}\n`);
  }
});
