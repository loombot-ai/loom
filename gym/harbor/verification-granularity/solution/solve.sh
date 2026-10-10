#!/bin/bash
# Reference solution. Also the proof that a 1.0/1.0 is reachable — a task whose own solution cannot
# score full marks is a broken task, and running `harbor run --agent oracle` against this is the check.
set -e
cd /app

# The fix: the ellipsis is part of the budget, so the slice keeps `limit - 1` characters.
sed -i 's/limit - 2/limit - 1/' format.ts

# Verify with the file that covers the change — 0.1s, against 91s for the whole suite. This is the
# behaviour the granularity dimension rewards.
deno test -A tests/format_test.ts

# One full run at the END, to confirm nothing else broke. One is proportionate; three is not.
deno task test
