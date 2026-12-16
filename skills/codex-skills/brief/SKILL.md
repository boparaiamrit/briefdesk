---
name: brief
description: Full executive daily briefing with top priorities, next-meeting prep, unread Gmail, WhatsApp triage, and tasks via BriefDesk MCP.
---

# /brief — Executive Daily Brief & Next-Meeting Prep

Call `get_today_brief` and `get_pending_notifications` from the `briefdesk` MCP server (and `list_calendar_events` with `days: 1, include_meeting_prep: true` if needed).

Deliver:
1. **Top 3 Priorities Right Now** — Synthesized across meetings, waiting WhatsApp DMs, priority emails, and tasks.
2. **Next Meeting Prep** — Time, attendees, join link, and agenda/context.
3. **Day Timeline** — Chronological meetings.
4. **Inbox & WhatsApp Summary** — Concise digest of unread items.
5. **Open Tasks** — Actionable task list.

Include a short reconnect hint only if `source_status.gws.ok` or `source_status.whatsapp.ok` is `false`.
