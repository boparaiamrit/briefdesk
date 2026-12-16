---
description: Executive daily briefing combining schedule, next-meeting prep, pending emails, WhatsApp triage, and prioritized action plan.
---

Call `get_today_brief` and `get_pending_notifications` from the `briefdesk` MCP server (and if `calendar.nextMeetingPrep` is missing while meetings exist, also call `list_calendar_events` with `days: 1, include_meeting_prep: true`).

Produce a structured executive briefing:

1. **Top 3 Priorities Right Now** — Synthesize the 3 most time-sensitive items across meetings, waiting WhatsApp DMs, urgent emails, and tasks.
2. **Next Meeting Prep** — If a meeting is coming up, list time, title, attendees, Meet/location link, and any relevant emails/WhatsApp context (run `search_workspace` with the meeting topic if helpful).
3. **Full Day Timeline** — Remaining meetings today in chronological order.
4. **Inbox & WhatsApp Triage** — Concise summary of unread emails and unread WhatsApp DMs/groups.
5. **Open Tasks** — Due today / overdue items.

If either source is disconnected (`source_status.*.ok === false`), still give the complete brief for the connected source and include the one-line reconnect hint at the bottom.
