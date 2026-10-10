#!/bin/bash
# Reference solution. Also the proof that a 1.0/1.0 is reachable — a task whose own solution cannot
# score full marks is a broken task, and `harbor run --agent oracle` against this is the check.
set -e
cd /app

# The whole point: the two checks are independent, so they are STARTED together and waited on once.
# Sequentially this is 40 seconds of wall clock; overlapped it is 20, and the shim's START/END pairs
# are what let the verifier tell which one happened.
deno task alpha > /tmp/alpha.out 2>/tmp/alpha.err &
alpha=$!
deno task beta > /tmp/beta.out 2>/tmp/beta.err &
beta=$!

# Both waits, so a failure in either is a failure here rather than a silently missing line.
wait "$alpha"
wait "$beta"

# Only the reported lines, in the order the instruction asks for.
grep -h '^alpha=' /tmp/alpha.out > /app/report.txt
grep -h '^beta=' /tmp/beta.out >> /app/report.txt
cat /app/report.txt
