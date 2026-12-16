<#
.SYNOPSIS
    Builds a self-contained portable Windows release of BriefDesk (briefdesk.exe + compiled Node 24 engine + skills).
#>
param(
    [string]$Version = "0.1.0",
    [switch]$SkipZip
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

Write-Host "=== 1. Testing & building BriefDesk Node 24 engine ===" -ForegroundColor Cyan
pnpm --filter @briefdesk/engine test
if ($LASTEXITCODE -ne 0) { throw "Engine tests failed" }
pnpm --filter @briefdesk/engine build
if ($LASTEXITCODE -ne 0) { throw "Engine build failed" }

Write-Host "=== 2. Testing & building BriefDesk Rust GPUI desktop app (release) ===" -ForegroundColor Cyan
cargo test
if ($LASTEXITCODE -ne 0) { throw "Rust tests failed" }
cargo build --release
if ($LASTEXITCODE -ne 0) { throw "Cargo release build failed" }

$releaseRoot = Join-Path $repoRoot "release"
$stageDir = Join-Path $releaseRoot "BriefDesk-v$Version-win64"
if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

Write-Host "=== 3. Staging portable bundle -> $stageDir ===" -ForegroundColor Cyan
Copy-Item (Join-Path $repoRoot "target\release\briefdesk.exe") (Join-Path $stageDir "briefdesk.exe")
Copy-Item (Join-Path $repoRoot "README.md") (Join-Path $stageDir "README.md")
Copy-Item (Join-Path $repoRoot "skills") (Join-Path $stageDir "skills") -Recurse
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir "scripts") | Out-Null
Copy-Item (Join-Path $repoRoot "scripts\install-skill.ps1") (Join-Path $stageDir "scripts\install-skill.ps1")

# Deploy flat, symlink-free production engine node_modules so Windows ZIP extracts cleanly anywhere
$engineStage = Join-Path $stageDir "engine"
New-Item -ItemType Directory -Force -Path $engineStage | Out-Null
Copy-Item (Join-Path $repoRoot "packages\engine\dist") (Join-Path $engineStage "dist") -Recurse
Copy-Item (Join-Path $repoRoot "packages\engine\package.json") (Join-Path $engineStage "package.json")
Set-Location $engineStage
npm install --omit=dev --no-audit --no-fund --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw "npm production install failed" }
Set-Location $repoRoot

if (-not $SkipZip) {
    $zipPath = Join-Path $releaseRoot "BriefDesk-v$Version-win64.zip"
    if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
    Compress-Archive -Path "$stageDir\*" -DestinationPath $zipPath -CompressionLevel Optimal
    Write-Host "=== Release ZIP ready: $zipPath ===" -ForegroundColor Green
} else {
    Write-Host "=== Staged release ready: $stageDir ===" -ForegroundColor Green
}
