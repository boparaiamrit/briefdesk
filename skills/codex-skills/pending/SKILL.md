---
name: pending
description: Triage pending notifications needing a reply across WhatsApp, Gmail, and Google Tasks using the BriefDesk MCP server.
---

# /pending — Pending Notifications Triage

Call the `briefdesk` MCP tool `get_pending_notifications`.

Organize actionable items by urgency:
1. **Reply Soon (People Waiting)** — Unread WhatsApp DMs and direct emails ordered by urgency and wait age.
2. **Active Groups & FYIs** — Unmuted WhatsApp groups and informational inbox items.
3. **Tasks & Deadlines** — Open or overdue Google Tasks.

If either source reports `ok: false` in `source_status`, show the available data cleanly and add the one-line `hint` at the end.
