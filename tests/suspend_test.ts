// Ctrl-Z / `fg`: what ink 7 remembers about its frame across the stop, and what that costs the screen.
//
// The fast-lane half of tests/tui_suspend_pty_test.ts, which is the EVIDENCE (a real pty, a real bash, the
// real loom): this is the mechanism, small enough to read. `eraseLines` is relative to the cursor, so an erase
// written after the shell has printed "Stopped" / `$ fg` walks up through the shell's rows — and, when the
// live region is taller than those, through the CONVERSATION above them.
//
// This file modelled ink 5.2.1 until 2026-09-25, where `clear()` zeroed the line count, so "clear before
// the stop, repaint on resume" was safe. ink 7 (3bf7063, 2026-09-15) follows `log.clear()` with
// `log.sync(<the frame>)`: the count comes back, and the resume's repaint (`writeToStdout`, which begins
// with `log.clear()`) erased the frame's height from the wrong place. The model passed for ten days while
// the terminal lost rows; it is ink 7.1.1's log-update below, and it is wired to `tui.tsx`'s source.
import { assert, assertEquals } from "@std/assert";

const src = await Deno.readTextFile(new URL("../loom/cli/tui.tsx", import.meta.url));

/** What `tui.tsx` does around the stop, read from its source rather than restated here. */
function wiring() {
  const suspend = src.slice(
    src.indexOf("const suspend = () =>"),
    src.indexOf("useEffect(() => {", src.indexOf("const suspend = () =>")),
  );
  const resume = src.slice(
    src.indexOf("const onCont = () =>"),
    src.indexOf('addSignalListener("SIGCONT"'),
  );
  assert(suspend.includes("ctl.stop()"), "suspend must stop the process");
  return {
    // ink 7's suspendTerminal(): log.clear() + log.done() before, log.reset() + a fresh render after.
    handsOver: suspend.includes("suspendTerminal()") && resume.includes(".resume()"),
    // What it replaced: ctl.clear() (log.clear() + log.sync(frame)) before, writeToStdout("") after.
    clearsWithCtl: suspend.includes("ctl.clear?.()"),
  };
}

/**
 * `ansiEscapes.eraseLines`, ansi-escapes 7.3.0 — the reason this bug exists.
 *
 * n-1 x (erase row, cursor UP one) then erase row, cursor to column 0. Every motion is RELATIVE, so
 * what it deletes depends entirely on where the cursor is when it is written.
 */
const eraseLines = (count: number) => {
  let clear = "";
  for (let i = 0; i < count; i++) clear += "\x1b[2K" + (i < count - 1 ? "\x1b[1A" : "");
  if (count) clear += "\x1b[G";
  return clear;
};

/** ink 7.1.1's `log-update`, the four methods that decide the line count (cursor handling left out). */
function logUpdate(stream: { write: (s: string) => void }) {
  let previousLineCount = 0;
  let previousOutput = "";
  const render = (str: string) => {
    if (str === previousOutput) return;
    previousOutput = str;
    stream.write(eraseLines(previousLineCount) + str);
    previousLineCount = str.split("\n").length;
  };
  render.clear = () => {
    stream.write(eraseLines(previousLineCount));
    previousOutput = "";
    previousLineCount = 0;
  };
  /** THE ink 7 ADDITION that ink's own `clear()` calls: the frame is counted as on screen again. */
  render.sync = (str: string) => {
    previousOutput = str;
    previousLineCount = str.split("\n").length;
  };
  render.done = () => {
    previousOutput = "";
    previousLineCount = 0;
  };
  return render;
}

/**
 * Just enough terminal to have row geometry: erase-row, cursor-up, cursor-to-column-0, newline.
 *
 * The CSI pattern is composed from a named `ESC` rather than written as a literal, the same way
 * `editor.ts` does it: ESC *is* the control character being matched, so a regex literal trips
 * `no-control-regex` and a named constant says what the byte is where a lint ignore would not.
 */
const ESC = String.fromCharCode(27);
const CSI = new RegExp(`^${ESC}\\[([0-9]*)([A-Za-z])`);

function terminal(rows = 24) {
  const grid: string[] = Array.from({ length: rows }, () => "");
  let r = 0, c = 0;
  return {
    write(s: string) {
      let i = 0;
      while (i < s.length) {
        const m = s[i] === ESC ? CSI.exec(s.slice(i)) : null;
        if (m) {
          const n = m[1] === "" ? 1 : parseInt(m[1], 10);
          if (m[2] === "K" && m[1] === "2") grid[r] = "";
          else if (m[2] === "A") r = Math.max(0, r - n);
          else if (m[2] === "G") c = 0;
          i += m[0].length;
          continue;
        }
        if (s[i] === "\n") {
          r++;
          c = 0;
          if (r >= grid.length) {
            grid.shift();
            grid.push("");
            r--;
          }
          i++;
          continue;
        }
        if (s[i] === "\r") {
          c = 0;
          i++;
          continue;
        }
        const row = grid[r];
        grid[r] = (row + " ".repeat(Math.max(0, c - row.length))).slice(0, c) + s[i];
        c += 1;
        i++;
      }
    },
    screen: () => grid.map((l) => l.replace(/\s+$/, "")),
  };
}

/** The conversation: what `<Static>` wrote once, and what must still be on screen after `fg`. */
const CONVO = "» hello 1\n\nanswer 1\n\n» hello 2\n\nanswer 2\n";
/** A TALL live region — a four-line draft — so its height exceeds what the shell prints. */
const FRAME = "\n  idle\n\n» one\n  two\n  three\n  four\n";
/** What the shell prints between the stop and the SIGCONT. */
const SHELL = "[1]+  Stopped                 loom\n$ fg\nloom\n";

/** One Ctrl-Z / `fg` cycle, done the way `o` says. */
function cycle(o: { handsOver: boolean }) {
  const t = terminal();
  const log = logUpdate(t);
  t.write(CONVO);
  log(FRAME);
  if (o.handsOver) {
    log.clear(); // suspendTerminal(): beginSuspend
    log.done();
  } else {
    log.clear(); // ink 7 Ink.clear()
    log.sync(FRAME);
  }
  t.write(SHELL); // stopped: the shell owns the screen
  if (o.handsOver) {
    log.done(); // endSuspend: log.reset(), lastOutput emptied, render from nothing
    log(FRAME);
  } else {
    log.clear(); // writeToStdout(""): clear, write nothing, restore the last output
    log(FRAME);
  }
  return t.screen();
}

const answers = (screen: string[]) => screen.filter((l) => /^(» hello|answer) \d$/.test(l));

Deno.test("suspend: tui.tsx hands the terminal over with ink 7's suspendTerminal(), not ctl.clear()", () => {
  const w = wiring();
  assert(w.handsOver, "suspend calls suspendTerminal() and SIGCONT calls resume()");
  assert(!w.clearsWithCtl, "ctl.clear() before the stop leaves ink 7 counting the frame");
});

Deno.test("suspend: handing over keeps every conversation row, and draws one frame", () => {
  const screen = cycle({ handsOver: wiring().handsOver });
  assertEquals(
    answers(screen),
    ["» hello 1", "answer 1", "» hello 2", "answer 2"],
    screen.join("\n"),
  );
  assertEquals(screen.filter((l) => l.startsWith("» one")).length, 1, "one prompt");
  assert(screen.some((l) => l.includes("Stopped")), "the shell's own lines are left alone too");
});

Deno.test("suspend: the counter-check — ctl.clear() then a repaint erases conversation rows under ink 7", () => {
  // So the test above cannot pass by modelling a terminal that never loses anything.
  const screen = cycle({ handsOver: false });
  assert(
    answers(screen).length < 4,
    "the old path must lose rows here, or this model proves nothing",
  );
});
