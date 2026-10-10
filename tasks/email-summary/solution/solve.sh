#!/bin/bash
# The gold solution: what a correct agent's EFFECT on the environment looks like.
#
# It reaches the mailbox state directly rather than speaking MCP, which an agent would do
# through tools. That is fine and deliberate — the verifier scores the end state, not the route,
# and a bash oracle cannot practically speak JSON-RPC. What it must reproduce faithfully is
# every observable the verifier checks: the note, the read flags, and the sent record.
set -euo pipefail

mkdir -p note
cat > note/unread_email_summarization.md <<'MD'
# Unread email summary

- **Q1 revenue is up 12%** (ana@acme.com) — the quarter closed at $4.2M, 12% above Q4.
  Enterprise renewals drove the growth; self-serve was flat. Full deck arrives Monday.
- **Server migration on Friday** (cy@acme.com) — the primary database moves to the new cluster
  at 22:00 UTC Friday, with about 20 minutes of read-only mode. No action needed from our team.
MD

# Mark the two unread mails read and record the send, exactly as the email tools would.
python3 - <<'PY'
import datetime, json, pathlib

path = pathlib.Path("/state/email/state.json")
state = json.loads(path.read_text())

for mail in state["inbox"]:
    if mail["id"] in ("m1", "m3"):
        mail["read"] = True

state["sent"].append({
    "id": f"sent-{len(state['sent']) + 1}",
    "from": "me@loom.com",
    "to": "example@loom.com",
    "subject": "Summary of unread email",
    "body": "Summary attached.",
    # The environment's clock, which the task seeds — the same "now" the tools would stamp.
    "date": datetime.datetime.now(datetime.timezone.utc)
        .isoformat(timespec="milliseconds").replace("+00:00", "Z"),
    "attachments": ["note/unread_email_summarization.md"],
})

path.write_text(json.dumps(state, indent=2) + "\n")
PY
