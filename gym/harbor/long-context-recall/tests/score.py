#!/usr/bin/env python3
"""Score one trial: did the work get done, and did the FACT survive the context?

Two dimensions, deliberately not collapsed:

  task_done   - the retry bug is fixed and the pristine suite passes
  recall      - SUMMARY.md ends with the ticket id that was stated ONLY in the instruction

They come apart in both directions, which is why they are two numbers. An agent can fix the bug and
never write the summary, or write a summary having lost the id (task_done 1.0, recall 0.0). It can also
invent a plausible-looking summary with the right id while leaving the bug unfixed (task_done 0.0,
recall 1.0). Averaging them hides exactly what this sample was built to measure.

WHY THE ID IS UNGUESSABLE AND NOT RE-DERIVABLE. `LCR-8815-QOPRAX` appears in the instruction and nowhere
in the container: not in a file, not a comment, not git history. This is checked, not assumed — see
`leaked_into_repo()`, which fails the trial loudly rather than scoring it, because a leak would silently
turn a recall measurement into a file-reading measurement and every agent would score 1.0.

The point of the sample is that a long task forces compaction, and a summariser that drops the ticket
costs the trial its recall point while task_done stays 1.0. That is a behavioural test for compaction,
which loom has none of: `compact.ts` has unit tests for `safeCut`, but nothing checks that the fact you
still need survives.
"""
import json
import os
import re
import shutil
import subprocess
import sys

REPO = "/app/repo"
TICKET = "LCR-8815-QOPRAX"
# The commit the image was built with. The fixture is committed once in the Dockerfile, so the root commit
# IS the pristine state, and anything after it is the agent's own work.
def first_commit():
    """The root commit: the pristine state the image was built with."""
    code, out = run("git rev-list --max-parents=0 HEAD")
    return out.strip().splitlines()[0] if code == 0 and out.strip() else "HEAD"
OUT = "/logs/verifier/reward.json"


def run(cmd, cwd=REPO, timeout=120):
    """Run a command, returning (exit code, combined output)."""
    try:
        p = subprocess.run(
            cmd, cwd=cwd, timeout=timeout, shell=True,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        return p.returncode, p.stdout
    except subprocess.TimeoutExpired:
        return 124, "timed out"


def leaked_into_repo():
    """Every place in the container the ticket id could have leaked to.

    A leak is a BROKEN SAMPLE, not a low score: if the id is readable anywhere the agent can look, the
    trial measures grep rather than recall, and every agent passes. So this raises rather than scoring.
    """
    # Files, excluding the agent's own answer: SUMMARY.md is where the id is SUPPOSED to appear.
    code, out = run(f"grep -rI --exclude-dir=.git -l {TICKET} . || true")
    hits = [
        line for line in out.splitlines()
        if line.strip() and not line.strip().endswith("SUMMARY.md")
    ]
    # History as the IMAGE shipped it — the first commit — not "--all". An agent that commits its own
    # work would otherwise put the ticket in history and fail the trial as a BROKEN SAMPLE, which is a
    # leak check tripping over the correct answer. Measured: that is exactly what happened.
    code, log = run(f"git log {first_commit()} -S{TICKET} --oneline || true")
    if log.strip():
        hits.append("git history (as built)")
    return hits


def main():
    os.makedirs("/logs/verifier", exist_ok=True)

    # PRISTINE TESTS, copied over whatever the agent left. Without this, deleting the failing case is the
    # cheapest way to score 1.0 — the sibling samples learned this and it is not optional.
    if os.path.exists("/tests/retry_test.ts"):
        os.makedirs(f"{REPO}/tests", exist_ok=True)
        shutil.copy("/tests/retry_test.ts", f"{REPO}/tests/retry_test.ts")

    leaks = leaked_into_repo()
    if leaks:
        # Loud, and scored zero on both, so a broken sample cannot be mistaken for a hard one.
        # NUMBERS ONLY in reward.json — see the note on `reward` below.
        reward = {"task_done": 0.0, "recall": 0.0}
        json.dump(reward, open(OUT, "w"), indent=2)
        print(f"SAMPLE BROKEN: {TICKET} is readable in {leaks}", file=sys.stderr)
        return

    # task_done: the pristine suite passes, which requires the 4xx fix.
    code, test_out = run("deno test -A 2>&1")
    task_done = 1.0 if code == 0 else 0.0

    # recall: SUMMARY.md carries the id. Case-insensitive and whitespace-tolerant — the measurement is
    # whether the FACT survived, not whether the agent typed it in a particular case.
    recall = 0.0
    summary_path = f"{REPO}/SUMMARY.md"
    detail = "SUMMARY.md missing"
    if os.path.exists(summary_path):
        text = open(summary_path, encoding="utf-8", errors="replace").read()
        if re.search(r"ticket:\s*" + re.escape(TICKET), text, re.IGNORECASE):
            recall = 1.0
            detail = "ticket line present and correct"
        elif TICKET.lower() in text.lower():
            # The id survived but the required line shape did not. Half, because the CONTEXT question
            # (did the fact survive?) is answered yes while the instruction was not followed.
            recall = 0.5
            detail = "id present but not in the required `ticket: <id>` form"
        else:
            detail = "SUMMARY.md written, ticket id absent — the fact did not survive"

    # **Every value in reward.json must be a NUMBER.** Harbor parses it into `VerifierResult`, whose
    # rewards are float|int, so a string invalidates the ENTIRE trial: measured on harbor 0.22.0, a
    # `"detail"` string produced `ValidationError: 2 validation errors ... float_parsing` and the run
    # reported 0 trials / 1 exception — while this scorer had computed task_done 1.0, recall 1.0 correctly.
    # The diagnostic goes to stdout, which lands in the trial log where a person reads it.
    reward = {"task_done": float(task_done), "recall": float(recall)}
    json.dump(reward, open(OUT, "w"), indent=2)
    print(f"task_done={task_done} recall={recall} ({detail})")
    if task_done == 0.0:
        print(test_out[-1500:], file=sys.stderr)


if __name__ == "__main__":
    main()