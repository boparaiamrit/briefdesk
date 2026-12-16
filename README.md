<p align="center">
  <img src="docs/images/cover.png" alt="briefdesk: strictly read-only daily briefings across Google Calendar, Gmail, Google Tasks, and WhatsApp inside VS Code (Claude Code & OpenAI Codex)" width="100%">
</p>

<p align="center">
  <a href="https://github.com/boparaiamrit/briefdesk/releases/latest"><img src="https://img.shields.io/github/v/release/boparaiamrit/briefdesk?color=10b981&label=release" alt="Latest release"></a>
  <a href="https://github.com/boparaiamrit/briefdesk/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/boparaiamrit/briefdesk/ci.yml?branch=main&label=CI" alt="CI"></a>
  <img src="https://img.shields.io/badge/Windows%2010%20%C2%B7%2011-native-0f172a" alt="Windows 10 and 11 native">
  <img src="https://img.shields.io/badge/built%20with-Rust%20%2B%20Node%2024-0f172a?logo=rust" alt="Built with Rust and Node 24">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#google-workspace-onboarding-gws-cli">GWS Onboarding</a> ·
  <a href="#persistent-whatsapp-linked-device">WhatsApp QR</a> ·
  <a href="#vs-code-slash-commands--distributable-skills">VS Code Skills</a> ·
  <a href="#unified-read-only-mcp-tools">MCP Tools</a> ·
  <a href="#privacy--security">Security</a> ·
  <a href="#build-from-source">Build</a>
</p>

---

**briefdesk** is a standalone native **Rust + GPUI** Windows tray application and local **Node 24** MCP bridge that brings your **Google Calendar, Gmail, Google Tasks, and WhatsApp** straight into **VS Code (Claude Code & OpenAI Codex)** via instant slash commands (**`/today`**, **`/pending`**, and **`/brief`**), safe sandboxed WhatsApp file downloads & recall, and **two-step confirmation-gated WhatsApp replies** protected by a human-only **Send Blocklist**.

On machines where the Google Workspace CLI (`gws`) is already authenticated, BriefDesk detects and reuses your session automatically with zero re-login — and for fresh laptops or teammates, it includes a guided 4-step `gws` onboarding wizard plus a persistent **WhatsApp Linked Device** QR/pairing session holder.

No cloud relay servers, no Electron bloat, no Chromium/Puppeteer headless browser, no WhatsApp Desktop UWP scraping — Google Workspace stays **strictly read-only**, and WhatsApp sending is locked behind duplicate-name disambiguation, a permanent Send Blocklist, Block-All-Groups-by-Default, and server-enforced two-step user confirmation.

## Highlights

- **Automatic `gws` CLI Reuse + Guided 4-Step Onboarding Wizard.** Immediately detects an already logged-in `gws` CLI (`~/.config/gws/` + OS keyring) and displays your active account and scopes with zero setup. On new PCs, walks teammates cleanly through installing `@googleworkspace/cli`, importing `client_secret.json` (or running `gws auth setup`), authorizing read-only scopes in the browser, and running a live read probe across Calendar, Gmail, and Tasks.
- **Persistent WhatsApp Linked Device Holder (`@whiskeysockets/baileys` + `node:sqlite`).** Connects as its own official WhatsApp **Linked Device** over pure WebSocket (~50 MB RAM, zero headless browser), renders a razor-sharp **QR code PNG** with symmetric 4-module quiet zone (plus an **8-digit phone pairing code** option), handles Baileys `code=515` post-scan handshake restart silently in `300 ms`, and persists auth credentials plus an FTS5-indexed local SQLite message cache across restarts.
- **Daily Brief Noise Filter (Per-Group Mute).** Mute noisy WhatsApp group chats with one click inside the WhatsApp tab so `/today` and `/pending` stay laser-focused on real people waiting on your reply.
- **Single-Socket Local Daemon Architecture (`127.0.0.1:4829/mcp`).** WhatsApp's Signal multi-device ratchet allows only one live socket per linked device. BriefDesk's native Rust tray app enforces a **Windows Named Mutex** (`Local\BriefDeskSingleInstance`), supervises one local Node 24 engine bound to a **Windows Job Object** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), and lets any number of VS Code, Claude Code, and Codex sessions query the same live cache in `< 150 ms`.
- **Safe WhatsApp File Downloads & Recall (`download_whatsapp_media` + `list_downloaded_files`).** Downloads documents, PDFs, images, voice notes, and videos on demand into `%LOCALAPPDATA%\BriefDesk\downloads\<chat>\` with strict path-traversal protection, 50 MB size cap, automatic `.download` quarantine for executable extensions, SHA-256 hashing, and SQLite indexing so Claude/Codex can recall files later.
- **Guarded Two-Step WhatsApp Replies, Duplicate-Name Check & Permanent Send Blocklist.**
  - **Duplicate-Name Disambiguation:** If multiple contacts share a name (e.g. two "Rahul"s), `prepare_whatsapp_send` refuses to guess and returns every candidate (full name, phone/JID, DM vs Group, last message preview) so Claude asks you which person you meant.
  - **Server-Enforced Two-Step Confirmation:** `prepare_whatsapp_send` creates a single-use 5-minute draft (`draft_id` + `confirmation_code`) and stops so Claude asks you explicitly before calling `confirm_whatsapp_send` (`user_confirmed: true`).
  - **Block ALL Groups by Default + Human-Only Send Blocklist:** Sending to WhatsApp groups is blocked by default until you explicitly opt in a specific group in BriefDesk's desktop UI, and any person or group on your Send Blocklist can never be messaged via MCP (Claude has zero tool to unblock anyone). Every send attempt is logged to a local audit trail.
- **Strictly Read-Only Google Workspace (`gws` CLI).** Hard-coded read-only command allow-list in the `gws` adapter (shell-free `execFile` invoking native `gws.exe`; blocks `+send`, `+reply`, `+insert`, `delete`, `modify`, `trash`).
- **One-Click VS Code Wiring & Distributable Skill Pack.** Registers BriefDesk's Bearer-authenticated Streamable HTTP MCP server into **Claude Code** (`claude mcp add`) and **OpenAI Codex** (surgical `~/.codex/config.toml` update with automatic `config.toml.briefdesk.bak` backup, preserving all existing tables and `[[array]]` sections), installs `/today`, `/pending`, `/brief`, and `briefdesk`, and exports a 100% PII-free `briefdesk-skill-bundle/` folder ready to share with teammates.
- **Graceful Partial Degradation.** If WhatsApp is unlinked or `gws` needs re-auth, unified tools still succeed with live data from the healthy source plus an actionable `source_status` hint.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/overview.png" alt="Overview: live status for Google Workspace, WhatsApp Linked Device, Unified MCP Server, VS Code wiring, and Live Today Brief Preview"><br><sub><b>Overview & Live Brief Preview.</b> At-a-glance health across Google Workspace, WhatsApp, local MCP, and VS Code wiring, plus a live <code>get_today_brief</code> preview right inside the app.</sub></td>
    <td width="50%"><img src="docs/images/gws-wizard.png" alt="Google Workspace Onboarding Wizard: 4-step gws CLI detection, OAuth client import, sign-in, and live read-only access test"><br><sub><b>Google Workspace Onboarding (gws CLI).</b> Auto-reuses existing <code>gws</code> login or guides new users step-by-step through installing <code>gws</code>, importing <code>client_secret.json</code>, and verifying read access.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/whatsapp.png" alt="WhatsApp Linked Device: crisp centered QR code with 4-module white quiet zone and 8-digit phone pairing code option"><br><sub><b>WhatsApp Linked Device.</b> Pixel-exact raster PNG QR code with symmetric quiet zone, 8-digit phone pairing code fallback, live sync stats, and noisy-group mute filter.</sub></td>
    <td width="50%"><img src="docs/images/vscode-skills.png" alt="VS Code MCP and Distributable Skills: one-click Claude Code and Codex wiring, skill bundle export, MCP config copy, and live engine logs"><br><sub><b>VS Code & Distributable Skills.</b> One-click wiring for Claude Code and OpenAI Codex (<code>/today</code>, <code>/pending</code>, <code>/brief</code>), PII-free skill bundle export, and live engine diagnostics.</sub></td>
  </tr>
</table>

## Google Workspace Onboarding (`gws` CLI)

BriefDesk wraps the official Google Workspace CLI (`@googleworkspace/cli`) directly via its native `gws.exe` binary (shell-free `execFile`, zero quoting edge cases):

1. **Already signed in?** BriefDesk runs `gws auth status` on boot and immediately activates Calendar, Gmail, and Tasks with zero re-login.
2. **Fresh machine or teammate?** Open the **Google Workspace** tab and follow the 4 live steps:
   - **Step 1:** Click **Install `gws` CLI** (`npm install -g @googleworkspace/cli`).
   - **Step 2:** Click **Open Google Cloud Console** to download a Desktop OAuth JSON (or use `gws auth setup` if `gcloud` is installed), then click **Import `client_secret.json`** — BriefDesk validates and saves it straight to `~/.config/gws/client_secret.json`.
   - **Step 3:** Click **Authorize with Google** (`gws auth login` with strictly read-only scopes).
   - **Step 4:** Click **Run Live Read Test** to confirm live Calendar, Gmail, and Tasks responses.

## Persistent WhatsApp Linked Device

Rather than scraping or decrypting WhatsApp Desktop's sandboxed UWP storage (which breaks Signal multi-device ratchets), BriefDesk connects cleanly as its own official **Linked Device**:

1. Open the **WhatsApp** tab in BriefDesk.
2. Scan the centered **QR code** from your phone (`WhatsApp → Settings → Linked Devices → Link a Device`), or enter your phone number with country code to link with an **8-digit pairing code**.
3. BriefDesk completes the encrypted handshake, persists multi-device auth state in `%LOCALAPPDATA%\BriefDesk\wa-auth\`, and caches chats, contacts, and text/media placeholders (`[Image]`, `[Voice note 0:18]`, `[Document: report.pdf]`) in `%LOCALAPPDATA%\BriefDesk\store.sqlite` (using Node 24's built-in `node:sqlite` + FTS5).
4. Toggle **Muted in Brief** on noisy groups anytime, or click **Unlink & Wipe** to log out the linked device and erase all cached local messages.

## VS Code Slash Commands & Distributable Skills

Click **Wire Both (Claude Code + Codex)** on the **VS Code & Skills** tab, reload VS Code, and use:

| Command | What it answers |
| --- | --- |
| **`/today`** | *"How does my day look?"* — Chronological Calendar schedule, priority unread emails, unread WhatsApp DMs & unmuted groups, and due Google Tasks. |
| **`/pending`** | *"Any pending notifications?"* — Actionable triage ranked by wait time (`25m ago`, `3h ago`) across waiting WhatsApp DMs, direct emails, and overdue tasks. |
| **`/brief`** | *"Prep me for my day & next call"* — Top 3 priorities right now, next-meeting prep (attendees, Meet link, related context), full schedule, and inbox triage. |
| **Natural language (`briefdesk` skill)** | *"Did anyone ping me on WhatsApp about the deploy?"*, *"Find that invoice email from last week"*, *"Read my latest chat with Alex"*. |

Want to share just the skill pack with teammates? Click **Export Skill Bundle...** or run `.\scripts\install-skill.ps1`.

## Unified MCP Tools (15 Tools)

All 15 tools (8 read-only Workspace/WhatsApp tools + 7 guarded WhatsApp contact, blocklist, safe-download, and confirmation-gated send tools) are exposed over Streamable HTTP at `http://127.0.0.1:4829/mcp` (plus a lightweight stdio proxy shim `packages/engine/dist/mcp-stdio.js` for stdio-only MCP clients):

| Tool | Purpose |
| --- | --- |
| `get_today_brief` | Parallel read of today's Calendar + next-meeting prep, priority unread Gmail, open Tasks, and unread WhatsApp DMs & active groups |
| `get_pending_notifications` | Actionable waiting inbox (promotions & muted groups excluded by default) with wait-age minutes |
| `list_calendar_events` | Upcoming events across calendars for `1–14` days, with optional `include_meeting_prep: true` |
| `list_unread_emails` | Unread Gmail triage (`sender`, `subject`, `date`, `labels`, `id`) |
| `read_email` | Plain-text body & headers for a single `message_id` (`body_text` + HTML fallback, capped cleanly for LLM context) |
| `list_whatsapp_unread` | Unread WhatsApp chats separated into Direct Messages vs Groups with recent messages |
| `read_whatsapp_chat` | Recent message history for a contact or group by partial name or full JID (includes message IDs and attachment metadata) |
| `search_workspace` | Unified read-only search across Gmail, local WhatsApp FTS5 cache, and upcoming Calendar |
| `search_whatsapp_contacts` | Search all matching WhatsApp people & groups with disambiguation details and send-policy status |
| `get_whatsapp_group_info` | Read group subject, member count, description, and whether sending is allowed or blocked |
| `list_send_blocklist` | Read-only view of all blocked people/groups and the Block-All-Groups-by-Default toggle (human-only edits in GUI) |
| `download_whatsapp_media` | Download an attachment (`message_id`) into `%LOCALAPPDATA%\BriefDesk\downloads\` (sanitized, 50 MB cap, `.download` quarantine on executables) |
| `list_downloaded_files` | Recall previously downloaded WhatsApp files by filename, chat name, or recency |
| `prepare_whatsapp_send` | **Step 1 of 2:** Disambiguates duplicate names, enforces Send Blocklist & group default block, returns a single-use 5-minute draft for user confirmation |
| `confirm_whatsapp_send` | **Step 2 of 2:** Sends the approved draft only when `user_confirmed: true` + matching `draft_id` & `confirmation_code`, re-checking blocklist + audit log |

## Install

Download from the [latest release](https://github.com/boparaiamrit/briefdesk/releases/latest) (requires [Node.js 24+](https://nodejs.org/) for built-in `node:sqlite`):

| System | Installer (recommended — starts at login) | Or portable archive |
| --- | --- | --- |
| Windows 10 & 11 (x64) | `briefdesk-v<version>-windows-x64-setup.exe` | `BriefDesk-v<version>-win64.zip` |

The installer installs cleanly per-user into `%LOCALAPPDATA%\BriefDesk\bin` with **zero admin / UAC prompt**, enables **Start at Windows Login (`--background`)** by default, adds a Start Menu shortcut, and preserves your WhatsApp session, downloads, and auth token across upgrades.

## Quick start

1. Run **`briefdesk.exe`** — it starts in the system tray (closing the window minimizes to tray; right-click the tray icon to enable **Start at Windows Login** or **Quit BriefDesk**).
2. Confirm **Google Workspace** is green (auto-reused if `gws` is already logged in, or complete the 4-step wizard).
3. Open **WhatsApp** and scan the QR code once from your phone.
4. Open **VS Code & Skills** and click **Wire Both (Claude Code + Codex)**.
5. Reload VS Code and type **`/today`**, **`/pending`**, or **`/brief`**.

## Privacy & Security

- **Localhost-only (`127.0.0.1:4829`):** Never exposed to LAN or public interfaces.
- **Per-install 256-bit Bearer token:** Generated once at `%LOCALAPPDATA%\BriefDesk\auth-token` and verified with constant-time `crypto.timingSafeEqual` on every `/mcp` and `/api/*` request.
- **Strict read-only enforcement:** Zero write/send/reply/delete endpoints exist in either the `gws` adapter or Baileys session holder; `markOnlineOnConnect: false` ensures your phone push notifications and read receipts remain untouched.
- **100% local state:** Auth tokens, WhatsApp session (`wa-auth/`), and SQLite cache (`store.sqlite`) stay strictly inside `%LOCALAPPDATA%\BriefDesk\`. Click **Unlink & Wipe** anytime to log out and delete all local WhatsApp data.

## Build from source

Requires **Node.js 24+**, **pnpm 11**, and **Rust (edition 2024)**:

```powershell
pnpm install
pnpm test
pnpm build

cargo test
cargo build --release
```

Build a standalone portable Windows ZIP:

```powershell
.\scripts\build-release.ps1 -Version 0.1.2
# Output: release\BriefDesk-v0.1.2-win64.zip
```

## Layout

```text
apps/desktop/
  build.rs           embeds assets/briefdesk.ico as Windows icon resource 1 (winresource)
  src/
    main.rs          single-instance Named Mutex, GPUI Kit app, close-to-tray & --demo-state
    views.rs         Overview, 4-step GWS Onboarding Wizard, WhatsApp QR/Mute & VS Code Wiring
    qr_view.rs       pixel-exact cached PNG QR generator with symmetric 4-module white quiet zone
    engine.rs        Node 24 child supervisor + Windows Job Object cleanup + Bearer HTTP client
    tray.rs          4-state procedural 32x32 RGBA system tray icon & login autostart menu
    config.rs        desktop prefs, Named Mutex guard, DPI awareness & HKCU Run autostart
    ui.rs            slate-emerald design tokens & verified gpui-kit-assets icon registry
packages/engine/
  src/
    index.ts         supervised daemon entrypoint
    server.ts        Bearer-authenticated Streamable HTTP /mcp + /api/* control & SSE server
    mcp.ts           8 strictly read-only MCP tool definitions with Zod schemas
    mcp-stdio.ts     lightweight stdio-to-HTTP MCP proxy shim
    brief.ts         parallel aggregator with graceful partial-outage degradation
    gws.ts           native gws.exe resolver, read-only command allow-list & TTL cache
    gws-onboarding.ts prereq checker, npm gws installer, client_secret.json validator/importer
    whatsapp.ts      passive Baileys v7 Linked Device holder, 515 fast-handshake & pairing code
    store.ts         Node 24 built-in node:sqlite + FTS5 message store & group mute filter
    vscode-wire.ts   Claude Code CLI + surgical Codex config.toml updater & skill exporter
skills/
  briefdesk/         distributable cross-agent SKILL.md
  commands/          Claude Code slash commands (/today, /pending, /brief)
  codex-skills/      Codex slash-invocable skills (today, pending, brief)
assets/
  briefdesk.{svg,png,ico}  vector logo, 512px PNG & 7-size Windows ICO icon
```

## License

[MIT](LICENSE) © Amritpal Singh
