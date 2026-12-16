# BriefDesk — Design Specification

**Date:** 2026-12-16
**Status:** Draft — Pending User Approval
**Workspace:** `D:\Projects\briefdesk`
**Architecture:** Approach A — Native Rust GPUI Tray App (`gpui-kit`) + Node 24 Baileys & Unified MCP Sidecar + Claude Code / Codex Skill

---

## 1. Problem & Goals

Checking your day currently means juggling Gmail, Google Calendar, Google Tasks, and WhatsApp across separate apps — even when you spend most of your day inside **VS Code** using **Claude Code** or **OpenAI Codex**. Meanwhile, setting up the Google Workspace CLI (`gws`) on a new laptop requires several manual Google Cloud Console / OAuth steps, and personal WhatsApp has no official read-only MCP bridge.

**BriefDesk** solves both in one standalone, local-first Windows desktop tray application:

1. **Zero-friction Google Workspace (`gws`) onboarding & reuse:**
   - Immediately detects and reuses an already authenticated `gws` CLI login (zero re-auth required on machines like yours where `gws` is already logged in).
   - Provides a guided, interactive 4-step onboarding wizard for new machines or teammates (install `gws`, configure/import Google Cloud OAuth credentials, sign in via `gws auth login`, and verify read access).
2. **Persistent WhatsApp Linked Device session holder:**
   - Connects as its own official WhatsApp **Linked Device** over WebSocket (`@whiskeysockets/baileys` — no Chromium/Puppeteer, never touches or decrypts WhatsApp Desktop UWP storage).
   - Built-in crisp **QR code** and **8-digit phone pairing code** linker; persists credentials and caches chats/messages/unread counts in a local SQLite database so you scan once and stay connected across restarts.
3. **Strictly Read-Only Unified MCP Server:**
   - Exposes fast, structured, **read-only** MCP tools combining Google Workspace + WhatsApp over localhost (`http://127.0.0.1:4829/mcp`), plus a lightweight stdio bridge for stdio-only clients.
   - Zero write/send/delete capability — eliminating any risk of accidental replies, emails, or calendar edits.
4. **Distributable VS Code Skill & Slash Commands (Claude Code + Codex):**
   - Ships a clean, shareable skill bundle with `/today`, `/pending`, and `/brief` slash commands plus natural-language auto-triggering, wired into both Claude Code (`~/.claude`) and Codex (`~/.codex`) in one click.

---

## 2. System Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    VS Code (Claude Code & OpenAI Codex)                 │
│   Slash commands: /today, /pending, /brief  +  briefdesk skill          │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ MCP over Streamable HTTP (Bearer token)
                                │ (or mcp-stdio shim -> localhost HTTP)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  BriefDesk Desktop Tray App (briefdesk.exe — Rust + GPUI + tray-icon)   │
│  • Lives in Windows system tray (close minimizes to tray, auto-start)   │
│  • Spawns & supervises briefdesk-engine child process                   │
│  • 4 UI Tabs: Overview | GWS Wizard | WhatsApp QR | VS Code & Skills    │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ Authenticated Local Control API + SSE
                                │ http://127.0.0.1:4829/api/*
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│        BriefDesk Engine (packages/engine — Node 24 TypeScript)          │
│  ┌──────────────────────┐ ┌─────────────────────┐ ┌──────────────────┐  │
│  │ Unified MCP Server   │ │ GWS Read-Only       │ │ WhatsApp Baileys │  │
│  │ (/mcp StreamableHTTP)│ │ Adapter (`gws` CLI) │ │ Linked Device    │  │
│  │ 8 read-only tools    │ │ + 45–60s TTL cache  │ │ + node:sqlite DB │  │
│  └──────────────────────┘ └──────────┬──────────┘ └────────┬─────────┘  │
└──────────────────────────────────────┼─────────────────────┼────────────┘
                                       │                     │
                                       ▼                     ▼
                         Existing `gws` CLI           WhatsApp Servers
                         (~/.config/gws/ +            (Multi-Device WS)
                          OS Keyring)                 Local auth + SQLite
                                                      (%LOCALAPPDATA%\BriefDesk)
```

### Why a Single Supervised Daemon?
WhatsApp's multi-device Signal protocol allows only **one live socket per linked device**. If VS Code spawned a new MCP process per chat tab, multiple sockets would kick each other offline. By keeping a single `briefdesk-engine` process owned by the tray app (`briefdesk.exe`):
- WhatsApp stays connected continuously in the background with real-time unread tracking.
- Any number of VS Code windows, Claude Code sessions, and Codex chats hit the same live `127.0.0.1:4829/mcp` server in `<150 ms` with zero socket conflicts.

---

## 3. Security, Privacy & Read-Only Guarantees

1. **Strict Read-Only Enforcement (Defense in Depth):**
   - **GWS Adapter:** Uses a hard-coded command allow-list (`auth status`, `calendar +agenda`, `gmail +triage`, `gmail +read`, `gmail users messages list`, `tasks tasklists list`, `tasks tasks list`, `workflow +standup-report`, `workflow +meeting-prep`). Executed via `execFile` with explicit argument arrays (no shell interpolation). Never invokes `+send`, `+reply`, `+insert`, `delete`, or `modify`.
   - **WhatsApp Adapter:** Never calls `sendMessage`, `chatModify`, `readMessages` (does not mark your phone messages as read behind your back!), or `groupUpdate`. Passive sync only.
2. **Localhost Isolation & Per-Install Bearer Token:**
   - Daemon binds strictly to `127.0.0.1` (default port `4829`, configurable).
   - Generates a 256-bit random token on first boot stored at `%LOCALAPPDATA%\BriefDesk\auth-token` (restricted to current Windows user). Every `/mcp` and `/api/*` request requires `Authorization: Bearer <token>`.
3. **100% Local Data, Zero PII in Repo:**
   - All runtime state lives under `%LOCALAPPDATA%\BriefDesk\` (`auth-token`, `config.json`, `wa-auth/`, `store.sqlite`, `logs/`).
   - No personal email addresses, phone numbers, or GCP project IDs are ever hardcoded in source code, skills, or installers.
   - **Unlink & Wipe** button calls `sock.logout()`, deletes `wa-auth/` and `store.sqlite`, and resets WhatsApp state cleanly.
4. **No Media Bloat:**
   - WhatsApp sync stores text captions and compact placeholders (`[Image]`, `[Voice note 0:18]`, `[Document: invoice.pdf]`) — never downloads bulk media attachments.

---

## 4. Component 1: Native Rust GPUI Tray App (`apps/desktop/`)

Built with Rust 2024, `gpui-kit 0.10.0`, `tray-icon 0.26.1`, and `qrcode` — matching the crisp, lightweight native feel of WinGlide and PhraseBar.

### Window & Lifecycle Behavior
- **Single-instance guard:** Named Windows mutex; relaunching focuses the existing window.
- **Close to tray:** Clicking window `×` hides the window to the system tray (never kills the WhatsApp/MCP daemon). Tray menu provides `Open BriefDesk`, `Refresh Status`, `Start at Windows Login`, and `Quit BriefDesk` (cleanly terminates the child `briefdesk-engine` process).
- **Engine supervision:** Spawns `briefdesk-engine`, monitors `/api/health`, auto-restarts on unexpected crash with backoff, and streams real-time state updates over SSE (`/api/events`).

### 4 Clean Navigation Views

1. **Overview**
   - Live status cards for **Google Workspace (`gws`)**, **WhatsApp Linked Device**, **MCP Server (`127.0.0.1:4829`)**, and **VS Code Wiring (Claude Code & Codex)**.
   - **"Preview Today's Brief"** action that invokes `get_today_brief` live and displays a clean summary card (meeting count, unread priority emails, unread WhatsApp count, open tasks) so the user can verify everything works before switching to VS Code.

2. **Google Workspace (Guided Onboarding Wizard)**
   - **Auto-detect fast path:** Runs `gws auth status` on startup. If `gws` is already installed and `token_valid: true` (as on your PC), steps 1–3 automatically light up green showing the signed-in email and active scopes (`Calendar`, `Gmail`, `Tasks`, `Drive`) with zero action needed.
   - **Guided 4-step wizard for fresh PCs / teammates:**
     - **Step 1 — Install `gws` CLI:** Detects Node.js and `gws`. If missing, one-click **"Install `@googleworkspace/cli`"** runs `npm install -g @googleworkspace/cli` with live terminal log output.
     - **Step 2 — Google Cloud OAuth Client:** Checks `~/.config/gws/client_secret.json`. If missing, offers two clear paths:
       - *Path A (Fast, requires `gcloud`):* One-click **"Run `gws auth setup`"** in an interactive terminal.
       - *Path B (Manual, no `gcloud` needed):* Concise 4-bullet visual guide with direct links to Google Cloud Console (enable Gmail/Calendar/Tasks APIs, create Desktop OAuth Client, add yourself as test user, download JSON) + **"Import `client_secret.json`"** file picker that validates and copies the file to `~/.config/gws/client_secret.json`.
     - **Step 3 — Sign In & Authorize:** One-click **"Authorize with Google"** launches `gws auth login` (opens browser OAuth consent), polls `gws auth status` until green, and offers **"Re-authorize / Switch Account"**.
     - **Step 4 — Verify Read Access:** Runs live read-only probes (`calendar +agenda`, `gmail +triage`, `tasks tasklists list`) and displays clear pass/fail badges.

3. **WhatsApp Linked Device**
   - **Disconnected state:** Clean dual-mode linker:
     - **QR Code tab (default):** Renders the live Baileys QR matrix directly onto a crisp high-contrast native GPUI canvas (auto-refreshes before expiry with countdown bar) + concise instructions (`WhatsApp → Settings → Linked Devices → Link a Device`).
     - **Phone Pairing Code tab:** Enter phone number with country code → displays a large copyable 8-digit pairing code (`XXXX-XXXX`) for linking without a camera.
   - **Connected state:** Shows linked device name/number, live uptime, sync counters (chats, messages cached, unread chats), a **Brief Noise Filter** list allowing 1-click mute/unmute of noisy group chats (excluded from `/today` and `/pending`), and **Reconnect** / **Unlink & Wipe Session** controls.

4. **VS Code & Skills**
   - Detects installed VS Code coding agents (`Claude Code` at `~/.claude` and `Codex` at `~/.codex`).
   - **One-Click Wire Claude Code:** Runs `claude mcp add --scope user --transport http briefdesk http://127.0.0.1:4829/mcp --header "Authorization: Bearer <token>"` (preserving `~/.claude.json` cleanly!) and installs `~/.claude/commands/{today,pending,brief}.md` + `~/.claude/skills/briefdesk/SKILL.md`.
   - **One-Click Wire Codex:** Safely creates a timestamped backup of `~/.codex/config.toml`, surgically upserts only `[mcp_servers.briefdesk]` and `[mcp_servers.briefdesk.http_headers]` (preserving all existing settings), and installs `~/.codex/skills/{today,pending,brief,briefdesk}/SKILL.md` (plus `~/.agents/skills/briefdesk/SKILL.md`).
   - **Export Distributable Skill Bundle:** Exports a clean, PII-free `briefdesk-skill/` folder ready to share with teammates or publish to GitHub, plus a **"Copy Raw MCP Config"** button and live diagnostic log viewer.

---

## 5. Component 2: Node 24 Engine & Unified MCP Server (`packages/engine/`)

Built with TypeScript on Node 24 (`node:sqlite` built-in — zero native C++ `node-gyp` dependencies), `@whiskeysockets/baileys`, `@modelcontextprotocol/sdk`, and `zod`.

### Local SQLite Schema (`%LOCALAPPDATA%\BriefDesk\store.sqlite`)
- `chats(jid PRIMARY KEY, name, is_group, unread_count, muted_in_brief, last_message_ts, updated_at)`
- `messages(id, chat_jid, sender_jid, sender_name, body, msg_type, from_me, ts, is_unread, PRIMARY KEY(chat_jid, id))` + FTS5 index `messages_fts(body, sender_name)` for fast full-text search
- `contacts(jid PRIMARY KEY, name, notify, phone)`
- `sync_meta(key PRIMARY KEY, value)`

### Unified Read-Only MCP Tools (8 Tools)

| Tool | Purpose | Key Parameters |
|---|---|---|
| `get_today_brief` | Single fast call combining today's Calendar events, priority unread Gmail, due Tasks, and unread WhatsApp DMs/active groups | `timezone?`, `refresh?`, `include_muted_groups?` |
| `get_pending_notifications` | Actionable triage: unread/unanswered emails (noise filtered), unread WhatsApp DMs & @mentions with wait age, overdue/due-today Tasks | `hours_back?` (default `48`), `include_promotions?`, `refresh?` |
| `list_calendar_events` | Upcoming events across calendars + next-meeting prep summary | `days?` (default `1`, max `14`), `include_meeting_prep?` |
| `list_unread_emails` | Unread Gmail inbox summary (sender, subject, date, snippet, thread/message ID) | `limit?` (default `20`), `include_promotions?` |
| `read_email` | Read cleaned plain-text body & headers of one Gmail message (length-capped for LLM context) | `message_id` |
| `list_whatsapp_unread` | Unread WhatsApp chats separated into DMs vs Groups, with last messages & mute status | `include_muted?`, `messages_per_chat?` |
| `read_whatsapp_chat` | Read recent message thread by `jid` or contact/group `query` | `chat` (JID or name), `limit?` (default `25`) |
| `search_workspace` | Cross-source read-only search across Gmail, WhatsApp SQLite FTS5, and upcoming Calendar | `query`, `sources?` (`["gmail","whatsapp","calendar"]`), `limit?` |

### Graceful Degradation & Context Budgeting
- Every unified tool runs `gws` and WhatsApp queries in parallel with strict per-source timeouts (8s for `gws`, 1s for local SQLite).
- If one source is unlinked or temporarily offline (e.g., WhatsApp not scanned yet, or `gws` token expired), the tool still succeeds with partial data and returns a clear `source_status` block explaining exactly what needs attention in BriefDesk.
- All responses return compact, pre-cleaned JSON (HTML stripped from emails, long threads truncated cleanly) so slash commands answer in 2–4 seconds without bloating the agent's context window.

---

## 6. Component 3: Distributable Claude Code & Codex Skill (`skills/`)

Designed to be both auto-installed locally by BriefDesk AND cleanly shareable/publishable as a standalone skill pack:

- **`/today`** — *"How does my day look?"* Calls `get_today_brief` and outputs a scannable executive dashboard:
  1. **Schedule** (chronological meetings with time, attendees, and join link status)
  2. **Priority Emails** (sender, subject, 1-line takeaway)
  3. **WhatsApp Unread** (DMs first, then active unmuted groups)
  4. **Tasks Due Today**
- **`/pending`** — *"What needs my attention?"* Calls `get_pending_notifications` and groups pending items into **Needs Reply Soon**, **Waiting / FYIs**, and **Overdue Tasks**, highlighting how long each person has been waiting.
- **`/brief`** — *"Full briefing + next meeting prep"* Calls `get_today_brief`, `get_pending_notifications`, and `list_calendar_events(include_meeting_prep: true)` to produce a prioritized action plan for the day plus talking points/context for your next meeting.
- **`briefdesk` Skill (`SKILL.md`)** — Activates automatically on natural-language questions (*"did anyone message me on WhatsApp about the deploy?"*, *"summarize unread emails from today"*, *"prep me for my next call"*).

---

## 7. Repository & Installer Layout

```text
D:\Projects\briefdesk\
├── Cargo.toml                         # Rust GPUI desktop tray app workspace
├── apps/
│   └── desktop/                       # Rust GPUI app (tray, 4 tabs, QR canvas, GWS wizard, VS Code wirer)
├── packages/
│   └── engine/                        # Node 24 TS daemon (Baileys, SQLite, GWS adapter, HTTP MCP, stdio shim)
├── skills/
│   ├── briefdesk/SKILL.md             # Distributable cross-agent skill (Claude Code + Codex + Agents)
│   ├── commands/                      # Claude Code slash commands (today.md, pending.md, brief.md)
│   └── codex-skills/                  # Codex slash-invocable skills (today, pending, brief)
├── scripts/
│   ├── build-release.ps1              # Builds release binary + bundled engine + portable ZIP / NSIS installer
│   └── install-skill.ps1              # Standalone skill installer for teammates
├── docs/superpowers/specs/
│   └── 2026-12-16-briefdesk-design.md # This specification
└── README.md                          # Clear setup guide, architecture overview & skill publishing docs
```

---

## 8. Verification Plan

1. **Automated Engine Tests (`pnpm test`):**
   - SQLite message ingestion, FTS5 search, unread counting, and group mute filtering.
   - GWS CLI read-only allow-list enforcement (rejects any non-allow-listed/write command) and JSON output parsing.
   - MCP HTTP bearer auth (rejects missing/wrong token with `401`), all 8 tool contracts, graceful partial degradation when WhatsApp or GWS is disconnected, and stdio-to-HTTP proxy round-trip.
2. **Automated Rust Tests (`cargo test`):**
   - GWS status JSON parser (installed/missing/expired/valid cases).
   - QR matrix generation and module bounds.
   - Surgical `~/.codex/config.toml` updater (preserves existing unrelated tables, comments, and MCP servers; idempotent on re-run).
   - Zero-PII check across `skills/` and release bundle.
3. **Live End-to-End Verification on This Machine:**
   - Launch `briefdesk.exe` → confirm Overview auto-detects existing `gws` login (`Calendar`, `Gmail`, `Tasks`) with zero re-login.
   - Confirm WhatsApp QR renders cleanly in the GPUI window and live-test scanning/linking (or pairing code) with your phone.
   - Click **Wire Claude Code & Codex** → verify MCP registration + `/today`, `/pending`, `/brief` files in `~/.claude` and `~/.codex`.
   - Call `get_today_brief` and `get_pending_notifications` live through MCP and confirm real data returns quickly and cleanly.
