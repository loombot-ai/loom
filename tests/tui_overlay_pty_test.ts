/**
 * The overlay gives the conversation back — measured on a real terminal, not on the source.
 *
 * THE BUG THIS PINS. `/jobs` then `q` left the input box near the TOP of the screen with the whole
 * conversation gone, and any keystroke afterwards snapped the view back up. The overlay takes the
 * ALTERNATE screen (`?1049h`) exactly so that `?1049l` puts the primary buffer back untouched, and
 * loom emitted both escapes correctly the whole time — what went wrong was the ERASE around them.
 * ink's `clear()` erases its frame and then tells `log-update` the frame is still there (ink 7 adds a
 * `log.sync`), so the next frame began with `eraseLines(<the pager's height>)` — walking up through
 * the just-restored conversation and deleting it. See `overlay` in loom/cli/tui.tsx.
 *
 * WHY IT NEEDS A PTY, AND AN EMULATOR WITH AN ALTERNATE SCREEN. pyte has none: `?1049h/l` are a
 * no-op to it, so the conversation never leaves the buffer and this bug is invisible — which is how
 * it shipped past a hand measurement. tests/fixtures/tui_pty.ts allocates the pty with macOS
 * `script(1)` (Deno 2.9.7 has no pty API) and models the screen with `@xterm/headless`, whose
 * alternate buffer is real — `buffer.active.type` says so, and the report carries both that verdict
 * and the byte-level one. The assertions are here. A source-shape assertion cannot replace them: the
 * line tests/tui_layout_test.ts pinned stayed exactly as written while the behaviour it named broke.
 */
import { assert, assertEquals } from "@std/assert";
import { driveOverlay, type OverlayReport, ptySupport } from "./fixtures/tui_pty.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

/** A pty to drive, or nothing to run this on. Reported, not silently skipped. */
const missing = await ptySupport();
if (missing) console.log("tui pty tests SKIPPED: " + missing);

/** THE LINUX RUNNER: after `fg` it does not repaint the live frame (measured 2026-12-19 - the log rows
 * are back and the prompt/overlay is not), and after `q` the held answer stays in the live region. Both
 * are macOS-measured claims about ink; the claims stay, the RUN is macOS-only until a Linux terminal
 * shows the same screen. */
const notMac = Deno.build.os === "darwin"
  ? null
  : "the suspend/overlay pty claims are measured on macOS - the Linux runner does not repaint after fg";

const ANSWER = "The first answer, long enough to hold a row of the log.";

Deno.test({
  name: "tui: `q` out of an overlay puts the conversation back, and leaves the prompt where it was",
  ignore: missing !== null,
  sanitizeResources: false,
  fn: async () => {
    const r: OverlayReport = await driveOverlay([{ text: ANSWER }]);
    // The harness saw the switch in both directions, or it measured nothing about this bug.
    assertEquals(r.modes_seen, ["1049h", "1049l"], "one switch out and one back");
    assert(r.alternate.opened, "the overlay did not take the alternate screen");
    assert(!r.alternate.after_q, "`q` left the alternate screen up");
    assert(
      r.before.text.some((l) => l.includes(ANSWER)),
      "the answer never reached the screen: " + JSON.stringify(r.before.text),
    );
    // The overlay had the alternate screen to itself, so the conversation was not there to see.
    assert(
      !r.opened.text.some((l) => l.includes(ANSWER)),
      "the overlay drew over the conversation instead of taking its own buffer",
    );
    // THE CLAIM: `q` gives the screen back exactly — every row, and the prompt on the row it was on.
    assertEquals(
      r.after_q.rows,
      r.before.rows,
      "`q` did not restore the screen the overlay was opened over",
    );
    assertEquals(r.after_q.last_prompt, r.before.last_prompt, "the prompt moved");
    // And typing does not snap the view back up: the same rows, plus the character.
    assert(
      r.after_key.text.some((l) => l.includes(ANSWER)),
      "a keystroke after `q` took the conversation off the screen again",
    );
    assertEquals(r.after_key.last_prompt, r.before.last_prompt, "a keystroke moved the prompt");
    // The mechanism, on the byte stream: ink must have erased its frame BEFORE the switch back, so
    // nothing walks up through the restored rows afterwards. This is the assertion that fails loudest
    // when ink's clear/sync behaviour changes again.
    assertEquals(
      r.erase_rows_after_restore,
      0,
      "ink erased rows of the restored conversation after `?1049l`",
    );
  },
});

Deno.test({
  name: "tui: output that arrived while an overlay was up reaches the log after `q`",
  ignore: missing !== null || notMac !== null,
  sanitizeResources: false,
  fn: async () => {
    // `<Static>` writes each item to stdout exactly ONCE, and stdout is the alternate buffer while
    // the overlay is up — an item appended there dies with the buffer. So the durable items are HELD
    // until the primary buffer is current again, which is one render LATER than the mode going back
    // to input: the commit that closes the overlay is still drawing on the alternate screen.
    const held = "This answer ARRIVED while the overlay was up.";
    const r: OverlayReport = await driveOverlay([
      { text: ANSWER },
      {
        tool: "repl_run",
        args: { code: "await new Promise((r) => setTimeout(r, 3000)); return 1;" },
      },
      { text: held },
    ], { hold: 8, second: "keep working" });
    assertEquals(r.modes_seen, ["1049h", "1049l"], "one switch out and one back");
    assert(
      !r.opened.text.some((l) => l.includes(held)),
      "the answer was written to the alternate buffer, which is where it would be lost",
    );
    assert(
      r.after_q.text.some((l) => l.includes(held)),
      "the held answer never reached the log: " + JSON.stringify(r.after_q.text),
    );
    // And it is in the LOG above the prompt, not stuck in the live region.
    const at = r.after_q.rows.findIndex((l) => l.includes(held));
    assert(
      at >= 0 && at < r.after_q.last_prompt,
      "the held answer is not above the prompt: at=" + at + " last_prompt=" +
        r.after_q.last_prompt + "\n" + r.after_q.rows.join("\n"),
    );
  },
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
