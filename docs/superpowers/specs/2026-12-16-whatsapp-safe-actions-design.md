# BriefDesk v0.2.0 — Safe WhatsApp Downloads, Guarded Sending & Blocklist Design

**Date:** 2026-12-16
**Scope:** Extends BriefDesk with controlled, safety-gated WhatsApp capabilities while keeping Google Workspace (`gws`) strictly read-only.

## Safety Guarantees

1. **Block ALL Groups from Sending by Default:** Enabled by default (`block_all_groups_by_default = true`). Groups cannot be messaged unless the human explicitly opts in a specific group inside the BriefDesk desktop app.
2. **Human-Only Send Blocklist:** People and groups added to the Send Blocklist can never be messaged via MCP. Claude/Codex can inspect the blocklist (`list_send_blocklist`) but has zero MCP tool to unblock anyone or change group policy. Enforced at three layers: `prepare_whatsapp_send`, `confirm_whatsapp_send`, and `WhatsAppHolder.sendTextMessage`.
3. **Duplicate-Name Disambiguation:** `prepare_whatsapp_send` searches all chats and contacts. If more than one recipient matches a name query, it refuses to create a draft and returns all candidates (name, phone/JID, DM vs Group, last message preview) so the assistant asks the user which exact recipient to use.
4. **Server-Enforced Two-Step Confirmation:** Sending requires `prepare_whatsapp_send` (issues single-use 5-minute `draft_id` + `confirmation_code`) followed by `confirm_whatsapp_send` (`user_confirmed: true` + matching `draft_id` + `confirmation_code`). Every send attempt is logged to `send_audit_log`.
5. **Sandboxed Safe Media Downloads & Recall:** Media/files are downloaded on demand via Baileys `downloadMediaMessage` into `%LOCALAPPDATA%\BriefDesk\downloads\<safe-chat>\` with strict filename sanitization, path-traversal assertion, 50 MB size limit, executable extension quarantine (`.download` suffix + warning), SHA-256 hash, and SQLite indexing for later recall (`list_downloaded_files`).
