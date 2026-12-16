import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertReadOnlyGwsArgs,
  GwsAdapter,
  parseGwsJson,
  type GwsRunner,
} from "../src/gws.js";
import { importClientSecret, validateClientSecretJson } from "../src/gws-onboarding.js";

describe("GWS read-only guard & JSON parser", () => {
  it("allows strictly read-only gws subcommands", () => {
    const allowed: string[][] = [
      ["auth", "status"],
      ["calendar", "+agenda", "--today", "--format", "json"],
      ["gmail", "+triage", "--max", "10", "--labels", "--format", "json"],
      ["gmail", "+read", "--id", "18f1abc", "--headers", "--format", "json"],
      ["workflow", "+standup-report", "--format", "json"],
      ["workflow", "+meeting-prep", "--format", "json"],
      ["tasks", "tasklists", "list", "--format", "json"],
      ["tasks", "tasks", "list", "--params", "{\"tasklist\":\"@default\"}", "--format", "json"],
      ["gmail", "users", "messages", "list", "--params", "{\"userId\":\"me\"}", "--format", "json"],
    ];
    for (const args of allowed) {
      expect(() => assertReadOnlyGwsArgs(args)).not.toThrow();
    }
  });

  it("blocks every write/send/delete/modify gws subcommand", () => {
    const blocked: string[][] = [
      ["gmail", "+send", "--to", "a@b.com"],
      ["gmail", "+reply", "--id", "123"],
      ["gmail", "+reply-all", "--id", "123"],
      ["gmail", "+forward", "--id", "123"],
      ["calendar", "+insert", "--summary", "Test"],
      ["drive", "files", "delete", "--params", "{}"],
      ["gmail", "users", "messages", "trash", "--params", "{}"],
      ["gmail", "users", "messages", "modify", "--params", "{}"],
      ["workflow", "+email-to-task"],
      ["auth", "logout"],
    ];
    for (const args of blocked) {
      expect(() => assertReadOnlyGwsArgs(args)).toThrow(/read-only/i);
    }
  });

  it("parses gws JSON cleanly even when stdout has non-JSON preamble lines including bracket tags", () => {
    const noisy = `Using keyring backend: keyring\n[INFO] cache warm\n[gws] notice\n{"count":2,"events":[{"summary":"Standup"}]}`;
    const parsed = parseGwsJson<{ count: number; events: Array<{ summary: string }> }>(noisy);
    expect(parsed.count).toBe(2);
    expect(parsed.events[0].summary).toBe("Standup");
  });

  it("extracts body_text (and falls back to stripped body_html) from real gws gmail +read payloads", async () => {
    const fakeRunner: GwsRunner = async (args) => {
      if (args.includes("msg-plain")) {
        return JSON.stringify({
          thread_id: "t1",
          message_id: "msg-plain",
          from: "Alice <alice@example.com>",
          to: "me@example.com",
          subject: "Deploy checklist",
          date: "2026-12-16T09:00:00Z",
          body_text: "Please approve the v0.1 release tag.",
          body_html: "<p>Please approve</p>",
        });
      }
      return JSON.stringify({
        thread_id: "t2",
        message_id: "msg-html",
        from: "Billing <billing@example.com>",
        subject: "Invoice ready",
        body_text: "",
        body_html: "<html><body><h1>Invoice #42</h1><p>Total due today.</p></body></html>",
      });
    };
    const gws = new GwsAdapter({ runner: fakeRunner, binaryPath: "fake-gws.exe" });
    const plain = await gws.readEmail("msg-plain");
    expect(plain.body).toBe("Please approve the v0.1 release tag.");
    expect(plain.subject).toBe("Deploy checklist");

    const htmlOnly = await gws.readEmail("msg-html");
    expect(htmlOnly.body).toContain("Invoice #42");
    expect(htmlOnly.body).toContain("Total due today.");
    expect(htmlOnly.body).not.toContain("<h1>");
  });

  it("caches calendar agenda within TTL and bypasses cache when refresh is true", async () => {
    let calls = 0;
    const fakeRunner: GwsRunner = async (args) => {
      calls++;
      if (args[0] === "calendar") {
        return JSON.stringify({
          count: 1,
          events: [{ calendar: "primary", summary: `Call #${calls}`, start: "2026-12-16T10:00:00Z", end: "2026-12-16T10:30:00Z" }],
        });
      }
      return "{}";
    };

    const gws = new GwsAdapter({ runner: fakeRunner, binaryPath: "fake-gws.exe" });
    const first = await gws.getCalendarAgenda({ days: 1 });
    const second = await gws.getCalendarAgenda({ days: 1 });
    expect(calls).toBe(1);
    expect(second.events[0].summary).toBe(first.events[0].summary);

    const refreshed = await gws.getCalendarAgenda({ days: 1, refresh: true });
    expect(calls).toBe(2);
    expect(refreshed.events[0].summary).toBe("Call #2");
  });

  it("validates and imports Google Desktop client_secret.json safely", () => {
    const valid = JSON.stringify({
      installed: {
        client_id: "123456.apps.googleusercontent.com",
        project_id: "sample-project",
        auth_uri: "https://accounts.google.com/o/oauth2/auth",
        token_uri: "https://oauth2.googleapis.com/token",
        client_secret: "secret-value",
      },
    });
    const res = validateClientSecretJson(valid);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.clientId).toBe("123456.apps.googleusercontent.com");
    }

    expect(validateClientSecretJson("not-json").ok).toBe(false);
    expect(validateClientSecretJson(JSON.stringify({ installed: {} })).ok).toBe(false);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "briefdesk-gws-"));
    try {
      const src = path.join(tmp, "downloaded.json");
      const targetDir = path.join(tmp, "gws-config");
      fs.writeFileSync(src, valid, "utf8");
      const imported = importClientSecret(src, targetDir);
      expect(imported.ok).toBe(true);
      expect(fs.existsSync(path.join(targetDir, "client_secret.json"))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
