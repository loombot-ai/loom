# software-engineering: tests that lie, hang, or need a seam

Part of the `software-engineering` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## A mutation run owns the tree

Mutate, run, restore, and **verify the restore** in ONE action, with nothing else writing that tree until it
finishes. The discipline of breaking a guard to prove a test is worth keeping is already here; what it needs
is exclusivity, because a half-finished mutation is indistinguishable from a bug you introduced on purpose.

If a mutant leaves the suite HANGING rather than failing, that counts as killed — but fix the hang too, for
the reason in the next section.

## A workaround in a TEST deserves the same scepticism as one in production code

Measured: a 181-line loopback proxy existed in a test suite because "the client cannot send that header". One
live probe against the real thing showed the constructor takes an options bag and sends the header in it. The
proxy was careful, well commented, and unnecessary.

**Measure the constraint before you engineer around it.** And note why the tests could not have told you: a
workaround that works looks exactly like a workaround that was needed. Nothing about the suite passing is
evidence either way — only going and checking the claim is.

## A test that HANGS is worse than one that fails

`await new Promise((r) => sock.addEventListener("open", r))` has no bound, and a test runner usually has no
default timeout either. So a REFUSED connection is indistinguishable from a slow one: the suite prints "has
been running for over 4m" and names nothing. A failing test tells you what is wrong; a hanging test tells you
only that someone must eventually kill it.

Every wait gets a bound, and the bound's message names the likely cause — "never opened within 5000ms; a
REFUSED handshake looks like this". Measured after adding one: the same defect that hung for four minutes
failed 8 tests in 60 MILLISECONDS.

## Two failures that never throw

Neither announces itself: there is no exception to read, and a wrong result has exactly the shape of a
right one.

- **Driving a browser through an external driver (WebDriver / safaridriver).** The script handed to
  `execute/sync` is wrapped as a function BODY, so an IIFE with no outer `return` comes back as `null` —
  which reads as "that element is not there". Three Safari runs were spent on a panel that was present the
  whole time. Read `driving-a-browser-over-webdriver` before you believe a driver's negative.
- **A module imported by URL is cached for the life of the PROCESS.** After an edit, re-importing it in
  the same process serves the bytes from before the edit: your fix measures as not working and the harness
  serves the old page. Read `a-module-imported-by-url-is-cached` for the fixes that work and for the
  freshness flag to return beside every measurement.

Both are caught the same way — measure something whose answer you already know, before you believe the
part you do not.

## A test seam is justified when removing it would create a production risk

**The bar this week was "none", and three seams were deleted for it** (`psSpawn`, `backoffClock`, the `snapshot`
option on `pruneRuns`). **But "none" is the bar for a seam that exists so a test can reach in.** A seam that exists
because the SAFE production shape is the seam is a different thing, and it should be named as one.

**The case, 2026-12-18 (`loom/providers/config.ts:885` `clearProviderRegistry`):** it is an exported module-level
reset with no production caller, and its own comment says "For a TEST". The PR that left it argued that making
`registerProviders` replace the key names would let a **removed entry's credential reach a child process** - so the
reset is the shape that keeps a stale key from outliving its entry.

**So the test is not "is there a test-only export" but "what breaks if it is removed":**

- **Removing it makes a test reach into internals** → the seam is the problem; delete it and move the test to a real
  boundary (a fake server, a child process on `PATH`, a fake clock over shipped numbers).
- **Removing it makes production unsafe** → the seam is the safe shape; keep it, and say in its comment WHY, so the
  next reader does not delete it for consistency.

**And the honest description is part of the fix**: an export whose only caller is a test should say so in one line,
rather than being described as part of the API.
