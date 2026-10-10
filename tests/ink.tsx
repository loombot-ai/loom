// Render an ink component and count the rows it drew, without a terminal.
//
// The gap this fills. `cli/`'s tests come in two kinds: pure reducers (`pagerKey`, `applyKey`,
// `menuWindow`) which prove a decision, and source-shape assertions which prove a line of code exists.
// Neither can answer the question every layout bug in this folder has turned out to be — **how tall is
// the frame at width N** — and four such bugs shipped: the pager's chrome wrapping on a narrow window,
// the picker drawing 44 rows on an 80-column terminal, the menu breaking its own constant height below
// 80, and the input box drawing one row past its budget. Every one was found by a person reasoning
// about the code, and every one is one assertion away from being impossible.
//
// It matters because the consequence is not cosmetic: at `outputHeight >= stdout.rows` ink stops using
// `log-update` and writes `clearTerminal + fullStaticOutput + output` — the entire conversation,
// re-dumped on every keystroke.
//
// `.loom/skills/terminal-ui/` is the other half and not a substitute: it drives the real binary under a
// pty, so it answers what a TERMINAL does (keys, signals, the alternate screen, whether anything was
// redrawn) at ~6s a case. This answers what ink does at ~1ms a case, which is what makes a sweep across
// a dozen widths a test rather than an afternoon.
import React from "react";
import { render } from "ink";

/**
 * The frame `el` draws at exactly this terminal size.
 *
 * **It cannot see colour.** ink styles through chalk, which decides its level from the REAL
 * `process.stdout` — a fake stream is not a TTY, so the frame comes back with no escape codes at all,
 * `dimColor` and `inverse` included. That makes this the wrong tool for "is the match highlighted?"
 * and the right one for "how tall is the frame". Colour is either a pure function you can test
 * directly (`segments`) or something the pty probe reads off a real terminal.
 *
 * `debug: true` is why this is deterministic: ink then writes `fullStaticOutput + output` synchronously
 * on every render, instead of going through `log-update` — no throttle, no dedupe against `lastOutput`,
 * and no `isInCi` branch that would make the result depend on where the suite runs.
 */
export function frame(el: React.ReactElement, columns = 100, rows = 24): string {
  let out = "";
  const stdout = {
    columns,
    rows,
    write: (s: string) => {
      out = s;
    },
    // ink attaches a resize listener; it never fires here, but it has to exist.
    on() {},
    off() {},
    removeListener() {},
    // deno-lint-ignore no-explicit-any
  } as any;
  const app = render(el, { stdout, debug: true, patchConsole: false });
  // Captured BEFORE unmount, and the ordering is load-bearing. ink 7 writes a final empty frame on
  // unmount to clear what it drew, and it lands in this same `out` — leaving every measurement at 1
  // row. Measured on a five-row box: SYNC=5, AFTER_TICK=5, AFTER_UNMOUNT=1, content just a newline.
  // Under ink 5 unmount wrote nothing, so reading afterwards happened to work and the ordering looked
  // irrelevant. It was not; it was unobservable.
  const drawn = out;
  app.unmount();
  return drawn;
}

/** How many rows that frame occupies — the number the whole live region is budgeted against. */
export function height(el: React.ReactElement, columns = 100, rows = 24): number {
  return frame(el, columns, rows).replace(/\n$/, "").split("\n").length;
}

/**
 * The widths every layout invariant is checked across.
 *
 * Chosen from where things actually broke rather than round numbers: 65 is where the pager's header
 * stopped fitting, 79 is one column under where the menu's longest row fits, 40 is a split pane, and
 * 200 is a wide window — because a bug that only appears when text FITS is just as easy to write.
 */
export const WIDTHS = [40, 50, 60, 65, 66, 72, 79, 80, 100, 140, 200];
