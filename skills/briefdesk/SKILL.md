---
name: briefdesk
description: Read-only daily briefing, pending notifications, and cross-source workspace search across Google Calendar, Gmail, Google Tasks, and WhatsApp via the local BriefDesk MCP server. Trigger whenever the user asks "how does my day look", "any pending notifications", "check my emails / calendar / WhatsApp", "prep me for my next meeting", or invokes /today, /pending, or /brief.
---

# BriefDesk — Daily Workspace Briefing Skill

BriefDesk connects your coding assistant to your **local, strictly read-only** BriefDesk MCP server (`briefdesk`), combining:
- **Google Workspace** (Calendar, Gmail, Tasks via your local `gws` CLI login)
- **WhatsApp** (read-only Linked Device cache — never sends messages or clears unread badges)

## Available MCP Tools (`briefdesk`)

| Tool | When to use |
|---|---|
| `get_today_brief` | Daily overview: today's meetings, priority unread emails, open tasks, and unread WhatsApp DMs & active groups |
| `get_pending_notifications` | Actionable triage: unanswered emails, waiting WhatsApp DMs/groups with wait age, overdue tasks |
| `list_calendar_events` | Upcoming meetings for 1–14 days, optionally with `include_meeting_prep: true` |
| `list_unread_emails` | Unread Gmail inbox summary (promotions/social excluded unless `include_promotions: true`) |
| `read_email` | Read the full plain-text body of one specific Gmail `message_id` |
| `list_whatsapp_unread` | Unread WhatsApp chats split into Direct Messages vs Groups |
| `read_whatsapp_chat` | Read recent messages for a contact or group by name or JID |
| `search_workspace` | Cross-source search across Gmail, WhatsApp, and upcoming Calendar |

## Formatting Rules

1. **Always check `source_status` first.** If either `gws` or `whatsapp` has `ok: false`, still present all data returned by the working source and include a short one-line note with `source_status.<source>.hint` at the bottom.
2. **Keep output crisp and scannable:** group by **Schedule**, **Needs Attention (WhatsApp & Email)**, and **Tasks**, putting direct human messages ahead of automated alerts or noisy groups.
3. **Never fabricate messages or times.** Cite exact timestamps, senders, and subjects returned by the tools.
4. **Strictly read-only:** If the user asks to send a reply or email, draft the suggested reply text clearly for them to copy/send manually — BriefDesk intentionally exposes zero write actions.
