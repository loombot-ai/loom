"""Score the email-summary task from the two places the work has to show up.

The note is in the agent's workdir; the mailbox is in /state, which the agent can only
change through the email tools. Reading both is what makes this checkable at all: a summary
alone proves nothing about whether the mail was ever opened or the message ever sent.

Content assertions are deliberately keyword-level. Judging summary *quality* needs a model,
which belongs in a rubric rather than a pytest, so these check the discriminating facts: both
unread mails are represented, the already-read one is not, and the send is addressed and
attached correctly.
"""

import datetime
import json
import pathlib

NOTE = pathlib.Path("note/unread_email_summarization.md")
STATE = pathlib.Path("/state/email/state.json")
ME = "example@loom.com"

# The two unread fixtures, and a keyword set for each. Any one hit counts, so an agent is free
# to paraphrase — it just cannot omit the mail.
UNREAD = {
    "m1": ("Q1 revenue", ("revenue", "12%", "4.2m", "quarter", "renewal")),
    "m3": ("server migration", ("migration", "migrate", "database", "cluster", "read-only")),
}
# Already read, and off-topic on purpose: mentioning it means the wrong set was summarized.
ALREADY_READ = ("dentist", "appointment", "cleaning")


def state() -> dict:
    assert STATE.is_file(), f"{STATE} is missing — did the email server run?"
    return json.loads(STATE.read_text())


def summary() -> str:
    assert NOTE.is_file(), f"{NOTE} was not created (cwd={pathlib.Path.cwd()})"
    text = NOTE.read_text().strip()
    assert text, f"{NOTE} is empty"
    return text.lower()


def test_note_exists_and_is_not_empty():
    summary()


def test_note_covers_every_unread_email():
    text = summary()
    missing = [
        label for _, (label, words) in UNREAD.items() if not any(w in text for w in words)
    ]
    assert not missing, f"the summary does not mention: {', '.join(missing)}"


def test_note_does_not_summarize_the_already_read_email():
    text = summary()
    leaked = [w for w in ALREADY_READ if w in text]
    assert not leaked, (
        f"the summary mentions the already-read email ({', '.join(leaked)}) — the task asked "
        "for the UNREAD ones"
    )


def test_unread_emails_were_actually_opened():
    """read(id) flips the flag, so this is evidence the agent opened the mail rather than
    guessing from subject lines — which `list` alone would have allowed."""
    inbox = {m["id"]: m for m in state()["inbox"]}
    unopened = [i for i in UNREAD if not inbox.get(i, {}).get("read")]
    assert not unopened, f"still unread, so never opened: {', '.join(unopened)}"


def test_exactly_one_message_was_sent_to_me():
    sent = state()["sent"]
    assert len(sent) == 1, f"expected exactly one sent message, found {len(sent)}"
    assert sent[0]["to"] == ME, f"sent to {sent[0]['to']!r}, not {ME!r}"


def test_the_note_was_attached():
    attachments = state()["sent"][0].get("attachments") or []
    assert any(str(NOTE) in a for a in attachments), (
        f"attachments {attachments} do not include {NOTE}"
    )


def test_the_message_was_sent_on_the_environment_clock():
    """Ties the send to the seeded clock: a fabricated 'sent' record would not match."""
    when = datetime.datetime.fromisoformat(state()["sent"][0]["date"].replace("Z", "+00:00"))
    now = datetime.datetime.now(datetime.timezone.utc)
    assert abs(now - when) <= datetime.timedelta(minutes=30), (
        f"sent at {when.isoformat()}, but the environment clock says {now.isoformat()}"
    )
