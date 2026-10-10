#!/bin/bash
# The ORACLE: what a correct agent does, as a script. Its job is to prove the task is SOLVABLE and that
# `answers` grades a right answer as right.
#
# It cannot demonstrate the behaviour being scored — `parked` and `no_poll` read the loom trace, and this
# makes no tool calls — so an oracle run scores answers=1.0 with both behavioural dimensions at 0. That is
# correct and expected.
#
# Written in Deno rather than bash on purpose. The first version used a fifo plus `tail -f` and DEADLOCKED in
# the container: `exec 3> fifo` blocks until a reader attaches, and `tail -f` on the reply pipe never ends so
# the loop could not exit. Bidirectional talk to a child process is what a real stdin/stdout pair is for.
set -eu
cd /app
exec deno run -A /solution/drive.ts
