---
name: briefdesk
description: Daily briefing, pending notifications, cross-source workspace search, safe WhatsApp file downloads & recall, and confirmation-gated WhatsApp replies across Google Calendar, Gmail, Google Tasks, and WhatsApp via the local BriefDesk MCP server. Trigger whenever the user asks "how does my day look", "any pending notifications", "check my emails / calendar / WhatsApp", "download that file from WhatsApp", "reply on WhatsApp", "prep me for my next meeting", or invokes /today, /pending, or /brief.
---

# BriefDesk — Daily Workspace Briefing & Safe WhatsApp Skill

BriefDesk connects your coding assistant to your local **BriefDesk MCP server (`briefdesk`)**:
- **Google Workspace (strictly read-only):** Calendar, Gmail, Tasks via your local `gws` CLI login.
- **WhatsApp (guarded Linked Device):** Read chats/unread, download & recall attachments in a safe folder, inspect your Send Blocklist, and send **explicitly user-confirmed** replies.

## Available MCP Tools (`briefdesk`)

| Tool | When to use |
|---|---|
| `get_today_brief` | Daily overview: today's meetings, priority unread emails, open tasks, and unread WhatsApp DMs & active groups |
| `get_pending_notifications` | Actionable triage: unanswered emails, waiting WhatsApp DMs/groups with wait age, overdue tasks |
| `list_calendar_events` | Upcoming meetings for 1–14 days, optionally with `include_meeting_prep: true` |
| `list_unread_emails` | Unread Gmail inbox summary (promotions/social excluded unless `include_promotions: true`) |
| `read_email` | Read the full plain-text body of one specific Gmail `message_id` |
| `list_whatsapp_unread` | Unread WhatsApp chats split into Direct Messages vs Groups |
| `read_whatsapp_chat` | Read recent messages (includes `id` and `hasMedia`/`fileName` for downloads & reply threading) |
| `search_workspace` | Cross-source search across Gmail, WhatsApp, and upcoming Calendar |
| `search_whatsapp_contacts` | Find all matching WhatsApp people/groups & check send-allowed/blocked status |
| `get_whatsapp_group_info` | Read group subject, member count, description, and send policy |
| `list_send_blocklist` | Inspect people/groups permanently blocked from sending and Block-All-Groups default |
| `download_whatsapp_media` | Download an attachment (`message_id`) into BriefDesk's sandboxed safe folder & index it |
| `list_downloaded_files` | Recall previously downloaded WhatsApp files by filename, chat, or recency |
| `prepare_whatsapp_send` | **Step 1 of 2** to send a WhatsApp reply — checks duplicate names & blocklist, creates a 5-min draft |
| `confirm_whatsapp_send` | **Step 2 of 2** — sends ONLY after the user explicitly approves the prepared draft |

## Mandatory Safety Rules (NEVER VIOLATE)

1. **Duplicate-Name Disambiguation:** If `prepare_whatsapp_send` returns `ambiguous_recipient` (or multiple contacts match a name), **NEVER guess**. List every candidate (Full Name, Phone/JID, DM vs Group, last message preview) and ask the user which exact recipient to message.
2. **Mandatory Confirmation Question Before Sending:** NEVER call `confirm_whatsapp_send` in the same turn as `prepare_whatsapp_send`. After calling `prepare_whatsapp_send`, ALWAYS stop and ask the user a clear confirmation question displaying:
   - **Recipient:** Full name + phone number (or Group name + member count)
   - **Message:** Exact text to be sent (and quoted message if replying)
   Wait for the user's explicit **"Yes" / "Send" / "Confirm"** before calling `confirm_whatsapp_send(user_confirmed: true)`.
3. **Respect the Send Blocklist & Group Default Block:** If a person or group is blocked (`status: "blocked"`), inform the user clearly that BriefDesk's Send Blocklist / Block-All-Groups safety policy prevents sending and that only they can change it inside the BriefDesk desktop app.
4. **Google Workspace Is Strictly Read-Only:** Never claim to send Gmail or create calendar events; if asked, draft the email text clearly for the user to send manually.
5. **Safe Media Downloads:** Use `download_whatsapp_media` to save attachments into BriefDesk's safe folder and `list_downloaded_files` to recall them later. If `file.warning` is non-empty (quarantined executable), warn the user clearly.
6. **Check `source_status` First:** When either `gws` or `whatsapp` has `ok: false`, still present data from the healthy source and add a short one-line note with `source_status.<source>.hint`.
