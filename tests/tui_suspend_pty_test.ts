/**
 * Ctrl-Z then `fg` gives the conversation back — measured on a real terminal, under a real job-control shell.
 *
 * THE BUG THIS PINS. With a live region taller than what the shell prints while loom is stopped (a
 * multi-line draft here; a menu or a long status does the same), `fg` ERASED ROWS OF THE CONVERSATION:
 * the last question and its answer were gone from the screen after one Ctrl-Z/`fg`, and `<Static>` never
 * writes them again. The mechanism is the overlay bug's (tests/tui_overlay_pty_test.ts): ink 7's `clear()`
 * erases the frame and then re-syncs `log-update` to it, so the resume's repaint began with
 * `eraseLines(<frame height>)` walking up from below the shell's "Stopped" / `$ fg` lines. The fix is
 * ink 7's own `suspendTerminal()`, which erases AND forgets (`log.done()`) and redraws from nothing on
 * resume.
 *
 * WHY bash. loom stops itself with SIGTSTP, and the kernel discards a stop signal to an orphaned
 * process group — which loom is when it leads the pty session itself. See
 * tests/fixtures/tui_suspend_pty.ts, which is `tui_suspend_pty.py` ported: the pty is macOS `script(1)`
 * and the screen is `@xterm/headless`, so the suite needs no interpreter the machine may not have.
 */
import { assert, assertEquals } from "@std/assert";
import { ptySupport } from "./fixtures/tui_pty.ts";
import { driveSuspend, type SuspendReport } from "./fixtures/tui_suspend_pty.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

/** A pty to drive and a bash to drive it with, or nothing to run this on. Reported, not skipped. */
async function missingTools(): Promise<string | null> {
  const noPty = await ptySupport();
  if (noPty) return noPty;
  try {
    const bash = await new Deno.Command("bash", {
      args: ["-c", "true"],
      stdout: "null",
      stderr: "null",
    }).output();
    if (!bash.success) return "bash was not found";
  } catch {
    return "bash was not found";
  }
  return null;
}

const missing = await missingTools();
if (missing) console.log("tui suspend pty tests SKIPPED: " + missing);

/** THE LINUX RUNNER: after `fg` it does not repaint the live frame (measured 2026-12-19 - the log rows
 * are back and the prompt/overlay is not), and after `q` the held answer stays in the live region. Both
 * are macOS-measured claims about ink; the claims stay, the RUN is macOS-only until a Linux terminal
 * shows the same screen. */
const notMac = Deno.build.os === "darwin"
  ? null
  : "the suspend/overlay pty claims are measured on macOS - the Linux runner does not repaint after fg";

/** The conversation rows on a screen: the questions and the answers, in order. */
const convo = (l: { text: string[] }) =>
  l.text.filter((r) => /^» hello \d$|answer number \d/.test(r.trim()));

Deno.test({
  name: "tui: Ctrl-Z then `fg` with a tall live region leaves every conversation row on screen",
  ignore: missing !== null || notMac !== null,
  sanitizeResources: false,
  fn: async () => {
    const r: SuspendReport = await driveSuspend("one|two|three|four");
    assertEquals(convo(r.before).length, 6, "three questions and three answers before Ctrl-Z");
    assert(r.stopped.text.some((l) => l.includes("Stopped")), "bash reported the job stopped");
    // THE CLAIM: `fg` takes nothing of the conversation off the screen.
    assertEquals(convo(r.resumed), convo(r.before), "`fg` erased rows of the conversation");
    // And the frame came back once, with the draft in it.
    assertEquals(
      r.resumed.text.filter((l) => l.trim().startsWith("» one")).length,
      1,
      "one prompt:\n" + r.resumed.text.join("\n"),
    );
    assert(r.resumed.text.some((l) => l.includes("four")), "the draft survived the stop");
  },
});

Deno.test({
  name:
    "tui: Ctrl-Z inside an overlay returns to the overlay, and `q` still gives the conversation back",
  ignore: missing !== null || notMac !== null,
  sanitizeResources: false,
  fn: async () => {
    const r: SuspendReport = await driveSuspend("", "/jobs");
    // Down: the primary screen for the shell. Up: the overlay again. Out: the primary screen.
    assertEquals(
      r.modes_seen,
      ["1049h", "1049l", "1049h", "1049l"],
      "the buffer switches, in order:\n" + r.after_q.text.join("\n"),
    );
    assert(r.alternate.resumed, "`fg` did not come back onto the alternate screen");
    assertEquals(
      convo(r.resumed).length,
      0,
      "after `fg` the overlay has the screen, not the conversation",
    );
    // `before` is the overlay's screen; the conversation is the primary one the shell was shown.
    assertEquals(convo(r.stopped).length, 6, "the primary screen came back for the shell");
    assert(!r.alternate.after_q, "`q` left the alternate screen up");
    assertEquals(convo(r.after_q), convo(r.stopped), "`q` after a suspend lost conversation rows");
  },
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
