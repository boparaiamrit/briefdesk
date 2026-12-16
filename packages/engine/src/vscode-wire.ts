import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface VsCodeAgentsStatus {
  claudeInstalled: boolean;
  claudeCliFound: boolean;
  claudeWired: boolean;
  codexInstalled: boolean;
  codexWired: boolean;
  claudeCommandsDir: string;
  codexSkillsDir: string;
  codexConfigPath: string;
}

export interface WireOptions {
  mcpUrl: string;
  bearerToken: string;
  skillsRoot: string;
  homeDir?: string;
  onLog?: (line: string) => void;
}

export interface WireResult {
  ok: boolean;
  target: "claude" | "codex";
  mcpRegistered: boolean;
  skillsInstalled: string[];
  backupPath?: string;
  error?: string;
}

function copyDirRecursive(src: string, dst: string): number {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dst, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      count += copyDirRecursive(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
      count++;
    }
  }
  return count;
}

function tomlEscapeString(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Surgically inserts or replaces [mcp_servers.briefdesk] and
 * [mcp_servers.briefdesk.http_headers] in Codex's config.toml without touching
 * any unrelated tables, comments, or Windows path keys.
 */
export function upsertCodexMcpToml(
  existingToml: string,
  url: string,
  bearerToken: string,
): string {
  const newline = existingToml.includes("\r\n") ? "\r\n" : "\n";
  const lines = existingToml.split(/\r?\n/);
  const kept: string[] = [];

  let skippingBriefdeskSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    // Matches both [table] and [[array_of_tables]] headers so trailing arrays are never eaten
    const headerMatch = /^\[\[?([^\]]+?)\]\]?\s*(#.*)?$/.exec(trimmed);
    if (headerMatch) {
      const sectionName = headerMatch[1].trim();
      if (
        sectionName === "mcp_servers.briefdesk" ||
        sectionName.startsWith("mcp_servers.briefdesk.")
      ) {
        skippingBriefdeskSection = true;
        continue;
      } else {
        skippingBriefdeskSection = false;
      }
    }
    if (!skippingBriefdeskSection) {
      kept.push(line);
    }
  }

  while (kept.length > 0 && kept[kept.length - 1].trim() === "") {
    kept.pop();
  }

  const block = [
    "[mcp_servers.briefdesk]",
    `url = "${tomlEscapeString(url)}"`,
    "[mcp_servers.briefdesk.http_headers]",
    `Authorization = "Bearer ${tomlEscapeString(bearerToken)}"`,
  ];

  const joined = kept.length > 0 ? `${kept.join(newline)}${newline}${newline}${block.join(newline)}${newline}` : `${block.join(newline)}${newline}`;
  return joined;
}

export function needsWindowsCmdShell(
  binPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "win32" && /\.(cmd|bat)$/i.test(binPath);
}

function findClaudeCliSync(): string | null {
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  if (process.platform === "win32") {
    const localBin = path.join(os.homedir(), ".local", "bin", "claude.exe");
    if (fs.existsSync(localBin)) return localBin;
  }
  const names = process.platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"];
  for (const dir of pathDirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

export function detectVsCodeAgents(homeDir: string = os.homedir()): VsCodeAgentsStatus {
  const claudeDir = path.join(homeDir, ".claude");
  const claudeCommandsDir = path.join(claudeDir, "commands");
  const codexDir = path.join(homeDir, ".codex");
  const codexSkillsDir = path.join(codexDir, "skills");
  const codexConfigPath = path.join(codexDir, "config.toml");

  const claudeInstalled = fs.existsSync(claudeDir);
  const claudeCliFound = Boolean(findClaudeCliSync());
  const claudeHasCommands =
    fs.existsSync(path.join(claudeCommandsDir, "today.md")) &&
    fs.existsSync(path.join(claudeDir, "skills", "briefdesk", "SKILL.md"));

  let claudeHasMcp = false;
  const claudeJsonPath = path.join(homeDir, ".claude.json");
  if (fs.existsSync(claudeJsonPath)) {
    try {
      const raw = fs.readFileSync(claudeJsonPath, "utf8");
      claudeHasMcp = raw.includes('"briefdesk"') && raw.includes("/mcp");
    } catch {
      claudeHasMcp = false;
    }
  }

  const codexInstalled = fs.existsSync(codexDir);
  let codexHasMcp = false;
  if (fs.existsSync(codexConfigPath)) {
    try {
      const raw = fs.readFileSync(codexConfigPath, "utf8");
      codexHasMcp = raw.includes("[mcp_servers.briefdesk]");
    } catch {
      codexHasMcp = false;
    }
  }
  const codexHasSkills =
    fs.existsSync(path.join(codexSkillsDir, "today", "SKILL.md")) &&
    fs.existsSync(path.join(codexSkillsDir, "briefdesk", "SKILL.md"));

  return {
    claudeInstalled,
    claudeCliFound,
    claudeWired: claudeHasCommands && claudeHasMcp,
    codexInstalled,
    codexWired: codexHasMcp && codexHasSkills,
    claudeCommandsDir,
    codexSkillsDir,
    codexConfigPath,
  };
}

export async function wireClaudeCode(opts: WireOptions): Promise<WireResult> {
  const homeDir = opts.homeDir ?? os.homedir();
  const log = opts.onLog ?? (() => {});
  const skillsInstalled: string[] = [];

  try {
    // 1. Install slash commands (/today, /pending, /brief)
    const cmdSrc = path.join(opts.skillsRoot, "commands");
    const cmdDst = path.join(homeDir, ".claude", "commands");
    if (copyDirRecursive(cmdSrc, cmdDst) > 0) {
      skillsInstalled.push("/today", "/pending", "/brief");
    }

    // 2. Install briefdesk skill into ~/.claude/skills/briefdesk and ~/.agents/skills/briefdesk
    const skillSrc = path.join(opts.skillsRoot, "briefdesk");
    copyDirRecursive(skillSrc, path.join(homeDir, ".claude", "skills", "briefdesk"));
    copyDirRecursive(skillSrc, path.join(homeDir, ".agents", "skills", "briefdesk"));
    skillsInstalled.push("briefdesk");

    // 3. Register HTTP MCP via official `claude mcp add` (never hand-edits ~/.claude.json!)
    let mcpRegistered = false;
    const claudeBin = findClaudeCliSync();
    if (claudeBin) {
      if (!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(opts.mcpUrl) || !/^[a-zA-Z0-9._-]+$/.test(opts.bearerToken)) {
        throw new Error("Invalid MCP URL or bearer token format");
      }
      const useShell = needsWindowsCmdShell(claudeBin);
      try {
        await execFileAsync(claudeBin, ["mcp", "remove", "--scope", "user", "briefdesk"], {
          timeout: 10000,
          windowsHide: true,
          shell: useShell,
        });
      } catch {
        // Ignore if briefdesk was not registered previously
      }
      await execFileAsync(
        claudeBin,
        [
          "mcp",
          "add",
          "--scope",
          "user",
          "--transport",
          "http",
          "briefdesk",
          opts.mcpUrl,
          "--header",
          `Authorization: Bearer ${opts.bearerToken}`,
        ],
        {
          timeout: 15000,
          windowsHide: true,
          shell: useShell,
        },
      );
      mcpRegistered = true;
      log(`Wired Claude Code MCP (${opts.mcpUrl}) and commands (/today, /pending, /brief).`);
    } else {
      log("Claude CLI not found on PATH; installed slash commands & skill only.");
    }

    return {
      ok: true,
      target: "claude",
      mcpRegistered,
      skillsInstalled,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`Failed wiring Claude Code: ${message}`);
    return {
      ok: false,
      target: "claude",
      mcpRegistered: false,
      skillsInstalled,
      error: message,
    };
  }
}

export async function wireCodex(opts: WireOptions): Promise<WireResult> {
  const homeDir = opts.homeDir ?? os.homedir();
  const log = opts.onLog ?? (() => {});
  const skillsInstalled: string[] = [];

  try {
    const codexDir = path.join(homeDir, ".codex");
    fs.mkdirSync(codexDir, { recursive: true });
    const configPath = path.join(codexDir, "config.toml");
    const backupPath = path.join(codexDir, "config.toml.briefdesk.bak");

    let existing = "";
    if (fs.existsSync(configPath)) {
      existing = fs.readFileSync(configPath, "utf8");
      fs.copyFileSync(configPath, backupPath);
    }

    const updated = upsertCodexMcpToml(existing, opts.mcpUrl, opts.bearerToken);
    fs.writeFileSync(configPath, updated, "utf8");

    // Install Codex skills
    const codexSkillsDir = path.join(codexDir, "skills");
    const mainSkillSrc = path.join(opts.skillsRoot, "briefdesk");
    copyDirRecursive(mainSkillSrc, path.join(codexSkillsDir, "briefdesk"));
    copyDirRecursive(mainSkillSrc, path.join(homeDir, ".agents", "skills", "briefdesk"));
    skillsInstalled.push("briefdesk");

    for (const cmd of ["today", "pending", "brief"]) {
      const src = path.join(opts.skillsRoot, "codex-skills", cmd);
      if (copyDirRecursive(src, path.join(codexSkillsDir, cmd)) > 0) {
        skillsInstalled.push(`/${cmd}`);
      }
    }

    log(`Wired Codex MCP (${opts.mcpUrl}) and skills (/today, /pending, /brief, briefdesk).`);
    return {
      ok: true,
      target: "codex",
      mcpRegistered: true,
      skillsInstalled,
      backupPath: fs.existsSync(backupPath) ? backupPath : undefined,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`Failed wiring Codex: ${message}`);
    return {
      ok: false,
      target: "codex",
      mcpRegistered: false,
      skillsInstalled,
      error: message,
    };
  }
}

export function exportSkillBundle(
  destDir: string,
  skillsRoot: string,
): { ok: boolean; exportedPath: string; fileCount: number; error?: string } {
  const target =
    destDir && destDir.trim()
      ? path.resolve(destDir)
      : path.join(os.homedir(), "Desktop", "briefdesk-skill-bundle");

  try {
    fs.mkdirSync(target, { recursive: true });
    let fileCount = copyDirRecursive(skillsRoot, path.join(target, "skills"));

    const installScript = path.resolve(skillsRoot, "..", "scripts", "install-skill.ps1");
    if (fs.existsSync(installScript)) {
      fs.copyFileSync(installScript, path.join(target, "install-skill.ps1"));
      fileCount++;
    }

    const bundleReadme = [
      "# BriefDesk Skill Bundle (Claude Code & OpenAI Codex)",
      "",
      "Distributable, PII-free skill pack for BriefDesk (`/today`, `/pending`, `/brief`, and `briefdesk`).",
      "",
      "## Quick Install (Windows PowerShell)",
      "```powershell",
      ".\\install-skill.ps1",
      "```",
      "",
      "Make sure the BriefDesk tray app is running locally (`http://127.0.0.1:4829/mcp`).",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(target, "README.md"), bundleReadme, "utf8");
    fileCount++;

    return { ok: true, exportedPath: target, fileCount };
  } catch (err) {
    return {
      ok: false,
      exportedPath: target,
      fileCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
