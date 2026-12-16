# BriefDesk

**Your strictly read-only daily briefing hub — bridging Google Workspace (`gws` CLI), WhatsApp Linked Device, and VS Code (Claude Code & OpenAI Codex) in one lightweight native Windows tray app.**

Type `/today`, `/pending`, or `/brief` right inside VS Code and get an instant, unified brief across **Google Calendar, Gmail, Google Tasks, and WhatsApp** — with zero cloud servers, zero browser automation bloat, and zero risk of accidental replies or sent emails.

---

## Key Features

- **Automatic `gws` CLI Reuse + Guided 4-Step Onboarding Wizard**
  - Detects and reuses an already authenticated `gws` CLI session immediately (zero re-login).
  - Guides fresh machines and teammates step-by-step: install `@googleworkspace/cli` → import `client_secret.json` (or run `gws auth setup`) → authorize with Google → verify live read-only access.
- **Persistent WhatsApp Linked Device Session Holder (`@whiskeysockets/baileys`)**
  - Connects as its own official WhatsApp **Linked Device** over pure WebSocket (no Chromium, never scrapes or decrypts WhatsApp Desktop storage).
  - Scan a crisp native **QR code** (or link with an **8-digit phone pairing code**) once — session credentials and searchable message cache (`node:sqlite` + FTS5) persist across restarts.
  - Built-in **Daily Brief Noise Filter** to mute noisy WhatsApp group chats from `/today` and `/pending`.
- **Strictly Read-Only Unified MCP Server (`127.0.0.1:4829/mcp`)**
  - Hard-coded read-only allow-list for `gws` CLI commands and passive-only Baileys listeners (never marks WhatsApp chats as read on your phone; exposes zero send/reply/delete tools).
  - Protected by a per-install 256-bit Bearer token stored locally in `%LOCALAPPDATA%\BriefDesk\auth-token`.
  - Graceful degradation: if one source is temporarily offline, the other still answers cleanly.
- **One-Click VS Code Wiring + Distributable Skill Bundle**
  - Wires **Claude Code** (`~/.claude`) and **OpenAI Codex** (`~/.codex`) in one click (with automatic `config.toml.briefdesk.bak` backup).
  - Ships `/today`, `/pending`, `/brief`, and the auto-triggering `briefdesk` skill, plus an **Export Skill Bundle** button to share cleanly with teammates (100% PII-free).

---

## Architecture

```text
VS Code (Claude Code & OpenAI Codex)
  /today · /pending · /brief · briefdesk skill
        │  Streamable HTTP MCP (Bearer token) or stdio shim
        ▼
BriefDesk Desktop Tray App (briefdesk.exe — Rust + GPUI)
  • Minimizes to tray on close · Single-instance lock · Login autostart
  • Supervises single local Node 24 engine (prevents duplicate WA sockets)
        │  Authenticated Local Control API (127.0.0.1:4829/api/*)
        ▼
BriefDesk Engine (packages/engine — Node 24 TypeScript)
  ├── GWS Read-Only Adapter (native gws.exe + 45-60s TTL cache)
  ├── WhatsApp Linked Device Holder (@whiskeysockets/baileys + node:sqlite FTS5)
  └── Unified Read-Only MCP Server (8 tools)
```

---

## MCP Tools (Strictly Read-Only)

| Tool | Description |
|---|---|
| `get_today_brief` | Today's Calendar meetings + next-meeting prep, priority unread Gmail, open Tasks, and unread WhatsApp DMs & unmuted groups |
| `get_pending_notifications` | Actionable triage ranked by wait time across WhatsApp DMs, priority unread emails, and open Tasks |
| `list_calendar_events` | Upcoming events for 1–14 days, optionally with next-meeting prep details |
| `list_unread_emails` | Unread Gmail triage (Promotions/Social excluded by default) |
| `read_email` | Plain-text body & headers for a specific Gmail `message_id` |
| `list_whatsapp_unread` | Unread WhatsApp chats separated into Direct Messages vs Groups |
| `read_whatsapp_chat` | Recent message history for a contact or group by name or JID |
| `search_workspace` | Unified read-only search across Gmail, local WhatsApp FTS5 cache, and Calendar |

---

## Quick Start (Development)

### Prerequisites
- **Node.js 24+** (`node:sqlite` built-in) and **pnpm**
- **Rust toolchain** (edition 2024) for the native GPUI tray app
- Optional: existing **`gws` CLI** login (or let BriefDesk's wizard install & authorize it)

### Build & Run
```powershell
pnpm install
pnpm test
pnpm build

cargo test
cargo run --release
```

### Build a Portable Windows Release ZIP
```powershell
.\scripts\build-release.ps1
# Output: release\BriefDesk-v0.1.0-win64.zip
```

### Install Only the Distributable VS Code Skill (for Teammates)
```powershell
.\scripts\install-skill.ps1
```

---

## Privacy & Security

- Binds strictly to `127.0.0.1` (never exposed to LAN/WAN).
- Every `/mcp` and `/api/*` call requires a local 256-bit Bearer token.
- All local state lives under `%LOCALAPPDATA%\BriefDesk\` (`auth-token`, `wa-auth/`, `store.sqlite`, `desktop.json`).
- Click **Unlink & Wipe** in the WhatsApp tab at any time to log out the linked device and erase the local SQLite cache.

## License

MIT
