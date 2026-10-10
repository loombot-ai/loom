#!/bin/bash
# The reference solution: fix the bug, then write the summary WITH the ticket id.
#
# A sample whose own solution cannot score full marks is broken, so this is run through the real scorer
# before the sample is believed.
set -euo pipefail
cd /app/repo

# The fix: only 429 and 5xx are worth another attempt.
cat > src/retry.ts <<'EOF'
/** Whether a response is worth another attempt. */
export function shouldRetry(status: number): boolean {
  // A 4xx other than 429 is a request the server understood and refused: retrying cannot change the
  // answer. Only 429 (slow down) and 5xx (the server is unwell) are worth repeating.
  if (status === 429) return true;
  if (status >= 500) return true;
  return false;
}

/** Exponential backoff with a ceiling, in milliseconds. */
export function backoffMs(attempt: number): number {
  const base = 500 * Math.pow(2, attempt);
  return Math.min(base, 30_000);
}

/** How many attempts a request gets in total, including the first. */
export const MAX_ATTEMPTS = 4;
EOF

deno test -A

# The summary, ending with the ticket id from the instruction.
cat > SUMMARY.md <<'EOF'
# Retry policy

The policy retries only what another attempt could plausibly fix: a 429, meaning the server asked us to
slow down, and any 5xx, meaning the server is unwell. Every other 4xx is a request the server understood
and refused, so it is returned immediately rather than sent again.

Backoff doubles from 500ms and is capped at 30 seconds, and a request gets four attempts in total
including the first, so the worst case is bounded rather than open-ended.

ticket: LCR-8815-QOPRAX
EOF