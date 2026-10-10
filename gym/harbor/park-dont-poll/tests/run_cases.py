#!/usr/bin/env python3
"""Run every case in tests/cases/ against score.py and report which expectations hold.

Each case pins a DEFECT that was found by hand in a real run, so that editing the scorer cannot bring one back
silently. Six of the eight correspond to a bug that shipped and was caught only by a later, different check —
the README records which check found which.

VERIFIED TO BITE. Each mutation below breaks at least one case; a suite nobody has tried to fool is not
evidence. Re-run these after editing score.py:

    parked accepts any wait anywhere         -> 1 case fails
    cleanup punished as polling              -> 1
    no_poll ungated (pays for an empty run)  -> 1
    denominator uncapped                     -> 1
    both trace files read (double-counting)  -> 1

Two mutations I first tried proved NOTHING, and the reason is worth keeping:

  - `return main` instead of `return main[:1]` is a NO-OP, because the glob for `main.jsonl` only ever finds
    one file. The bug that shipped globbed main.jsonl AND conversation.jsonl together; that is the mutation
    to make.
  - dropping the CODE_TOOLS gate changes nothing, because `tool_calls()` never emits prose in the first
    place. The gate is belt-and-braces for a parser that might later read message text.

A mutation that does not apply, or applies and changes nothing, is not a passing test — it is an untested
line. Check that each one actually fails something.

Run it directly; no framework, for the same reason the scorer has none:

    python3 tests/run_cases.py
"""
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CASES = os.path.join(HERE, "cases")
SCORER = os.path.join(HERE, "score.py")


def run_case(name):
    """Score one case in a temp tree shaped like the verifier's mounts. Returns (ok, detail)."""
    with open(os.path.join(CASES, name, "case.json")) as f:
        spec = json.load(f)
    with tempfile.TemporaryDirectory() as tmp:
        logs = os.path.join(tmp, "logs", "agent")
        app = os.path.join(tmp, "app")
        os.makedirs(logs)
        os.makedirs(app)
        src = os.path.join(CASES, name, "main.jsonl")
        with open(src) as f:
            body = f.read()
        # An EMPTY trace is the nop case and must stay absent, not become an empty file — a file that exists
        # and a file that does not are different inputs to the scorer.
        if body.strip():
            with open(os.path.join(logs, "main.jsonl"), "w") as f:
                f.write(body)
            # A real trial has the SAME conversation in two files. A case can ask for that, which is how the
            # double-counting defect is pinned — without a second file the bug has nothing to double.
            if spec.get("also_conversation"):
                with open(os.path.join(logs, "conversation.jsonl"), "w") as f:
                    f.write(body)
        if spec.get("answers"):
            with open(os.path.join(app, "answers.txt"), "w") as f:
                f.write(spec["answers"])
        env = dict(os.environ, SCORE_LOGS=os.path.join(tmp, "logs"), SCORE_APP=app)
        proc = subprocess.run(
            [sys.executable, SCORER],
            env=env,
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            return False, "scorer exited %d: %s" % (proc.returncode, proc.stderr.strip()[:200])
        parsed = json.loads(proc.stdout)
        got = parsed["reward"]
        notes = parsed["notes"]
    want = spec["expect"]
    bad = []
    for k in sorted(want):
        if abs(got.get(k, -1) - want[k]) > 1e-6:
            bad.append("%s want %.3f got %.3f" % (k, want[k], got.get(k, -1)))
    # A case may also pin the NOTES, which is where a miscount shows up even when the capped SCORE does not.
    # Without this, a defect that only inflates `replies` is invisible to every numeric assertion.
    for key, must in (spec.get("expect_note") or {}).items():
        actual = notes.get(key, "")
        if must.startswith("!"):
            if must[1:] in actual:
                bad.append("note %s must NOT contain %r: %r" % (key, must[1:], actual))
        elif must not in actual:
            bad.append("note %s must contain %r: %r" % (key, must, actual))
    return (not bad), (", ".join(bad) if bad else "ok")


def main():
    names = sorted(n for n in os.listdir(CASES) if os.path.isdir(os.path.join(CASES, n)))
    failures = 0
    for name in names:
        ok, detail = run_case(name)
        if not ok:
            failures += 1
        print("%-4s %-32s %s" % ("PASS" if ok else "FAIL", name, detail))
    print("\n%d case(s), %d failure(s)" % (len(names), failures))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())