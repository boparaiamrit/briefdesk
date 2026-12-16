---
name: today
description: Show today's schedule, priority unread emails, unread WhatsApp messages, and due tasks using the BriefDesk MCP server.
---

# /today — Daily Snapshot

Call the `briefdesk` MCP tool `get_today_brief`.

Present a crisp, scannable daily snapshot:
1. **Today's Schedule** — Chronological meetings (time, title, location).
2. **Priority Emails** — Top unread non-promotional emails (sender + subject).
3. **WhatsApp Unread** — Direct Messages first (sender, unread count, waiting duration, latest snippet), then active unmuted groups.
4. **Open Tasks** — Due today / open tasks.
5. **Source Status** — Only if `source_status.gws.ok` or `source_status.whatsapp.ok` is `false`, include the one-line `hint` at the bottom.
