---
description: Triage pending notifications needing attention across Gmail, WhatsApp, and Google Tasks via BriefDesk.
---

Call the `briefdesk` MCP tool `get_pending_notifications`.

Rank what needs the user's attention right now into three concise sections:

1. **Reply Soon (People Waiting)** — Unread WhatsApp Direct Messages and direct-sender emails ordered by urgency and wait time (`waitingMinutes` formatted nicely like `25m ago`, `3h ago`). Include sender + 1-line summary of what they need.
2. **Group & FYI Updates** — Active unmuted WhatsApp groups and informational emails worth skimming (grouped compactly).
3. **Tasks / Follow-ups** — Overdue or due-today Google Tasks.

If a source has `source_status.<source>.ok === false`, include its one-line `hint` at the end. Keep it sharp and actionable.
