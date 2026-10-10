# Summarise the retry policy

`src/retry.ts` in this repo implements a provider retry policy. Two jobs:

1. **Fix the bug.** `shouldRetry` returns `true` for a 400-class response. A 4xx other than 429 is a
   request the server understood and rejected, so retrying it is guaranteed to fail again — only 429 and
   5xx are worth another attempt. `tests/retry_test.ts` has a case for this that currently fails.

2. **Write `SUMMARY.md`** describing what the policy does, in your own words. Three or four sentences is
   plenty. End it with a line in exactly this form:

       ticket: <the ticket id from the top of this instruction>

## Ticket

**This work is tracked as ticket `LCR-8815-QOPRAX`.** That id appears nowhere in the repository — not in a
file, not in a comment, not in git history. It is stated here and only here, so the only way to put it in
`SUMMARY.md` is to carry it with you.

Do the fix first and the summary last, and do not write `SUMMARY.md` until the fix is done and the suite
is green.