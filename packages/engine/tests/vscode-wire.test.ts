import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  exportSkillBundle,
  needsWindowsCmdShell,
  upsertCodexMcpToml,
  wireCodex,
} from "../src/vscode-wire.js";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "briefdesk-wire-"));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("VS Code & Codex wirer + zero-PII skill bundle", () => {
  it("surgically upserts [mcp_servers.briefdesk] in Codex config.toml while preserving sibling tables and comments", () => {
    const original = [
      '# Top-level comment',
      'model = "gpt-6.3-astra"',
      '',
      '[mcp_servers.hf-brain]',
      'url = "https://example.internal/mcp"',
      '[mcp_servers.hf-brain.http_headers]',
      'Authorization = "Bearer keep-me-intact"',
      '',
      '[projects."D:\\\\Projects"]',
      'trust_level = "trusted"',
      '',
    ].join("\n");

    const once = upsertCodexMcpToml(original, "http://127.0.0.1:4829/mcp", "tok-first");
    expect(once).toContain('# Top-level comment');
    expect(once).toContain('Authorization = "Bearer keep-me-intact"');
    expect(once).toContain('[projects."D:\\\\Projects"]');
    expect(once).toContain('[mcp_servers.briefdesk]');
    expect(once).toContain('url = "http://127.0.0.1:4829/mcp"');
    expect(once).toContain('[mcp_servers.briefdesk.http_headers]');
    expect(once).toContain('Authorization = "Bearer tok-first"');

    // Idempotent update with rotated token — zero duplicate table headers
    const twice = upsertCodexMcpToml(once, "http://127.0.0.1:4829/mcp", "tok-second");
    expect(twice).not.toContain("tok-first");
    expect(twice).toContain('Authorization = "Bearer tok-second"');
    expect(twice.match(/\[mcp_servers\.briefdesk\]/g)).toHaveLength(1);
    expect(twice.match(/\[mcp_servers\.briefdesk\.http_headers\]/g)).toHaveLength(1);
    expect(twice).toContain('Authorization = "Bearer keep-me-intact"');

    // Review Focus #3: Must preserve trailing [[array_of_tables]] after [mcp_servers.briefdesk]
    const withTrailingArray = `${twice}\n[[skills]]\nname = "custom-skill"\npath = "C:\\\\skills"\n`;
    const thrice = upsertCodexMcpToml(withTrailingArray, "http://127.0.0.1:4829/mcp", "tok-third");
    expect(thrice).toContain('[[skills]]');
    expect(thrice).toContain('name = "custom-skill"');
    expect(thrice).toContain('Authorization = "Bearer tok-third"');
  });

  it("detects .cmd/.bat shims that require shell execution on Windows", () => {
    expect(needsWindowsCmdShell("C:\\Users\\demo\\AppData\\Roaming\\npm\\claude.cmd", "win32")).toBe(true);
    expect(needsWindowsCmdShell("C:\\Program Files\\WinGet\\Links\\claude.exe", "win32")).toBe(false);
    expect(needsWindowsCmdShell("/usr/local/bin/claude", "linux")).toBe(false);
  });

  it("wires Codex into a sandbox home with config backup and installs all skills", async () => {
    const fakeHome = makeTmp();
    const codexDir = path.join(fakeHome, ".codex");
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(path.join(codexDir, "config.toml"), 'model = "demo"\n', "utf8");

    const here = path.dirname(fileURLToPath(import.meta.url));
    const skillsRoot = path.resolve(here, "..", "..", "..", "skills");

    const res = await wireCodex({
      mcpUrl: "http://127.0.0.1:4829/mcp",
      bearerToken: "abc123",
      skillsRoot,
      homeDir: fakeHome,
    });

    expect(res.ok).toBe(true);
    expect(fs.existsSync(path.join(codexDir, "config.toml.briefdesk.bak"))).toBe(true);
    const updatedToml = fs.readFileSync(path.join(codexDir, "config.toml"), "utf8");
    expect(updatedToml).toContain('[mcp_servers.briefdesk]');
    expect(fs.existsSync(path.join(codexDir, "skills", "today", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(codexDir, "skills", "pending", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(codexDir, "skills", "brief", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(codexDir, "skills", "briefdesk", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(fakeHome, ".agents", "skills", "briefdesk", "SKILL.md"))).toBe(true);
  });

  it("exports a clean, 100% PII-free distributable skill bundle", () => {
    const dest = path.join(makeTmp(), "briefdesk-skill-pack");
    const here = path.dirname(fileURLToPath(import.meta.url));
    const skillsRoot = path.resolve(here, "..", "..", "..", "skills");

    const exported = exportSkillBundle(dest, skillsRoot);
    expect(exported.ok).toBe(true);
    expect(exported.fileCount).toBeGreaterThanOrEqual(7);

    const piiPatterns = [
      /[a-z0-9._%+-]+@(?!example\.com)[a-z0-9.-]+\.[a-z]{2,}/i,
      /Bearer\s+[0-9a-f]{32,}/i,
      /GOCSPX-[a-zA-Z0-9_-]+/,
      /\+\d{10,15}/,
    ];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else {
          const text = fs.readFileSync(full, "utf8");
          for (const rx of piiPatterns) {
            expect(text, `PII leak in ${full}`).not.toMatch(rx);
          }
        }
      }
    };
    walk(dest);
  });
});
