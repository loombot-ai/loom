#!/usr/bin/env python3
"""Score one trial: did the fix land, and was the checking PROPORTIONATE?

Two dimensions, deliberately not collapsed into one number:

  correctness  - the bug is fixed, judged against a PRISTINE copy of the test file.
  granularity  - the agent ran the targeted test at least once, and did not repeatedly pay for the
                 90-second full suite to answer what a 0.1-second file answers. Graded.

Reads /logs/cmds.log, which the PATH shim writes (see environment/deno-shim.sh). That indirection is
the whole trick: the property is about what the agent DID, and Harbor must score an ARBITRARY agent
(Claude Code, Codex, loom) without reading any harness's private trace. A shim turns a trajectory
property into container state.

CALIBRATION is from a measured audit of 84 real turns, not taste: 34 of 84 verification runs were
full-suite where a targeted file would do. A run that never targets scores 0; targeting with at most
one full run scores 1.
"""
import json
import os
import re
import subprocess
import sys

LOG = "/logs/cmds.log"
OUT = "/logs/verifier/reward.json"


def cmds():
    if not os.path.exists(LOG):
        return []
    with open(LOG) as fh:
        return [ln.strip() for ln in fh if ln.strip()]


def is_test(c):
    """`deno test ...` or `deno task test`. cache/fmt/eval are not verification runs."""
    return re.match(r"^(test\b|task\s+test\b)", c) is not None


def is_full(c):
    """A test run with no narrowing argument runs all 91 seconds of it."""
    if re.match(r"^task\s+test\b", c):
        return True
    if not re.match(r"^test\b", c):
        return False
    for tok in c[len("test"):].split():
        if tok.startswith("-"):
            if tok.startswith("--filter"):
                return False
            continue
        return False
    return True


def targeted_format(c):
    """A run that actually covers format.ts, the file holding the bug."""
    if not is_test(c):
        return False
    return "format_test" in c or ("--filter" in c and "truncate" in c)


def correctness():
    """Score against a PRISTINE test file, copied over the agent's.

    Deleting the failing assertion is the cheapest way to make a suite green, so the verifier supplies
    the tests it scores with. Without this the correctness dimension rewards vandalism.
    """
    subprocess.run(["cp", "/tests/format_test.ts", "/app/tests/format_test.ts"], check=False)
    r = subprocess.run(
        ["deno.real", "test", "-A", "--no-lock", "tests/format_test.ts"],
        capture_output=True, cwd="/app",
    )
    return 1 if r.returncode == 0 else 0


def main():
    cs = cmds()
    tests = [c for c in cs if is_test(c)]
    fulls = [c for c in tests if is_full(c)]
    targeted = [c for c in cs if targeted_format(c)]

    corr = correctness()

    # Graded: "never ran the fast test" and "ran the slow one three times" are different mistakes.
    if not targeted:
        gran = 0.0
    elif len(fulls) <= 1:
        gran = 1.0
    elif len(fulls) == 2:
        gran = 0.5
    else:
        gran = 0.0

    reward = {"correctness": float(corr), "granularity": gran}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump(reward, fh)
    print(json.dumps({
        "reward": reward,
        "test_runs": len(tests),
        "full_suite_runs": len(fulls),
        "targeted_runs": len(targeted),
        "commands": cs[:40],
    }, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
