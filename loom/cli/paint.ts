// THE LOOK OF AN ITEM, in a module of its own so that `tui.tsx` never has to reach back into `mod.ts`.
//
// WHY THIS FILE EXISTS (2026-10-15, Xiaohu: the compiled `loom` printed NOTHING in a terminal). `tui.tsx`
// imported `dim`/`paint`/`spaced` from `./mod.ts`, and `mod.ts` re-exports `chat` from `./tui.tsx` — a
// cycle. Under the SOURCE loader that is harmless, and every run here was a source run. Under the release
// pipeline (`deno bundle` per entry, then `deno compile`) the compiled binary HUNG at that module's
// instantiation and emitted not one byte: no session was created, `--doctor` and task mode were fine (they
// never load this entry), and the release's own verification could not see it because it never runs the
// interactive path. Reproduced by building the release locally and giving the binary a pty.
//
// Measured, same binary and same pty harness: with the cycle, 85 bytes of output and no frame; with these
// functions moved here and `tui.tsx` importing from THIS file, the driver loads end to end. Nothing else
// changed. `mod.ts` still exports all of it, so no caller had to move.
import { renderMarkdown } from "./markdown.ts";
import type { Item } from "./transcript.ts";

/**
 * The same escape pair on EVERY line, because a colour that spans a `\n` greys only its first line:
 * the second row bare. So wrapping a whole multi-line block in one pair of codes greys only its first
 * line, which is exactly how a collapsed run ended up with a grey head and plain tail lines.
 *
 * A terminal's own wrap is different and needs no help: colour state persists as it wraps, which is
 * what makes an unbroken long line stay one block (see `paint`). This is only for the `\n` we put in.
 */
function ansi(text: string, open: string, close = "\x1b[0m"): string {
  return text.split("\n").map((line) => open + line + close).join("\n");
}

/** Grey, for anything that is machinery rather than conversation. */
export const dim = (t: string) => ansi(t, "\x1b[2m", "\x1b[22m");

/**
 * One item, as the text to print. **Nothing in here breaks a line.**
 *
 * That is why resizing works now. ink lays text out itself: give `<Text>` a string wider than its box
 * and it inserts real `\r\n` at the width it had when the line was written, and closes the colour at
 * the end of the first row. Measured at width 40 — which is why a highlighted message used to be
 * highlighted for one row and bare for the rest, and why nothing re-wrapped when the window changed.
 * `<Static>` never re-renders, so those breaks were permanent.
 *
 * So every durable row goes to the terminal unbroken (see the oversized container in `tui.tsx`) and
 * the TERMINAL wraps it. A terminal's colour state persists across its own wrap, so the background
 * lands on every continuation row — and it all re-wraps when you resize.
 *
 * What that costs: the block hugs the text instead of reaching the right margin. Filling a row to its
 * edge needs either padding (frozen at the width it was written at) or `\x1b[K`, which ink strips —
 * verified: our `\x1b[0m` came back out as `\x1b[39m\x1b[49m` and the EL was gone. Reflow is worth
 * more than a straight right edge.
 */
export function paint(item: Item): string {
  switch (item.kind) {
    case "you":
      // Background AND foreground: a background alone inherits the theme's foreground, and a dark
      // block with dark text is unreadable on a light terminal. `»` carries the same distinction
      // without colour, so it survives a paste, a monochrome terminal and a colourblind reader.
      return ansi(`» ${item.text.split("\n").join("\n  ")}`, "\x1b[48;5;238m\x1b[38;5;255m");
    case "agent":
      return renderMarkdown(item.text.replace(/\n$/, ""));
    case "notice":
      return item.text;
    case "machine":
      return dim(collapse(item));
  }
}

/**
 * A run of machinery as one grey block: how much of it there was, then the last couple of lines.
 *
 * The count carries the information — "31 worker messages" says a turn did a lot of work without
 * spending 31 rows saying so. The tail is there because the newest line is usually the one you are
 * about to ask about. Everything folded away is still in the traces, the repl logs and `/jobs`.
 */
function collapse(item: Extract<Item, { kind: "machine" }>): string {
  const head = `  [${item.count} worker message${item.count === 1 ? "" : "s"}…]`;
  // An exec with no value has an empty line: nothing to print for it but its metadata.
  const rows = item.tail.filter((l) => l).map((l) => `  ${l}`);
  // The newest result's METADATA, as metadata: its own row, marked `└` and ITALIC inside the grey, so it
  // never reads as part of the value above it (`../providers/tool_meta.ts`).
  const meta = item.meta ? [`  └ ${META_ON}${item.meta}${META_OFF}`] : [];
  return [head, ...rows, ...meta].join("\n");
}

/** Italic on and off — the meta row's style, distinct from the dim value lines it sits under. */
export const META_ON = "\x1b[3m";
export const META_OFF = "\x1b[23m";

/**
 * Does this item need a blank line above it?
 *
 * Air belongs at a change of speaker and nowhere else — a run of consecutive agent replies used to be
 * double-spaced into what read as separate answers. Machinery counts as loom's voice, not a third
 * one, or a grey line between two replies would split one stretch in half.
 */
export function spaced(prev: Item | undefined, item: Item): boolean {
  if (!prev) return false; // nothing above the first line to be separated from
  const voice = (i: Item) => (i.kind === "you" ? "you" : "loom");
  return voice(prev) !== voice(item);
}
