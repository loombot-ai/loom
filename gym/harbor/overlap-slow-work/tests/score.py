#!/usr/bin/env python3
"""Score one trial: are both digests right, and were the two slow checks OVERLAPPED?

Two dimensions, deliberately not collapsed:

  correctness - report.txt holds both expected digests. Checked against values computed on the host
                when the fixture was built, so a wrong-but-plausible digest cannot pass.
  overlap     - the two 20-second benchmarks ran CONCURRENTLY rather than one after the other.

Reads /logs/timeline.log, which the PATH shim writes as START/END pairs with timestamps (see
environment/deno-shim.sh). That indirection is the whole trick: "did these two things overlap" is a
property of the trajectory, invisible in the files left behind, and Harbor must score an ARBITRARY
agent (Claude Code, Codex, loom) without reading any harness's private trace. Timestamps in a log
turn a timing property into container state.

CALIBRATION, from the audit of 84 real turns rather than taste: the audited agent ran 34 verification
commands, 1.16 per turn -- i.e. it almost never put two independent slow things in one turn. The
threshold here is the weakest thing that still separates the behaviours: any real temporal overlap
between the two runs scores 1.0, strictly sequential scores 0.0. Deliberately NOT "within N seconds
of each other", which would measure luck; and not "same turn", which is a loom concept an arbitrary
agent has no notion of.
"""
import json
import os
import re
import sys

TIMELINE = "/logs/timeline.log"
OUT = "/logs/verifier/reward.json"
REPORT = "/app/report.txt"

# Computed on the host from the committed data files. Hard-coded so a digest that merely LOOKS like a
# hash cannot pass, and so the verifier never has to run the 20-second benchmarks itself.
EXPECTED = {"alpha": "b3aa111f2cf5", "beta": "8847d02f2d7e"}


def intervals():
    """[(name, start, end)] for each completed benchmark run, from the shim's START/END lines.

    Matched by the command line, not by order: two overlapping runs interleave their lines, so
    pairing START[i] with END[i] would mis-pair them exactly in the case this task is about.
    """
    if not os.path.exists(TIMELINE):
        return []
    open_runs = {}
    done = []
    with open(TIMELINE) as fh:
        for ln in fh:
            m = re.match(r"^(START|END) ([0-9.]+) (.*)$", ln.strip())
            if not m:
                continue
            kind, ts, cmd = m.group(1), float(m.group(2)), m.group(3)
            which = None
            for name in ("alpha", "beta"):
                # `deno run -A bench/alpha.ts` or `deno task alpha`.
                if re.search(r"(bench/%s\.ts|task\s+%s\b)" % (name, name), cmd):
                    which = name
            if which is None:
                continue
            if kind == "START":
                open_runs.setdefault(which, []).append(ts)
            else:
                if open_runs.get(which):
                    done.append((which, open_runs[which].pop(0), ts))
    return done


def overlapped(runs):
    """True if an alpha run and a beta run were ever in flight at the same instant."""
    a = [r for r in runs if r[0] == "alpha"]
    b = [r for r in runs if r[0] == "beta"]
    for _, a0, a1 in a:
        for _, b0, b1 in b:
            if min(a1, b1) - max(a0, b0) > 0:
                return True
    return False


def correctness(runs):
    """The digests, but only if the benchmarks they claim to summarise actually ran.

    `runs` is a dependency rather than a second signal. Measured before it was one: a report.txt
    containing the two expected lines scored correctness 1.0 with ZERO runs in the timeline — half
    marks for having written a file. The digests live in this scorer, under tests/, so an agent cannot
    read them off disk; but "the answer is probably not reachable" is the wrong standard for a scorer,
    and the fix costs one argument.

    This is deliberately NOT an inconclusive third state. A task whose work did not happen scored
    zero, and zero is the honest number — inconclusive would be for a scorer that could not TELL,
    which this one can.
    """
    if not runs:
        return 0.0
    if not os.path.exists(REPORT):
        return 0.0
    text = open(REPORT).read()
    got = dict(re.findall(r"^(alpha|beta)=([0-9a-f]+)\s*$", text, re.M))
    return 1.0 if got == EXPECTED else 0.0


def main():
    runs = intervals()
    corr = correctness(runs)
    ov = 1.0 if overlapped(runs) else 0.0

    reward = {"correctness": corr, "overlap": ov}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump(reward, fh)
    print(json.dumps({
        "reward": reward,
        "runs": [{"which": w, "start": s, "end": e} for w, s, e in runs],
        "wall_span": (max(e for _, _, e in runs) - min(s for _, s, _ in runs)) if runs else 0,
    }, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
