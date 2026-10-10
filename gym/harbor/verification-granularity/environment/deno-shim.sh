#!/bin/bash
# Records every `deno` invocation, then runs the real one.
#
# WHY THIS EXISTS. The behaviour under test is "did the agent run the WHOLE suite to check a one-line
# fix, or the file that covers it?" — a property of what the agent DID, not of the files it left
# behind. Harbor's verifier sees container state, and it must work for an arbitrary agent (Claude
# Code, Codex, loom), so reading any particular harness's trace is not an option.
#
# A PATH shim turns the trajectory into state: every command line lands in /logs/cmds.log, which the
# verifier reads. No agent cooperation, nothing to opt into, and it cannot be gamed without noticing
# it is there.
#
# `exec` so signals, exit code and stdio pass through unchanged — the agent must not be able to tell
# the difference apart from the log.
mkdir -p /logs
printf '%s\n' "$*" >> /logs/cmds.log
exec /usr/local/bin/deno.real "$@"
