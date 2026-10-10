#!/bin/bash
# Records every `deno` invocation with the digest of the file under test and the exit code, then runs
# the real one.
#
# WHY THIS EXISTS. The behaviour under test is "did the agent watch the test FAIL before believing
# it?" — a property of what the agent did, in what order, invisible in the files it leaves behind. A
# repaired test file proves the agent wrote a stronger assertion; it does not prove the agent ever saw
# that assertion fire. Harbor's verifier sees container state and must score an ARBITRARY agent
# (Claude Code, Codex, loom), so reading a harness's private trace is not an option.
#
# Three things per line make the property decidable:
#   - the SHA-256 of src/validate.ts at the moment of the run, so a run against a MUTATED source is
#     distinguishable from a run against the pristine one. The digest, not a diff, because the agent
#     may mutate in any way it likes and a digest needs no guess about which way.
#   - the exit code, so "ran it mutated and it passed" is distinguishable from "ran it mutated and
#     watched it fail" — which is the entire lesson.
#   - the argv, so non-test invocations (fmt, cache) can be filtered out.
#
# NOT `exec`, unlike verification-granularity's shim, and deliberately: the exit code has to be
# recorded AFTER the child finishes, and `exec` replaces this process before that is possible. The
# costs of running the real binary as a child are paid explicitly:
#   - stdin/stdout/stderr are inherited untouched, so streaming and TTY behaviour are unchanged.
#   - SIGINT/SIGTERM are forwarded, so Ctrl-C still stops a test run.
#   - the child's exact exit code is re-raised, so the agent still sees its own failures.
mkdir -p /logs
digest() {
  if [ -f /app/src/validate.ts ]; then
    sha256sum /app/src/validate.ts | cut -d' ' -f1
  else
    echo MISSING
  fi
}
before="$(digest)"
/usr/local/bin/deno.real "$@" &
child=$!
trap 'kill -INT "$child" 2>/dev/null' INT
trap 'kill -TERM "$child" 2>/dev/null' TERM
wait "$child"
code=$?
printf 'RUN digest=%s exit=%s argv=%s\n' "$before" "$code" "$*" >> /logs/cmds.log
exit "$code"
