#!/bin/bash
# Records WHEN each `deno` invocation started and ended, then runs the real one.
#
# WHY THIS EXISTS. The behaviour under test is "were two independent slow things started together, or
# paid for one after the other?" — a property of timing, invisible in the files the agent leaves
# behind. Harbor's verifier sees container state and must score an arbitrary agent (Claude Code,
# Codex, loom), so reading a harness's own trace is not an option. Timestamped log lines turn "did
# these overlap" into state the verifier can read.
#
# NOT `exec`, unlike the sibling task's shim, and the difference is deliberate: an END line cannot be
# written after `exec` replaces this process. So the real binary runs as a CHILD and the exit code is
# propagated by hand. The costs of that are paid explicitly:
#   - stdin/stdout/stderr are inherited untouched, so streaming and TTY behaviour are unchanged.
#   - SIGINT/SIGTERM are forwarded to the child, so Ctrl-C still stops a test run.
#   - the child's exact exit code is re-raised, so the agent still sees its own failures.
mkdir -p /logs
now() { date +%s.%N; }
printf 'START %s %s\n' "$(now)" "$*" >> /logs/timeline.log
/usr/local/bin/deno.real "$@" &
child=$!
trap 'kill -INT "$child" 2>/dev/null' INT
trap 'kill -TERM "$child" 2>/dev/null' TERM
wait "$child"
code=$?
printf 'END %s %s\n' "$(now)" "$*" >> /logs/timeline.log
exit "$code"
