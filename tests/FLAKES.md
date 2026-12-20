# The flakes that are still OPEN

The owner's list: a test that failed in CI or in a full `deno task test:all` WITHOUT a code change in its
subject. **A row is here while it is open, and it leaves when it is fixed** - the fix is in git, and the
lasting rule is in `tests/AGENT.md` ("Waiting is what goes red, and it is never the machine", and the
store bullet under "ONE process, N isolates"): that file is where to read WHY a red like these happens,
and it is not repeated here.

## Open

- **`tests/shutdown_cascade_test.ts` — a timing failure under the full suite, NOT ATTRIBUTED.** Reported
  from a loaded full run without the failing assertion's text, and nothing on this box recorded it (no
  failure for this file in `.loom/test-timings/`), so what follows is what could be verified from the CODE.
  Two waits in that file were the machine's, and both are fixed:
  - `shell.start(); await new Promise((r) => setTimeout(r, 400)); assert(shell.pid, ...)` — a fixed 400 ms
    sleep for a process to EXIST. `ShellWorker.start()` returns before `spawn()` runs (`#run` is async), so
    the pid arrives after the call and the sleep was a guess at the load; it now waits for the pid (`until`).
  - `const last = printed[printed.length - 3].line` — an INDEX into the lines the report printed, whose
    count depends on whether the stall timer's interim tree fired at `stallMs: 100`, a fact about the
    machine. It now finds the closing line by what the line says.

  If the red was neither of these, the assertion's own text is what is needed to go further. The one
  wall-clock bound left in that file is the non-vacuity floor `assert((tmp.ms ?? 0) > 200)` — 40,000 files
  against a measured ~210-290 ms on the Linux runner — which can only red on a machine FAST enough to
  finish the removal inside the floor.
