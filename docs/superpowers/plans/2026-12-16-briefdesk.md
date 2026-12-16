# BriefDesk Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build BriefDesk — an independent native Windows Rust GPUI tray application (`briefdesk.exe`) paired with a Node 24 Baileys + `gws` CLI read-only MCP engine (`packages/engine`) and distributable VS Code skills (`/today`, `/pending`, `/brief`) for Claude Code and OpenAI Codex.

**Architecture:** A single long-lived Node 24 TypeScript daemon (`briefdesk-engine`) runs on `127.0.0.1:4829` with per-install Bearer token auth, holding one persistent WhatsApp Linked Device socket (`@whiskeysockets/baileys` + built-in `node:sqlite`), a strictly read-only `gws` CLI adapter with TTL caching, an 8-tool Streamable HTTP MCP endpoint (`/mcp`), a stdio MCP proxy shim, and a local control/SSE API (`/api/*`). The native Rust GPUI tray app (`apps/desktop`, `gpui-kit 0.10.0`) supervises the engine, minimizes to tray on close, renders the 4-step GWS onboarding wizard, paints the WhatsApp QR/pairing flow natively, and wires Claude Code and Codex in one click.

**Tech Stack:** Rust 2024 (`gpui-kit 0.10.0`, `tray-icon 0.26.1`, `qrcode 0.14`, `reqwest 0.13`, `rfd 0.15`, `windows-sys 0.61`), Node.js v24 (`node:sqlite`, TypeScript 5, `@whiskeysockets/baileys`, `@modelcontextprotocol/sdk`, `zod`, `vitest`), Google Workspace CLI (`gws` v0.22+).

**Spec:** [2026-12-16-briefdesk-design.md](file:///D:/Projects/briefdesk/docs/superpowers/specs/2026-12-16-briefdesk-design.md)

## Global Constraints

- **Strictly read-only:** Zero write/send/reply/modify/delete calls against `gws` or WhatsApp; never invoke `readMessages` on Baileys (never clear unread badges on the user's phone).
- **Zero UWP/browser scraping:** Never inspect or decrypt `5319275A.WhatsAppDesktop` storage; use only official WhatsApp Linked Device QR / 8-digit pairing code auth.
- **Localhost & auth isolation:** Bind exclusively to `127.0.0.1` (default port `4829`), protected by a per-install 256-bit random Bearer token stored in `%LOCALAPPDATA%\BriefDesk\auth-token`.
- **Zero native C++ addons in Node:** Use Node 24 built-in `node:sqlite` (`DatabaseSync`); never depend on `better-sqlite3` or `node-gyp`.
- **Zero PII in repo/skills:** Never hardcode personal emails, phone numbers, JIDs, or GCP project IDs in source, tests, or `skills/`.
- **Single WhatsApp socket:** Exactly one `briefdesk-engine` instance per user session; `briefdesk.exe` enforces single-instance lock and minimizes to tray on close.
- **Verified icons only:** Every `gpui-kit` icon used in Rust UI must exist in `gpui-kit-assets 0.10.0` (verified by automated Rust test).

## Review Focus

1. **`gws.exe` stderr/preamble noise:** `gws.exe` prints `Using keyring backend: keyring` on stderr (and future versions may emit banners); `parseGwsJson` must isolate stdout cleanly and tolerate leading non-JSON lines without failing (pinned in Task 3).
2. **SQLite FTS5 special-character queries:** User searches containing `-`, `:`, `"`, `@`, `*`, or boolean keywords like `OR`/`NOT` crash raw FTS5 `MATCH`; `sanitizeFtsQuery` must quote/escape safely (pinned in Task 2).
3. **Surgical `~/.codex/config.toml` editing:** Existing user config has multiple `[mcp_servers.*]` tables, Windows paths, and comments; updating `[mcp_servers.briefdesk]` must preserve every unrelated table/comment and be idempotent on repeated clicks (pinned in Task 6).
4. **Partial outage graceful degradation:** When WhatsApp is unlinked/offline (or `gws` is logged out), `get_today_brief` and `get_pending_notifications` must still return live data from the working source alongside an actionable `source_status` block (pinned in Task 5).
5. **Single-instance & clean lifecycle:** Closing the GPUI window minimizes to tray without stopping the engine; launching `briefdesk.exe` twice focuses the existing window without spawning a second daemon/socket; quitting from tray kills the child engine cleanly (pinned in Task 7).

---

## File Map

```text
D:\Projects\briefdesk\
├── .gitignore
├── Cargo.toml                                # Rust workspace root
├── package.json / pnpm-workspace.yaml        # Node workspace root
├── packages/engine/
│   ├── package.json / tsconfig.json / vitest.config.ts
│   └── src/
│       ├── config.ts                         # Data dir, config.json, 256-bit auth-token, timingSafeEqual check
│       ├── store.ts                          # node:sqlite DB (chats, messages, messages_fts, contacts, sync_meta)
│       ├── gws.ts                            # Native gws.exe resolver, read-only allow-list, TTL cache, all read queries
│       ├── gws-onboarding.ts                 # Live checks, npm gws installer, client_secret.json importer, login launcher
│       ├── whatsapp.ts                       # Baileys passive Linked Device holder, QR/pairing emitter, reconnect, unlink
│       ├── brief.ts                          # Unified aggregator for get_today_brief, get_pending_notifications, search_workspace
│       ├── mcp.ts                            # MCP Server factory registering all 8 read-only tools + Zod schemas
│       ├── vscode-wire.ts                    # Claude Code CLI + surgical Codex TOML updater + skill installer/exporter
│       ├── server.ts                         # HTTP server on 127.0.0.1:4829 (/mcp, /api/*, /api/events SSE, Bearer middleware)
│       ├── mcp-stdio.ts                      # Lightweight stdio-to-HTTP JSON-RPC proxy shim
│       └── index.ts                          # Daemon entrypoint
├── skills/
│   ├── briefdesk/SKILL.md                    # Auto-triggering cross-agent skill (Claude Code + Codex + Agents)
│   ├── commands/{today,pending,brief}.md     # Claude Code slash commands
│   └── codex-skills/{today,pending,brief}/SKILL.md
├── apps/desktop/
│   ├── Cargo.toml
│   └── src/
│       ├── main.rs                           # GPUI app, single-instance lock, close-to-tray, worker loop
│       ├── config.rs                         # App prefs, Windows Run autostart, data dir resolution
│       ├── engine.rs                         # Engine process supervisor + authenticated HTTP/SSE client
│       ├── tray.rs                           # 32x32 procedural BriefDesk tray icon (4 moods) + tray menu
│       ├── qr_view.rs                        # Native GPUI QR matrix canvas via `qrcode` crate
│       ├── ui.rs                             # Design tokens, badges, cards, verified gpui-kit icons
│       └── views.rs                          # 4 tabs: Overview, GWS Wizard, WhatsApp, VS Code & Skills
├── scripts/
│   ├── build-release.ps1                     # Builds release engine + briefdesk.exe + portable ZIP
│   └── install-skill.ps1                     # Standalone teammate skill installer
└── README.md
```

---

### Task 1: Workspace Bootstrap, Config & Bearer Auth Core

**Files:**
- Create: `D:\Projects\briefdesk\.gitignore`
- Create: `D:\Projects\briefdesk\package.json`
- Create: `D:\Projects\briefdesk\pnpm-workspace.yaml`
- Create: `D:\Projects\briefdesk\packages\engine\package.json`
- Create: `D:\Projects\briefdesk\packages\engine\tsconfig.json`
- Create: `D:\Projects\briefdesk\packages\engine\vitest.config.ts`
- Create: `D:\Projects\briefdesk\packages\engine\src\config.ts`
- Test: `D:\Projects\briefdesk\packages\engine\tests\config.test.ts`

**Interfaces:**
- Produces:
  - `export interface EngineConfig { port: number; host: "127.0.0.1"; dataDir: string; authToken: string; timezone?: string }`
  - `export function resolveDataDir(overrideDir?: string): string`
  - `export function loadOrCreateConfig(overrideDir?: string): EngineConfig`
  - `export function verifyBearerHeader(header: string | undefined, expectedToken: string): boolean`

- [ ] **Step 1: Initialize git repo & pnpm engine workspace**
  Create `.gitignore` (ignoring `node_modules/`, `dist/`, `target/`, `*.sqlite*`, `wa-auth/`, `auth-token`, `release/`), root `package.json`, `pnpm-workspace.yaml`, `packages/engine/package.json` (with `@whiskeysockets/baileys`, `@modelcontextprotocol/sdk`, `zod`, `pino`, `@hapi/boom`, `tsx`, `typescript`, `vitest`, `@types/node`), `tsconfig.json`, `vitest.config.ts`, and run `git init` + `pnpm install`.

- [ ] **Step 2: Write failing tests in `packages/engine/tests/config.test.ts`**
  Assert:
  1. `loadOrCreateConfig(tmpDir)` creates a 64-hex-char (256-bit) `auth-token` file and reuses the exact same token on subsequent calls.
  2. Default `host` is `"127.0.0.1"` and default `port` is `4829`; `config.json` port override is respected.
  3. `verifyBearerHeader("Bearer " + token, token)` returns `true`; missing, malformed, truncated, or mismatched headers return `false`.

- [ ] **Step 3: Run `pnpm --filter @briefdesk/engine test -- tests/config.test.ts` and verify FAIL**

- [ ] **Step 4: Implement `packages/engine/src/config.ts`**
  Use `crypto.randomBytes(32).toString("hex")` and `crypto.timingSafeEqual` (guarding equal byte lengths first).

- [ ] **Step 5: Run tests to verify PASS, then commit**
  Run: `pnpm --filter @briefdesk/engine test -- tests/config.test.ts`
  Commit: `chore: bootstrap briefdesk engine workspace and bearer auth config`

---

### Task 2: Local SQLite WhatsApp Store (`node:sqlite`)

**Files:**
- Create: `D:\Projects\briefdesk\packages\engine\src\store.ts`
- Test: `D:\Projects\briefdesk\packages\engine\tests\store.test.ts`

**Interfaces:**
- Produces:
  - `export interface ChatRecord { jid: string; name: string; isGroup: boolean; unreadCount: number; mutedInBrief: boolean; lastMessageTs: number }`
  - `export interface MessageRecord { id: string; chatJid: string; senderJid: string; senderName: string; body: string; msgType: string; fromMe: boolean; ts: number; isUnread: boolean }`
  - `export function sanitizeFtsQuery(raw: string): string`
  - `export class BriefStore` with methods:
    - `constructor(dbPath: string)` (creates WAL-mode SQLite schema + `messages_fts` FTS5 table)
    - `upsertChat(chat: Partial<ChatRecord> & { jid: string }): void`
    - `upsertMessage(msg: MessageRecord): void`
    - `upsertContact(jid: string, name?: string, notify?: string, phone?: string): void`
    - `resolveDisplayName(jid: string): string`
    - `listChats(limit?: number): ChatRecord[]`
    - `getUnreadChats(opts: { includeMuted?: boolean; messagesPerChat?: number }): Array<{ chat: ChatRecord; recentMessages: MessageRecord[] }>`
    - `readChatMessages(chatQueryOrJid: string, limit?: number): { chat: ChatRecord | null; messages: MessageRecord[] }`
    - `setChatMuted(jid: string, muted: boolean): boolean`
    - `searchMessages(query: string, limit?: number): Array<MessageRecord & { chatName: string; isGroup: boolean }>`
    - `getStats(): { chatCount: number; messageCount: number; unreadChatCount: number; unreadMessageTotal: number }`
    - `wipe(): void` / `close(): void`

- [ ] **Step 1: Write failing tests in `packages/engine/tests/store.test.ts`**
  Assert:
  1. Upserting DM + Group chats separates `isGroup` accurately and orders unread chats by `lastMessageTs DESC`.
  2. `setChatMuted(groupJid, true)` hides that group from `getUnreadChats({ includeMuted: false })` while `includeMuted: true` still includes it.
  3. `readChatMessages("Alice", 10)` resolves by partial case-insensitive chat name as well as exact JID.
  4. **Review Focus #2:** `searchMessages('foo-bar: "deploy" OR (urgent) @bob*')` runs cleanly without throwing SQLite FTS5 syntax error and matches messages containing `deploy` or `foo-bar`.
  5. `wipe()` clears all tables and resets stats to zeros.

- [ ] **Step 2: Run `pnpm --filter @briefdesk/engine test -- tests/store.test.ts` and verify FAIL**

- [ ] **Step 3: Implement `packages/engine/src/store.ts`**
  Use Node 24's `import { DatabaseSync } from "node:sqlite"`. Normalize FTS5 queries by splitting whitespace tokens, stripping quotes/control ops, wrapping each token in `"..."`, and joining with `AND` (falling back to `LIKE` if empty).

- [ ] **Step 4: Run tests to verify PASS, then commit**
  Run: `pnpm --filter @briefdesk/engine test -- tests/store.test.ts`
  Commit: `feat(engine): add node:sqlite WhatsApp store with FTS5 and mute filtering`

---

### Task 3: Strictly Read-Only GWS CLI Adapter & Onboarding Helper

**Files:**
- Create: `D:\Projects\briefdesk\packages\engine\src\gws.ts`
- Create: `D:\Projects\briefdesk\packages\engine\src\gws-onboarding.ts`
- Test: `D:\Projects\briefdesk\packages\engine\tests\gws.test.ts`

**Interfaces:**
- Produces (`gws.ts`):
  - `export function resolveGwsBinary(env?: NodeJS.ProcessEnv): string | null`
  - `export function assertReadOnlyGwsArgs(args: readonly string[]): void`
  - `export function parseGwsJson<T>(stdout: string): T`
  - `export interface GwsAuthStatus { installed: boolean; binaryPath: string | null; authenticated: boolean; tokenValid: boolean; user?: string; projectId?: string; scopes: string[]; clientConfigPath: string; clientConfigExists: boolean; error?: string }`
  - `export class GwsAdapter` with methods:
    - `getAuthStatus(): Promise<GwsAuthStatus>`
    - `getCalendarAgenda(opts?: { days?: number; timezone?: string; refresh?: boolean }): Promise<{ count: number; events: CalendarEvent[]; timeMin?: string; timeMax?: string }>`
    - `getUnreadEmails(opts?: { limit?: number; includePromotions?: boolean; refresh?: boolean }): Promise<{ messages: EmailSummary[]; query: string; resultSizeEstimate: number }>`
    - `readEmail(messageId: string): Promise<EmailDetail>`
    - `getStandupReport(refresh?: boolean): Promise<{ date?: string; meetingCount: number; meetings: CalendarEvent[]; taskCount: number; tasks: TaskItem[] }>`
    - `getMeetingPrep(calendar?: string): Promise<MeetingPrep | null>`
    - `searchEmails(query: string, limit?: number): Promise<EmailSummary[]>`
    - `verifyReadAccess(): Promise<{ calendar: ProbeResult; gmail: ProbeResult; tasks: ProbeResult }>`
- Produces (`gws-onboarding.ts`):
  - `export function validateClientSecretJson(rawJson: string): { ok: true; clientId: string; projectId?: string } | { ok: false; error: string }`
  - `export function importClientSecret(sourcePath: string, targetDir?: string): { ok: true; destPath: string; clientId: string } | { ok: false; error: string }`
  - `export function checkOnboardingPrereqs(): Promise<{ nodeInstalled: boolean; nodeVersion?: string; npmInstalled: boolean; gcloudInstalled: boolean; gwsStatus: GwsAuthStatus }>`
  - `export function installGwsCli(onLog: (line: string) => void): Promise<{ ok: boolean; error?: string }>`
  - `export function launchGwsAuthLogin(onLog: (line: string) => void): Promise<{ ok: boolean; error?: string }>`

- [ ] **Step 1: Write failing tests in `packages/engine/tests/gws.test.ts`**
  Assert:
  1. `assertReadOnlyGwsArgs` accepts `["auth","status"]`, `["calendar","+agenda","--today","--format","json"]`, `["gmail","+triage","--max","10","--format","json"]`, `["gmail","+read","--id","abc","--headers","--format","json"]`, `["workflow","+standup-report","--format","json"]`, `["workflow","+meeting-prep","--format","json"]`, `["tasks","tasklists","list","--format","json"]`, `["tasks","tasks","list","--params","{}","--format","json"]`.
  2. `assertReadOnlyGwsArgs` throws on `["gmail","+send"]`, `["gmail","+reply"]`, `["calendar","+insert"]`, `["drive","files","delete"]`, `["gmail","users","messages","trash"]`.
  3. **Review Focus #1:** `parseGwsJson('Using keyring backend: keyring\n{"count":2,"events":[]}')` cleanly returns `{ count: 2, events: [] }`.
  4. `GwsAdapter` with an injected fake runner caches `getCalendarAgenda` within TTL and bypasses cache when `refresh: true`.
  5. `validateClientSecretJson` accepts valid Google Desktop `installed` OAuth JSON and rejects invalid JSON or missing `client_id`.

- [ ] **Step 2: Run `pnpm --filter @briefdesk/engine test -- tests/gws.test.ts` and verify FAIL**

- [ ] **Step 3: Implement `gws.ts` and `gws-onboarding.ts`**
  Resolve direct native `%APPDATA%\npm\node_modules\@googleworkspace\cli\bin\gws.exe` on Windows so `execFile` runs shell-free; cap `readEmail` body to 8,000 chars for LLM context hygiene.

- [ ] **Step 4: Run tests to verify PASS, then commit**
  Run: `pnpm --filter @briefdesk/engine test -- tests/gws.test.ts`
  Commit: `feat(engine): add strictly read-only gws adapter and onboarding helpers`

---

### Task 4: WhatsApp Linked Device Session Holder (`@whiskeysockets/baileys`)

**Files:**
- Create: `D:\Projects\briefdesk\packages\engine\src\whatsapp.ts`
- Test: `D:\Projects\briefdesk\packages\engine\tests\whatsapp.test.ts`

**Interfaces:**
- Consumes: `BriefStore` from `src/store.ts`
- Produces:
  - `export type WaConnectionState = "disconnected" | "connecting" | "qr_ready" | "pairing_code" | "connected" | "logged_out" | "error"`
  - `export interface WaStatusSnapshot { state: WaConnectionState; qr?: string; qrGeneratedAt?: number; pairingCode?: string; phoneNumber?: string; selfName?: string; selfJid?: string; connectedSince?: number; lastError?: string; stats: { chatCount: number; messageCount: number; unreadChatCount: number; unreadMessageTotal: number } }`
  - `export function normalizeWhatsAppMessage(rawMsg: unknown): { body: string; msgType: string } | null`
  - `export function sanitizePhoneForPairing(input: string): string`
  - `export function isIgnorableJid(jid: string): boolean`
  - `export class WhatsAppHolder extends EventEmitter` with `start()`, `requestPairingCode(phone)`, `reconnect()`, `unlinkAndWipe()`, `stop()`, `getStatus()`.

- [ ] **Step 1: Write failing tests in `packages/engine/tests/whatsapp.test.ts`**
  Assert:
  1. `normalizeWhatsAppMessage` extracts plain text from `conversation`, `extendedTextMessage.text`, `imageMessage` (`[Image]` or `[Image] <caption>`), `audioMessage` (`[Voice note]`), `documentMessage` (`[Document: report.pdf]`), and returns `null` for `protocolMessage` / `reactionMessage` empty noise.
  2. `isIgnorableJid("status@broadcast")` and `isIgnorableJid("123@newsletter")` return `true`; DMs (`@s.whatsapp.net` / `@lid`) and groups (`@g.us`) return `false`.
  3. `sanitizePhoneForPairing("+91 98765-43210")` returns `"919876543210"` and rejects strings with fewer than 8 digits.

- [ ] **Step 2: Run `pnpm --filter @briefdesk/engine test -- tests/whatsapp.test.ts` and verify FAIL**

- [ ] **Step 3: Implement `packages/engine/src/whatsapp.ts`**
  Use `@whiskeysockets/baileys` (`makeWASocket`, `useMultiFileAuthState`, `fetchLatestBaileysVersion`, `DisconnectReason`, `Browsers.windows("BriefDesk")`), silent `pino` logger, `markOnlineOnConnect: false` (never disturbs phone notifications!), `syncFullHistory: false` (recent chats + live messages fast sync), exponential backoff reconnect (except on `DisconnectReason.loggedOut` -> sets `"logged_out"` and waits for user re-scan). Zero write calls anywhere.

- [ ] **Step 4: Run tests to verify PASS, then commit**
  Run: `pnpm --filter @briefdesk/engine test -- tests/whatsapp.test.ts`
  Commit: `feat(engine): add passive read-only Baileys WhatsApp Linked Device holder`

---

### Task 5: Unified Read-Only MCP Server, HTTP Control API & Stdio Shim

**Files:**
- Create: `D:\Projects\briefdesk\packages\engine\src\brief.ts`
- Create: `D:\Projects\briefdesk\packages\engine\src\mcp.ts`
- Create: `D:\Projects\briefdesk\packages\engine\src\server.ts`
- Create: `D:\Projects\briefdesk\packages\engine\src\mcp-stdio.ts`
- Create: `D:\Projects\briefdesk\packages\engine\src\index.ts`
- Test: `D:\Projects\briefdesk\packages\engine\tests\mcp-server.test.ts`

**Interfaces:**
- Consumes: `EngineConfig`, `BriefStore`, `GwsAdapter`, `WhatsAppHolder`, `VsCodeWirer` (Task 6 wired cleanly into `/api/vscode/*`)
- Produces:
  - `export class BriefAggregator` (`getTodayBrief`, `getPendingNotifications`, `searchWorkspace`)
  - `export function createBriefMcpServer(deps: McpDeps): McpServer` (registers all 8 read-only tools: `get_today_brief`, `get_pending_notifications`, `list_calendar_events`, `list_unread_emails`, `read_email`, `list_whatsapp_unread`, `read_whatsapp_chat`, `search_workspace`)
  - `export function startControlAndMcpServer(deps: ServerDeps): Promise<{ url: string; port: number; close: () => Promise<void> }>`
  - `mcp-stdio.ts`: reads newline-delimited JSON-RPC from stdin, forwards to `http://127.0.0.1:<port>/mcp` with Bearer token from `%LOCALAPPDATA%\BriefDesk\auth-token`, writes responses to stdout.

- [ ] **Step 1: Write failing integration tests in `packages/engine/tests/mcp-server.test.ts`**
  Assert:
  1. `POST /mcp` and `GET /api/status` without `Authorization` or with wrong Bearer token return `401 Unauthorized`.
  2. Authenticated MCP `tools/list` returns exactly the 8 read-only tool names and zero write tools.
  3. **Review Focus #4:** When WhatsApp is `"disconnected"` while GWS returns 2 meetings and 1 unread email, `get_today_brief` succeeds with `calendar.events.length === 2`, `emails.messages.length === 1`, `source_status.gws.ok === true`, and `source_status.whatsapp.ok === false` with an actionable hint.
  4. `get_pending_notifications` filters muted WhatsApp groups and includes wait-age minutes.
  5. `read_whatsapp_chat` and `search_workspace` return structured JSON combining GWS + SQLite hits.

- [ ] **Step 2: Run `pnpm --filter @briefdesk/engine test -- tests/mcp-server.test.ts` and verify FAIL**

- [ ] **Step 3: Implement `brief.ts`, `mcp.ts`, `server.ts`, `mcp-stdio.ts`, and `index.ts`**
  Mount `@modelcontextprotocol/sdk/server/streamableHttp.js` (`StreamableHTTPServerTransport` in stateless per-request mode so multiple VS Code windows & Codex/Claude tabs never hit session-ID desync!) at `/mcp`, plus `/api/health`, `/api/status`, `/api/events` (SSE), `/api/brief/preview`, `/api/gws/*`, `/api/whatsapp/*`, and `/api/logs`.

- [ ] **Step 4: Run tests to verify PASS, then commit**
  Run: `pnpm --filter @briefdesk/engine test -- tests/mcp-server.test.ts`
  Commit: `feat(engine): add unified read-only MCP server, control API, and stdio shim`

---

### Task 6: Distributable Skills, Slash Commands & One-Click VS Code Wirer

**Files:**
- Create: `D:\Projects\briefdesk\skills\briefdesk\SKILL.md`
- Create: `D:\Projects\briefdesk\skills\commands\today.md`
- Create: `D:\Projects\briefdesk\skills\commands\pending.md`
- Create: `D:\Projects\briefdesk\skills\commands\brief.md`
- Create: `D:\Projects\briefdesk\skills\codex-skills\today\SKILL.md`
- Create: `D:\Projects\briefdesk\skills\codex-skills\pending\SKILL.md`
- Create: `D:\Projects\briefdesk\skills\codex-skills\brief\SKILL.md`
- Create: `D:\Projects\briefdesk\scripts\install-skill.ps1`
- Create: `D:\Projects\briefdesk\packages\engine\src\vscode-wire.ts`
- Modify: `D:\Projects\briefdesk\packages\engine\src\server.ts` (wire `/api/vscode/status`, `/api/vscode/wire`, `/api/vscode/export`)
- Test: `D:\Projects\briefdesk\packages\engine\tests\vscode-wire.test.ts`

**Interfaces:**
- Produces:
  - `export function upsertCodexMcpToml(existingToml: string, url: string, bearerToken: string): string`
  - `export function detectVsCodeAgents(homeDir?: string): VsCodeAgentsStatus`
  - `export function wireClaudeCode(opts: WireOptions): Promise<WireResult>`
  - `export function wireCodex(opts: WireOptions): Promise<WireResult>`
  - `export function exportSkillBundle(destDir: string, skillsRoot: string): { ok: boolean; exportedPath: string; fileCount: number }`

- [ ] **Step 1: Author PII-free `skills/` files and `scripts/install-skill.ps1`**
  Each command (`/today`, `/pending`, `/brief`) instructs the model to call the exact BriefDesk MCP tools (`get_today_brief`, `get_pending_notifications`, `list_calendar_events`) and output crisp, scannable executive sections (Schedule, Priority Emails, Unread WhatsApp, Due Tasks) with graceful handling if one source is not yet linked.

- [ ] **Step 2: Write failing tests in `packages/engine/tests/vscode-wire.test.ts`**
  Assert:
  1. **Review Focus #3:** `upsertCodexMcpToml` adds `[mcp_servers.briefdesk]` and `[mcp_servers.briefdesk.http_headers]` while preserving all pre-existing `[mcp_servers.hf-brain]`, `[projects."D:\\Projects"]`, comments, and top-level keys byte-for-byte.
  2. Calling `upsertCodexMcpToml` twice with a rotated token updates the existing section cleanly without duplicating headers.
  3. `wireCodex` into a temp home creates a backup file (`config.toml.briefdesk.bak`), updates `config.toml`, and installs `today`, `pending`, `brief`, and `briefdesk` skills.
  4. Zero-PII scan across every file under `skills/` verifies no personal email addresses, phone numbers, OAuth client secrets, or bearer tokens appear.

- [ ] **Step 3: Run `pnpm --filter @briefdesk/engine test -- tests/vscode-wire.test.ts` and verify FAIL**

- [ ] **Step 4: Implement `vscode-wire.ts` and hook `/api/vscode/*` routes in `server.ts`**

- [ ] **Step 5: Run full engine test suite (`pnpm --filter @briefdesk/engine test`) and build (`pnpm --filter @briefdesk/engine build`), then commit**
  Commit: `feat: add distributable Claude Code & Codex skills and one-click VS Code wirer`

---

### Task 7: Native Rust GPUI Desktop Tray App (`apps/desktop/`)

**Files:**
- Create: `D:\Projects\briefdesk\Cargo.toml`
- Create: `D:\Projects\briefdesk\apps\desktop\Cargo.toml`
- Create: `D:\Projects\briefdesk\apps\desktop\src\config.rs`
- Create: `D:\Projects\briefdesk\apps\desktop\src\engine.rs`
- Create: `D:\Projects\briefdesk\apps\desktop\src\tray.rs`
- Create: `D:\Projects\briefdesk\apps\desktop\src\qr_view.rs`
- Create: `D:\Projects\briefdesk\apps\desktop\src\ui.rs`
- Create: `D:\Projects\briefdesk\apps\desktop\src\views.rs`
- Create: `D:\Projects\briefdesk\apps\desktop\src\main.rs`

**Interfaces:**
- Consumes: Authenticated engine endpoints at `http://127.0.0.1:4829/api/*` using token from `%LOCALAPPDATA%\BriefDesk\auth-token`.
- Produces: Native Windows executable `briefdesk.exe` with tray icon, single-instance lock, login autostart toggle, supervised engine lifecycle, and 4 interactive GPUI views (`Overview`, `Google Workspace`, `WhatsApp`, `VS Code & Skills`).

- [ ] **Step 1: Scaffold Rust workspace (`Cargo.toml` + `apps/desktop/Cargo.toml`) and core unit tests**
  Include tests inside `qr_view.rs`, `engine.rs`, and `ui.rs` asserting:
  1. `build_qr_matrix("2@test-qr-payload")` returns a valid square boolean matrix (`size >= 21`, quiet zone respected, deterministic modules).
  2. `EngineStatus` deserializes cleanly from live engine JSON payload (connected, QR-ready, and disconnected states).
  3. All `gpui_kit` icon names referenced in `ui.rs` / `views.rs` are valid members of `gpui_kit::assets` (zero missing-icon regressions).
  4. **Review Focus #5:** `SingleInstanceLock` prevents two concurrent instances from launching duplicate engine daemons (verified via unit test using unique test mutex name).

- [ ] **Step 2: Implement `config.rs`, `engine.rs`, `tray.rs`, `qr_view.rs`, `ui.rs`, `views.rs`, and `main.rs`**
  Follow proven `phrasebar`/`winglide` GPUI patterns:
  - Window close intercepts `on_window_should_close` -> hides to tray instead of quitting; tray menu `Quit BriefDesk` terminates the supervised `briefdesk-engine` child cleanly.
  - **Overview tab:** 4 live health cards + **"Preview Today's Brief"** button showing real counts & snippets.
  - **Google Workspace tab:** 4-step interactive checklist (Step 1: `gws` install, Step 2: `gws auth setup` or visual GCP Console steps + native file picker **"Import `client_secret.json`"**, Step 3: `gws auth login` / auto-green when already logged in, Step 4: live read probe).
  - **WhatsApp tab:** Crisp native QR matrix view + Phone Pairing Code input/display + live sync counters + noisy-group mute toggles + Reconnect / Unlink & Wipe.
  - **VS Code & Skills tab:** One-click **"Wire Claude Code"**, **"Wire Codex"**, **"Wire Both"**, **"Copy MCP Config"**, **"Export Skill Bundle"**, and live engine log viewer.

- [ ] **Step 3: Run `cargo test` and `cargo build` to verify zero errors/warnings, then commit**
  Run: `cargo test`
  Commit: `feat(desktop): build native Rust GPUI tray app with GWS wizard, QR canvas, and VS Code wirer`

---

### Task 8: End-to-End Live Verification, Release Packager & Documentation

**Files:**
- Create: `D:\Projects\briefdesk\scripts\build-release.ps1`
- Create: `D:\Projects\briefdesk\README.md`

- [ ] **Step 1: Write `scripts/build-release.ps1` and `README.md`**
  `build-release.ps1` compiles the TypeScript engine (`pnpm build`), builds `cargo build --release`, stages a self-contained portable release folder (`briefdesk.exe`, `engine/`, `skills/`, `scripts/install-skill.ps1`), and zips it to `release/BriefDesk-v0.1.0-win64.zip`. `README.md` covers architecture, quick start, GWS onboarding guide, WhatsApp QR linking, VS Code Claude Code + Codex setup, and standalone skill distribution.

- [ ] **Step 2: Run full automated test suites (`pnpm test` + `cargo test`) and release build**
  Verify 100% pass with zero failures and zero PII in `release/` and `skills/`.

- [ ] **Step 3: Live end-to-end verification on this PC**
  1. Launch `briefdesk.exe` (via `Invoke-CimMethod Win32_Process Create` so it persists cleanly) and verify `/api/health` + `/api/status` show `gws` auto-authenticated (`token_valid: true`) and WhatsApp QR generated live.
  2. Execute a live authenticated MCP call (`get_today_brief` and `get_pending_notifications`) against `http://127.0.0.1:4829/mcp` and confirm real Calendar + Gmail data returns cleanly with graceful `source_status` for WhatsApp before scan.
  3. Trigger VS Code wiring for Claude Code and Codex and verify MCP server + `/today`, `/pending`, `/brief` skills are cleanly installed without corrupting `~/.claude.json` or `~/.codex/config.toml`.
  4. Commit release packager and docs: `docs: add BriefDesk release packager and README`.
