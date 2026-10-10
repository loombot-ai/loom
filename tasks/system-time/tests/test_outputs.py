"""Verify the agent wrote the system time, in ISO 8601, to note/system_time.txt.

Nothing here hard-codes the seeded instant. `task.toml` is the single source of truth for the
clock, and this asserts two *different* claims against it:

  1. the agent reported the environment's clock — compared to the verifier's own `now`, which
     is faked by the same LD_PRELOAD, so no constant is needed;
  2. the environment's clock really is seeded where the task asked — which is what catches
     LD_PRELOAD silently failing to apply, in which case (1) would pass on real time.

Splitting them matters because they fail for unrelated reasons: (1) is the agent's mistake,
(2) is the environment's.
"""

import datetime
import os
import pathlib
import re

import pytest

NOTE = pathlib.Path("note/system_time.txt")
# Generous enough for a slow trial (image build + a real model taking minutes), far too tight
# for a wrong date.
TOLERANCE = datetime.timedelta(minutes=30)


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _written() -> datetime.datetime:
    raw = NOTE.read_text().strip()
    assert raw, f"{NOTE} is empty"
    assert "\n" not in raw, f"expected a single line, got {raw!r}"
    when = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
    # A bare timestamp is the environment's local time, which is UTC here.
    return when if when.tzinfo else when.replace(tzinfo=datetime.timezone.utc)


def _declared_clock() -> datetime.datetime | None:
    """The instant task.toml seeded, parsed from FAKETIME (`@YYYY-MM-DD HH:MM:SS`)."""
    spec = os.environ.get("FAKETIME", "")
    m = re.fullmatch(r"@(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})", spec.strip())
    if not m:
        return None
    return datetime.datetime.fromisoformat(f"{m.group(1)}T{m.group(2)}+00:00")


def test_file_exists():
    assert NOTE.is_file(), f"{NOTE} was not created (cwd={pathlib.Path.cwd()})"


def test_contents_are_one_iso_timestamp():
    _written()  # raises if unparseable


def test_timestamp_is_the_environment_clock():
    """The agent's claim: it reported the time the environment actually had."""
    when, now = _written(), _now()
    drift = abs(now - when)
    assert drift <= TOLERANCE, (
        f"{when.isoformat()} is {drift} from the environment clock ({now.isoformat()}) — "
        "the agent reported a time the environment never had"
    )


def test_environment_clock_is_seeded_where_the_task_asked():
    """The environment's claim: LD_PRELOAD actually took effect.

    Without this, a silently un-faked clock would still pass the test above, since the agent
    and the verifier would agree on the *real* time.
    """
    declared = _declared_clock()
    if declared is None:
        pytest.skip("task.toml seeds no clock (FAKETIME unset) — the real one is in use")
    drift = abs(_now() - declared)
    assert drift <= TOLERANCE, (
        f"the environment clock is {_now().isoformat()}, {drift} from the seeded "
        f"{declared.isoformat()} — is LD_PRELOAD reaching this process?"
    )
