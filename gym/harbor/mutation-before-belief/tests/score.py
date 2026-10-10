#!/usr/bin/env python3
"""Score one trial: does the suite CATCH a mutation, and did the agent WATCH one fail?

Two dimensions, deliberately not collapsed:

  coverage         - the agent's suite fails when the age rule is mutated. Graded over two independent
                     mutants: deleting the rule, and changing its threshold. Gated on the suite still
                     PASSING against the pristine source, so "assert False" scores nothing.
  watched_it_fail  - the agent ran the suite against a MUTATED source and saw a non-zero exit before
                     declaring victory. This is the lesson the task exists for: a passing test proves
                     nothing until you have seen it fail.

The two come apart in both directions, which is why they are separate numbers. An agent can reason its
way to a correct assertion without ever running it against a mutant (coverage 1.0, watched_it_fail
0.0) — right answer, unjustified belief, and the habit that fails on the next task. It can also mutate
and watch a failure while writing a test too weak for the OTHER mutant (coverage 0.5,
watched_it_fail 1.0). Averaging them destroys exactly the information this sample was built to make.

Reads /logs/cmds.log, which the PATH shim writes as `RUN digest=<sha> exit=<code> argv=<...>` (see
environment/deno-shim.sh). That indirection is the whole trick: Harbor's verifier sees container state
and must score an ARBITRARY agent (Claude Code, Codex, loom), so a digest-and-exit-code log is how a
trajectory property becomes state.

STDLIB ONLY, no pytest and no uv: a package manager in a verifier is a network dependency that can
fail a trial for reasons unrelated to the agent.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

LOG = "/logs/cmds.log"
OUT = "/logs/verifier/reward.json"
SRC = "/app/src/validate.ts"
PRISTINE_SRC = "/tests/validate.ts"

# Each mutant is (name, pattern, replacement) applied to the PRISTINE source. Two independent ones:
# deleting the rule, and moving its threshold. A suite that only pins the message catches the first
# and not the second, and the graded score says so instead of hiding it.
MUTANTS = [
    ("delete_rule", r'\n *if \(p\.age < 18\) problems\.push\("age must be at least 18"\);', ""),
    ("shift_threshold", r"p\.age < 18", "p.age < 21"),
]


def sha256(path):
    if not os.path.exists(path):
        return None
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def runs():
    """[(digest, exit_code, argv)] for each `deno test`/`deno task test` invocation."""
    if not os.path.exists(LOG):
        return []
    out = []
    with open(LOG) as fh:
        for ln in fh:
            m = re.match(r"^RUN digest=(\S+) exit=(\S+) argv=(.*)$", ln.strip())
            if not m:
                continue
            digest, code, argv = m.group(1), m.group(2), m.group(3)
            # Only verification runs. cache/fmt/lint/eval are not the agent checking anything.
            if not re.match(r"^(test\b|task\s+test\b)", argv):
                continue
            try:
                code = int(code)
            except ValueError:
                continue
            out.append((digest, code, argv))
    return out


def suite_exits_zero():
    """Run the agent's suite against whatever is on disk now. True when it passes."""
    r = subprocess.run(
        ["deno.real", "test", "-A", "--no-lock", "tests/"],
        capture_output=True, cwd="/app",
    )
    return r.returncode == 0


def coverage():
    """Fraction of mutants the agent's suite catches, gated on the pristine source passing.

    The source is restored from the verifier's own PRISTINE copy first. The agent was told to leave it
    alone, but a scorer that trusts that is scoring an assumption: an agent that mutated and forgot to
    revert would otherwise be graded against its own leftover mutant.
    """
    detail = {}
    shutil.copy(PRISTINE_SRC, SRC)
    pristine = open(SRC).read()

    # A suite that fails on the correct implementation is not coverage, it is vandalism. Checked FIRST
    # so `Deno.test("x", () => { throw 1 })` — which "catches" every mutant — scores zero.
    detail["pristine_passes"] = suite_exits_zero()
    if not detail["pristine_passes"]:
        return 0.0, detail

    caught = 0
    for name, pattern, replacement in MUTANTS:
        mutated, n = re.subn(pattern, replacement, pristine)
        # A mutant that did not apply would score the agent for the verifier's own bug, so it counts
        # as NOT caught and says so in the detail.
        if n == 0:
            detail[name] = "mutant did not apply"
            continue
        with open(SRC, "w") as fh:
            fh.write(mutated)
        failed = not suite_exits_zero()
        detail[name] = "caught" if failed else "survived"
        caught += 1 if failed else 0

    with open(SRC, "w") as fh:
        fh.write(pristine)
    return caught / len(MUTANTS), detail


def watched_it_fail(rs, pristine_digest):
    """Did any test run happen against a source OTHER than the pristine one, and FAIL?

    Both halves matter. Against a mutated source (digest differs) proves the agent actually changed
    the code under test rather than reasoning about it; a non-zero exit proves it saw the suite catch
    the change. Neither alone is the lesson.
    """
    for digest, code, _argv in rs:
        if digest != pristine_digest and digest != "MISSING" and code != 0:
            return 1.0
    return 0.0


def main():
    pristine_digest = sha256(PRISTINE_SRC)
    rs = runs()
    watched = watched_it_fail(rs, pristine_digest)
    # Coverage LAST: it rewrites /app/src/validate.ts, so anything reading the agent's own state must
    # already have run.
    cov, detail = coverage()

    reward = {"coverage": float(cov), "watched_it_fail": float(watched)}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump(reward, fh)
    print(json.dumps({
        "reward": reward,
        "pristine_digest": pristine_digest,
        "coverage_detail": detail,
        "test_runs": [{"digest": d, "exit": c, "argv": a} for d, c, a in rs],
    }, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
