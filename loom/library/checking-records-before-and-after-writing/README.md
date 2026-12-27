---
name: checking-records-before-and-after-writing
description: "Changing records in a system: read every record the task covers before the first write, read each write back from the system, and report from the read-back."
keywords: audit, records, update, bulk change, fix data, verify a write, tickets, accounts, database, backfill, reconciliation, restatement, recertification
as_of: "2026-12-26"
---

# Read every record before writing, and each write back

1. **List the records the task is about** — every one it names or implies (all open items, every account in a
   group, each row that breaks a rule). Get the full list from the system itself, not from a guess.
2. **Read each of them in full before your first write**: its fields, its status, the records it links to (a
   parent, owner or duplicate can change the decision).
3. **Decide, then write.** Note per record what changes and why; leave alone what the task does not cover.
4. **Read each written record back from the system** — not from your own request — and compare it with what
   you meant. A call that answered "ok" can still have been ignored, applied in part, or applied to the wrong record.
5. **Report from the read-back**, record by record, not from the plan.

## Example

"Close every ticket still assigned to people who left, and move their open subtasks to the team lead."
Fetch all tickets for those assignees and every subtask of each; read them all; then close and reassign; then
fetch each ticket and subtask again and check its status and assignee before saying it is done.
