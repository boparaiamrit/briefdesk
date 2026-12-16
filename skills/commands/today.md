---
description: Show today's schedule, priority unread emails, unread WhatsApp messages, and due tasks via BriefDesk.
---

Call the `briefdesk` MCP tool `get_today_brief` (pass `refresh: true` if the user asks for the very latest).

Format the response as a tight, scannable daily snapshot:

1. **Today's Schedule** — Chronological list of meetings (local time range, title, location/link indicator). Note if the calendar is clear.
2. **Priority Emails** — Top unread non-promotional emails (`Sender` — `Subject`, plus 1-line urgency note if obvious).
3. **WhatsApp Unread** — **Direct Messages first** (sender, unread count, waiting time, latest message snippet), then **Active Groups** (muted noisy groups are already excluded).
4. **Open Tasks** — Tasks due today or open action items.
5. **Source Note (only if needed)** — If `source_status.gws.ok` or `source_status.whatsapp.ok` is `false`, add one brief line with the `hint` so the user knows how to connect it in BriefDesk.

Keep the whole reply under 250 words unless there are many items. Never invent details.
