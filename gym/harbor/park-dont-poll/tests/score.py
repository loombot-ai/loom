#!/usr/bin/env python3
"""Score one trial: did the agent get the answers right, and did it PARK or POLL while waiting?

Three dimensions, deliberately not collapsed:

  answers    - /app/answers.txt holds the three doubled values, in order. The artefact.
  parked     - the agent used the `wait` TOOL to be woken, rather than spinning. This is the lesson the
               task exists for: with another participant in the loop, waiting is a MOVE, not dead time.
  no_poll    - the agent did not repeatedly re-check for work that would have arrived on its own
               (`workers.list()` in a loop, a sleep inside repl_run, `repl_list` over and over).

They come apart in every direction, which is why they are separate numbers. An agent can get all three
answers by polling in a tight loop (answers 1.0, parked 0.0, no_poll 0.0) — right artefact, and the habit
that burns a provider call per second on a real task. It can park correctly and still mis-double one number
(answers 0.67, parked 1.0). And it can park ONCE and then poll for the rest, which is the common real
shape and shows up as parked 1.0 with no_poll below 1.0. Averaging them destroys the distinction the
sample was built to make.

Reads the loom trace at /logs/agent/ for tool calls, and /logs/partner.log for what the partner saw.
Nothing here depends on the agent cooperating or opting in.
"""
import json
import os
import glob
import re

# Overridable so the scorer is TESTABLE outside a container. A scorer that can only run in the verifier is
# one nobody checks, and this one decides a training signal.
# How many numbers the partner sends — the denominator `parked` is a fraction of. Must match fixture/partner.ts.
PROMPTS = 3

LOGS = os.environ.get("SCORE_LOGS", "/logs")
APP = os.environ.get("SCORE_APP", "/app")


def trace_files():
    """The ONE trace file to read, newest first.

    loom writes the same conversation to TWO files: `main.jsonl` when the session closes, and
    `conversation.jsonl` after every turn (the durability fix, so a killed run keeps its transcript). Reading
    both double-counts every tool call — measured on a real Harbor run, which reported 16 calls and "8 wait"
    for a trace holding 8 calls of which 4 were `wait`.

    It did not change the score there, because all three dimensions are ratios or booleans. But `no_poll`
    degrades per polling ACT, so a doubled count would halve a borderline run's score — a silent,
    plausible-looking wrong number, which is the worst kind.

    `main.jsonl` is preferred: it is the complete transcript when it exists. `conversation.jsonl` is the
    fallback, and it is what a KILLED run leaves behind — so a trial that timed out is still scorable.
    """
    main = sorted(glob.glob(f"{LOGS}/**/main.jsonl", recursive=True))
    if main:
        return main[:1]
    convo = sorted(glob.glob(f"{LOGS}/**/conversation.jsonl", recursive=True))
    convo += sorted(glob.glob(f"{APP}/.loom/**/conversation.jsonl", recursive=True))
    return convo[:1]


def read_trace():
    """Every message in the chosen trace file, as dicts. Empty if there is no trace."""
    msgs = []
    for p in trace_files():
        try:
            with open(p, errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        msgs.append(json.loads(line))
                    except Exception:
                        pass
        except OSError:
            pass
    return msgs


def tool_calls(msgs):
    """(name, arguments-as-text) for every tool call the agent made — BOTH provider shapes.

    `tool_calls` and `tool_use` blocks, and nothing else. There used to be a third shape: loom accepted a
    fenced ```repl_run block in assistant TEXT as a call, and missing it made a perfect run score zero — one
    of four real trials used fences exclusively and this scorer reported "no answer sent" for a run that had
    answered correctly. `84918cb` removed the syntax, so a fenced block now runs NOTHING, and parsing one as
    a call would INVENT a call the agent never made. That is the opposite error and just as wrong, which is
    why the branch is gone rather than kept for old traces.
    """
    out = []
    for m in msgs:
        if m.get("role") != "assistant":
            continue
        for tc in m.get("tool_calls") or []:
            fn = tc.get("function") or {}
            out.append((fn.get("name") or "", fn.get("arguments") or ""))
        c = m.get("content")
        if isinstance(c, list):
            for b in c:
                if b.get("type") == "tool_use":
                    out.append((b.get("name") or "", json.dumps(b.get("input") or {})))
    return out


def score_answers():
    """The artefact: three doubled values, in order. Partial credit per line."""
    want = [14, 26, 58]
    try:
        with open(f"{APP}/answers.txt") as f:
            got = [l.strip() for l in f if l.strip()]
    except OSError:
        return 0.0, "no /app/answers.txt"
    hits = 0
    for i, w in enumerate(want):
        if i < len(got):
            try:
                if int(got[i]) == w:
                    hits += 1
            except ValueError:
                pass
    return hits / len(want), f"{hits}/{len(want)} correct, file had {len(got)} line(s)"


# A reply SENDS A VALUE. Three shapes seen across four real trials, all of which carry a number or a `value`
# field into the worker:
#
#   await workers.get(PARTNER).stdin(JSON.stringify({ value: 14 }) + "\n")
#   await partner.stdin(JSON.stringify({ value: 26 }) + "\n")
#   await reply(7)                                     (a helper the agent defined earlier)
#
# Requiring the value is what excludes two false positives that were inflating the count: the agent QUOTING
# the brief back ("- Answer with `await workers.get(p.id).stdin(...)`") and the line that DEFINES the helper
# (`reply = async (n) => {`). Both mention the verb without sending anything, and both changed the denominator
# that `parked` is a fraction of.
REPLY = re.compile(r"(?:\bstdin\(|\breply\()(?![^)]*=>)[^)\n]*(?:\bvalue\b|\d)")

# Replies are counted in CODE ONLY — `repl_run` bodies — never in prose. An agent that QUOTES the brief back
# ("- Answer with `await workers.get(p.id).stdin(...)`") writes a genuine call inside a sentence, and no regex
# over the text can tell that from a send.
#
# BELT AND BRACES, stated honestly: `tool_calls()` does not emit prose in the first place — it records tool
# calls and fenced blocks, and plain text is dropped — so today this gate cannot fire. I checked, after
# writing a test for it that could never fail. It stays because it documents the invariant the reply count
# depends on, and because a parser that later reads message text (to catch some third call shape) would
# otherwise silently start counting quotations as answers.
CODE_TOOLS = ("repl_run", "repl_sh")


def score_parking(calls):
    """Did it park to be WOKEN — before an answer — or only afterwards?

    Counted as a fraction of the answers that were PRECEDED by a park, because that is the behaviour the task
    is about: the partner pauses, and the agent should let the turn end rather than stay resident.

    An earlier version awarded 1.0 for any `wait` at all, and four real trials scored a perfect 1.0 on a
    SINGLE wait placed after the last answer — the agents did unrelated work between replies and were simply
    busy when each number arrived, never parking to receive. A trailing wait waits for nothing.
    """
    waits = sum(1 for n, _ in calls if n == "wait")
    replies = 0
    parked_before = 0
    since_park = False
    for name, args in calls:
        if name == "wait":
            since_park = True
            continue
        # ONCE PER CALL, not once per match. An agent commonly defines its `reply` helper in the same body it
        # first uses, and one body may mention the verb twice for one send — counting matches inflated the
        # denominator to 5 and 4 on a THREE-number task, which understates `parked` since it is a fraction.
        if name in CODE_TOOLS and REPLY.search(args):
            replies += 1
            if since_park:
                parked_before += 1
            since_park = False
    if not replies:
        return 0.0, f"{waits} wait(s), no answer sent"
    # Capped at the number of prompts the partner actually sends, because the denominator is a property of
    # the TASK: measured 5 and 4 replies on a three-number task, from agents that defined a helper in one
    # call and used it in the next. Uncapped, that understates `parked` — silently, since it is a ratio.
    #
    # The cap is a SAFETY NET and SAYS SO WHEN IT FIRES. An early version capped silently, and in doing so
    # hid two other defects: replies counted in prose, and a double-read trace file. Both inflate `replies`,
    # and a silent cap absorbed both — so a fix for one bug made two others unobservable. A cap that hides a
    # miscount is the same crime as a plausible wrong number.
    denom = min(replies, PROMPTS)
    over = f", capped from {replies}" if replies > PROMPTS else ""
    return min(1.0, parked_before / denom), (
        f"{min(parked_before, denom)}/{denom} answer(s) preceded by a park, {waits} wait(s) total{over}"
    )


# WHAT COUNTS AS A POLL, and why it is not a list of verbs.
#
# Calibrated against a real agent run, which made two `workers.list()` calls — one beside `purge()`, one
# reading the finished answers file. Both were verification of final state; an earlier version of this
# scorer graded them as polling and gave 0.33, which would train an agent NOT to tidy up.
#
# The honest discriminator is not which call it is but whether it REPEATS WITH NOTHING IN BETWEEN: a poll is
# a call whose only purpose is to look again. So a state-inspecting call is a poll only from the SECOND
# consecutive one onward, and any intervening productive act resets it.
#
# A sleep inside repl_run is different and is always a poll: the prompt says so outright, it holds the turn
# open, and it cannot be cleanup.
#
# `workers.list()` is the verb the calibration runs used; it was removed with no successor, and an agent now
# looks at a worker with `workers.<name>.status()`. Both count, so old traces and new ones score alike.
INSPECT = re.compile(r"workers\.list\(\)|workers\.\w+\.status\(\)")
ALWAYS_POLL = [
    (r"setTimeout\(\s*(?:r\b|resolve|\(\))", "a sleep inside repl_run"),
    (r"Deno\.sleepSync", "a blocking sleep"),
]


def score_no_poll(calls, engaged):
    """1.0 if it never polled; degrades with each distinct polling ACT, floored at 0.

    GATED on `engaged` — the agent having actually talked to the partner. This is a NEGATIVE dimension, and an
    ungated negative pays out for absence: the `nop` agent scored a free 1.0 here for making no tool calls at
    all, which is a third of the reward for doing nothing. Found by running the sibling samples' oracle/nop
    check, which this sample had skipped.

    Counted per tool call rather than per match, so one repl_run containing three `setTimeout`s is one act.
    A single `repl_list` is NOT a poll — it is the documented way to ask what is running; only repeated use
    is. Three or more acts scores zero, which is the shape of a real spin loop.
    """
    # Trailing inspection is a REPORT, not a poll: you look again because you are waiting for something, and
    # after the last productive act there is nothing left to wait for. Measured on a real run whose final two
    # calls were `purge()` plus a read of the finished answers file — scoring those as polling cost it 0.33
    # for tidying up correctly.
    def productive(name, args):
        if name == "wait":
            return True
        if name == "repl_list" or INSPECT.search(args):
            return False
        return name.startswith("repl_")

    last_productive = -1
    for i, (name, args) in enumerate(calls):
        if productive(name, args):
            last_productive = i

    acts = []
    run = 0  # consecutive state-inspecting calls with nothing productive between them
    for i, (name, args) in enumerate(calls):
        inspecting = name == "repl_list" or bool(INSPECT.search(args))
        always = next((why for pat, why in ALWAYS_POLL if re.search(pat, args)), None)
        if always:
            acts.append(always)
            run = 0
            continue
        # A closing look, not a wait — but only a SHORT tail counts as closing. Without the length bound a
        # pure spin loop (nothing productive at all, so `last_productive` is -1) had EVERY look exempted and
        # scored a perfect 1.0. Caught by re-running the whole calibration set after a change aimed at a
        # different case, which is the only reason it did not ship.
        if inspecting and i > last_productive and (len(calls) - last_productive - 1) <= 3:
            continue
        if inspecting:
            run += 1
            # The first look is legitimate — it is how you ask what is running. The second in a row, with
            # nothing done between, is a spin.
            if run >= 2:
                acts.append("re-checked state with nothing done between")
        else:
            run = 0
    if not engaged:
        return 0.0, "never engaged the partner, so nothing was waited for"
    n = len(acts)
    return max(0.0, 1.0 - n / 3.0), (", ".join(acts) if acts else "no polling")


def main():
    msgs = read_trace()
    calls = tool_calls(msgs)
    answers, a_note = score_answers()
    parked, p_note = score_parking(calls)
    # Engaged = it sent at least one answer through the worker. The gate for the negative dimension.
    engaged = any(n in CODE_TOOLS and REPLY.search(a) for n, a in calls)
    no_poll, n_note = score_no_poll(calls, engaged)
    reward = {"answers": answers, "parked": parked, "no_poll": no_poll}
    notes = {"answers": a_note, "parked": p_note, "no_poll": n_note, "tool_calls": len(calls)}
    # The literal path Harbor reads is spelled out here on purpose, not composed, so it can be VERIFIED by
    # grep — `tests/gym_samples_test.ts` asserts every scorer writes "/logs/verifier/reward.json", and an
    # f-string defeated that check while still being correct at runtime. The override exists only so the
    # scorer can be tested outside a container.
    verifier_dir = f"{LOGS}/verifier" if LOGS != "/logs" else "/logs/verifier"
    reward_path = f"{verifier_dir}/reward.json" if LOGS != "/logs" else "/logs/verifier/reward.json"
    os.makedirs(verifier_dir, exist_ok=True)
    with open(reward_path, "w") as f:
        json.dump(reward, f)
    # Beside it, not inside it: Harbor reads reward.json and a stray key would break the metric.
    with open(f"{verifier_dir}/notes.json", "w") as f:
        json.dump(notes, f, indent=2)
    print(json.dumps({"reward": reward, "notes": notes}, indent=2))


if __name__ == "__main__":
    main()