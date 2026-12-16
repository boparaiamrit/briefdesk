<#
.SYNOPSIS
    Standalone installer for BriefDesk Claude Code & Codex skills (for teammates / GitHub releases).
.DESCRIPTION
    Installs the BriefDesk skill and /today, /pending, /brief slash commands into:
      - ~/.claude/commands/ and ~/.claude/skills/briefdesk/
      - ~/.codex/skills/{briefdesk,today,pending,brief}/
      - ~/.agents/skills/briefdesk/
    Optionally registers the local BriefDesk MCP server if BriefDesk is already initialized.
#>
param(
    [string]$SkillsRoot = (Join-Path (Split-Path -Parent $PSScriptRoot) "skills"),
    [switch]$SkipMcp
)

$ErrorActionPreference = "Stop"
$homeDir = $env:USERPROFILE
if (-not $homeDir) { $homeDir = $HOME }

if (-not (Test-Path $SkillsRoot)) {
    throw "Skills folder not found at $SkillsRoot"
}

function Copy-DirContents([string]$Src, [string]$Dst) {
    New-Item -ItemType Directory -Force -Path $Dst | Out-Null
    Copy-Item -Path (Join-Path $Src "*") -Destination $Dst -Recurse -Force
}

Write-Host "Installing BriefDesk skills from $SkillsRoot..." -ForegroundColor Cyan

# 1. Claude Code commands & skill
$claudeCmds = Join-Path $homeDir ".claude\commands"
$claudeSkill = Join-Path $homeDir ".claude\skills\briefdesk"
Copy-DirContents (Join-Path $SkillsRoot "commands") $claudeCmds
Copy-DirContents (Join-Path $SkillsRoot "briefdesk") $claudeSkill
Write-Host "  [OK] Claude Code commands (/today, /pending, /brief) & skill -> $claudeCmds" -ForegroundColor Green

# 2. Codex skills
$codexSkills = Join-Path $homeDir ".codex\skills"
Copy-DirContents (Join-Path $SkillsRoot "briefdesk") (Join-Path $codexSkills "briefdesk")
foreach ($cmd in @("today", "pending", "brief")) {
    Copy-DirContents (Join-Path $SkillsRoot "codex-skills\$cmd") (Join-Path $codexSkills $cmd)
}
Write-Host "  [OK] Codex skills (/today, /pending, /brief, briefdesk) -> $codexSkills" -ForegroundColor Green

# 3. Cross-agent standard (~/.agents/skills/briefdesk)
$agentsSkill = Join-Path $homeDir ".agents\skills\briefdesk"
Copy-DirContents (Join-Path $SkillsRoot "briefdesk") $agentsSkill
Write-Host "  [OK] Cross-agent skill -> $agentsSkill" -ForegroundColor Green

if (-not $SkipMcp) {
    $tokenPath = Join-Path $env:LOCALAPPDATA "BriefDesk\auth-token"
    if (Test-Path $tokenPath) {
        $token = (Get-Content $tokenPath -Raw).Trim()
        $mcpUrl = "http://127.0.0.1:4829/mcp"
        if (Get-Command claude -ErrorAction SilentlyContinue) {
            & claude mcp remove --scope user briefdesk 2>$null | Out-Null
            & claude mcp add --scope user --transport http briefdesk $mcpUrl --header "Authorization: Bearer $token"
            Write-Host "  [OK] Registered briefdesk MCP in Claude Code ($mcpUrl)" -ForegroundColor Green
        }
        Write-Host "  Tip: Open BriefDesk -> VS Code & Skills to verify Codex MCP config too." -ForegroundColor Yellow
    } else {
        Write-Host "  Note: Start BriefDesk once to generate your local auth-token, then click Wire in BriefDesk -> VS Code & Skills." -ForegroundColor Yellow
    }
}

Write-Host "`nDone! Restart or reload VS Code to use /today, /pending, and /brief." -ForegroundColor Cyan
