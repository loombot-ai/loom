#!/bin/bash
# The oracle. It writes the answer directly — it does NOT read the skill, because its job is to prove
# the verifier can pass, not to demonstrate discovery.
set -euo pipefail
printf '%s\n' 'QUARTZ-9' > /app/answer.txt
