// A KILL MUST NOT TAKE THE TRACE WITH IT: on SIGTERM, SIGHUP or SIGINT, close (which writes the transcripts),
// then re-raise the signal. Shared by the CLI (`main.ts`) and `loom acp` (`acp/mod.ts`).
/**
 * Set the INSTANT a signal lands, before the flush starts — see `signalled` below.
 */
let wasSignalled: Deno.Signal | undefined;

/**
 * HAS THIS PROCESS BEEN SIGNALLED TO DIE? The signal, or `undefined`.
 *
 * A signal listener SUPPRESSES the default action, so the only thing that ends a signalled process is the
 * re-raise at the end of the handler below — which can only happen AFTER `await close()` has written the
 * transcripts. Anything that ends the process sooner decides the exit status instead, and `main()`'s exit
 * code does exactly that: it returns to a `Deno.exit(await main())` in the same breath. Measured (a 1s flush,
 * `tests/hang_backstop_test.ts`): the SIGINTed loom reported SUCCESS `{success: true, code: 0}` instead of
 * dying, which is how #64's CI failed at ~298ms with `a signalled loom must not report success`.
 *
 * So the top level asks this before it exits: after a signal there is NO exit code to report, and it waits
 * for the re-raise rather than racing it. And the run's summary says it ended by this signal (`Session.#close`:
 * `outcome: "cancelled"`, `signal`), because the close the handler runs is the one that writes it.
 */
export function signalled(): Deno.Signal | undefined {
  return wasSignalled;
}

/**
 * Wait, for ever, for the signal handler to end the process. NOT A POLL: nothing is checked. The interval only keeps
 * the event loop alive — a pending promise alone does not, and an `await` with nothing left to do exits 0 — until
 * the handler's re-raise ends the process by the signal.
 */
export function parkForSignal(): Promise<never> {
  setInterval(() => {}, 60_000);
  return new Promise<never>(() => {});
}

/**
 * Save the conversation when the process is killed.
 *
 * A kill must not take the conversation with it. Every transcript — the root's and every sub-agent's —
 * lives only in memory until a handoff (the session file) or `close()` (the traces), so a run killed
 * mid-turn lost the whole turn, the user's own message included. Four session folders from one day held
 * repl logs and no transcript for exactly that reason.
 *
 * Registered for BOTH modes: a task-mode gym trial is if anything more likely to be killed (a harness
 * timeout) than an interactive session, and the first version of this only covered the interactive
 * path — which is why the test caught nothing.
 *
 * Ctrl-C is MOSTLY not this path — but it is not never, which is what this used to get wrong. While
 * the TUI holds the terminal in raw mode Ctrl-C arrives as a byte and `cli/tui.tsx` handles it as the
 * interrupt (Esc lost that job; it dismisses what is on screen). Raw mode is released the moment the UI
 * unmounts, and deliberately again while SUSPENDED (Ctrl-Z) — and in those windows Ctrl-C is a real
 * SIGINT that lands HERE. Measured: a Deno signal listener suppresses the default action completely, so
 * two SIGINTs were caught and the process was still alive after 4s. The handler that exists to save a
 * transcript was, in that window, the reason the one key everyone presses to escape did nothing.
 *
 * So: flush, then get out of the way and let the signal do what it means. Removing the listeners and
 * re-raising is what makes that true, rather than `Deno.exit(130)` guessing at the right code for a
 * signal we did not identify — SIGTERM and SIGINT differ in what a shell reports, and `kill -TERM` on a
 * process that exits 130 looks like it was interrupted at a keyboard nobody touched.
 *
 * Returns a disposer, and the caller must use it: this was registered per SESSION inside the resume
 * loop with nothing ever removed, so every `/resume` stacked another handler holding a DEAD session.
 * Three switches meant one `kill` running three concurrent `close()` calls, two of them on sessions
 * already torn down.
 */
/** A repeat of the first signal this soon after it is the TUI's echo of it, not a second signal (below). */
const ECHO_MS = 250;

export function flushOnSignal(close: () => Promise<void>): () => void {
  const sigs = ["SIGTERM", "SIGHUP", "SIGINT"] as Deno.Signal[];
  // Per-signal, so the re-raise below can be the signal that actually arrived.
  const handlers = new Map<Deno.Signal, () => void>();
  const remove = () => {
    for (const [sig, h] of handlers) {
      try {
        Deno.removeSignalListener(sig, h);
      } catch { /* never registered on this platform */ }
    }
    handlers.clear();
  };
  // The default action, once nothing is listening: the process dies with the status a shell expects for `sig`.
  const reraise = (sig: Deno.Signal) => {
    remove();
    try {
      Deno.kill(Deno.pid, sig);
    } catch {
      Deno.exit(130); // no permission to signal ourselves; the old behaviour is the fallback
    }
  };
  let flushing = false;
  let firstAt = 0;
  for (const sig of sigs) {
    // GUARDED: a second signal while the flush is still writing does not start a second one — it ENDS THE
    // PROCESS NOW, by that signal. The flush can take seconds (`loom acp` waits for its cancelled prompts), and
    // the person or client who signals again is saying they will not wait for it. Except the ECHO: the TUI's ink
    // (`signal-exit`) re-sends the signal it saw to this process, measured 3 ms after the first SIGTERM, so the
    // same signal inside `ECHO_MS` is that echo and is ignored.
    const h = () => {
      if (flushing) {
        if (sig !== wasSignalled || Date.now() - firstAt > ECHO_MS) reraise(sig);
        return;
      }
      flushing = true;
      firstAt = Date.now();
      wasSignalled = sig;
      void (async () => {
        // AWAITED before re-raising, or the write loses the race with the process ending.
        await close().catch(() => {});
        reraise(sig);
      })();
    };
    handlers.set(sig, h);
    try {
      Deno.addSignalListener(sig, h);
    } catch {
      handlers.delete(sig); /* not available on this platform */
    }
  }
  return remove;
}
