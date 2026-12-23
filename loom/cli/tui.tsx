// deno-lint-ignore-file jsx-curly-braces -- fmt and lint disagree here, and fmt wins by force:
// the blank lines between sections are `<Text>{" "}</Text>`, which lint wants written as
// `<Text> </Text>` — and `deno fmt` DELETES a whitespace-only JSX child, leaving `<Text></Text>`,
// which Yoga lays out at height 0. The separator then draws nothing and the region's line count
// disagrees with the screen, which is the resize residue this was fixing.
//
// The terminal UI: an ink (React) tree.
//
// ink is here for one reason — **layout**. The previous driver hand-rolled cursor arithmetic
// (`\r\x1b[2K`, CUU counting, a `midLine`/`ours` pair to remember whether the cursor was at
// column zero) and every new feature fought the others for the terminal: the pager wanted
// cooked mode, the picker wanted raw, the input wanted a pending read. Those are all the same
// problem — three things trying to own one screen — and a layout engine is the answer to it.
//
// What ink does NOT do here is read keys. `useInput` normalises them, and the two things that
// were hardest to get right depend on exact bytes: bracketed paste, and telling Ctrl-J (`\n`)
// from Return (`\r`) when a terminal sends `\r` for both a keypress and a pasted newline. So
// raw chunks come from `useStdin`, `editor.ts` decodes and applies them, and ink lays out the
// result. Rendering is declarative; input stays explicit.
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import process from "node:process";
import { FLUSH_SIGNALS } from "../flush_on_signal.ts";
import { Box, render, type RenderOptions, Static, Text, useApp, useStdin, useStdout } from "ink";
import type { Session } from "../session.ts";
import { type CommandResult, dispatch, forModel, parseCommand } from "./commands.ts";
import {
  emptyMenu,
  type Menu as MenuState,
  MENU_KEYS,
  MENU_ROWS,
  menuItems,
  menuKey,
  menuWindow,
  windowTop,
} from "./menu.ts";
import {
  ALT_OFF,
  ALT_ON,
  applyKey,
  CURSOR_OFF,
  CURSOR_ON,
  decode,
  type Edit,
  emptyEdit,
  PASTE_OFF,
  PASTE_ON,
} from "./editor.ts";
import { type Entry, notice, refresh, setBusy, snapshot, subscribe } from "./store.ts";
import { formatStatus, systemStatus } from "./status.ts";
// FROM ./paint.ts, NOT ./mod.ts: `mod.ts` re-exports `chat` from THIS file, so importing it here is a
// cycle. Harmless under the source loader; the compiled binary HUNG on it (2026-10-15).
import { dim, paint, spaced } from "./paint.ts";
import { requests, split } from "./transcript.ts";
import type { SessionInfo } from "../sessions.ts";

/** Where a conversation ends up, so `main.ts` knows whether to open another one. */
export interface ChatOutcome {
  switchTo?: string;

  /**
   * Quit without waiting for the turn — the second Ctrl-D. `main.ts` must then NOT call
   * `session.end()`, which waits for the root's `done`: a root parked on a wedged child never
   * settles, so waiting is exactly the hang this exists to escape.
   */
  abandoned?: boolean;
}

const PROMPT = "» ";

/**
 * A pager search. `typing` is the `/`-prompt being edited; once committed it stays for `n`/`N`.
 *
 * `at` is the LOGICAL line of the current match, and it exists because `top` cannot stand in for it.
 * `top` is a display row, clamped to the last window — so two matches inside the final screenful both
 * clamp to the same `top`, and `n` between them found the same line forever. It is also ambiguous
 * mid-wrap: a long line occupies many display rows, and "the line at `top`" is a different question
 * from "the line the last match was on".
 */
type Find = { q: string; typing: boolean; at?: number };

type Mode =
  | { kind: "input" }
  | PagerMode
  | { kind: "picker"; title: string; items: string[]; sessions: SessionInfo[]; at: number };

/** Exported for the tests, which drive `pagerKey` as a reducer and need the shape it folds over. */
export type PagerMode = {
  kind: "pager";
  title: string;
  lines: string[];
  top: number;
  find?: Find;
};

/**
 * The live region is the LAST thing written, and nothing but ink may write to it.
 *
 * Two temptations, both of which make it worse, and both of which were tried:
 *
 *  - **Padding with newlines to force the box to the bottom.** Every `\n` is a real line in the
 *    terminal's buffer, so a screenful of them is a screenful of blank scrollback. Scroll up and
 *    that void is what you find where the conversation should be — the box has not "come loose",
 *    the history above it is empty. A drag-resize fires one event per step and multiplied this:
 *    ~780 newlines for one drag, 87% of scrollback blank.
 *  - **Our own `resize` handler.** ink already listens (`Ink.resized` → `calculateLayout` +
 *    `onRender`), so a second one is not merely redundant: `onRender` skips the write when the
 *    frame is byte-identical to the last (`log-update` compares, and so does `lastOutput`).
 *    Padding first moved the cursor down, the repaint was then suppressed as a duplicate, and the
 *    box was left off-screen entirely until the next keystroke happened to change a byte.
 *
 * So: no cursor arithmetic, no padding, one writer. The prompt sits at the bottom because it is the
 * last row ink draws and `<Static>` scrolls the log above it. Scrolling up is the terminal's own
 * scrollback and moves the viewport off the live region — that is what scrollback IS, and every
 * inline TUI behaves this way; the alternative is living on the alternate screen, which would cost
 * the log, since scrollback is where the log IS. A **transient** full-screen view is the opposite
 * case and belongs there: see `overlay`, which is how the pager stopped disturbing the log at all.
 *
 * And a third temptation, which was shipped and was wrong: **a bordered box.** It fills the width,
 * so every row it draws is exactly `columns` wide — and a row exactly that wide wraps into TWO the
 * moment the window narrows by one column. ink erases the rows it believes it wrote, which is now
 * half of what the terminal holds, so a drag-shrink stranded a frame per step. The rule is
 * therefore: **the live region emits no full-width row.** Measured, borderless, 8 resize steps
 * 140→70: one prompt row, no residue. With the border, one stacked box per step.
 */
/** Under each queued turn: the same words loombot's page uses (`client/conversation.js`). */
const QUEUED_NOTE = "  queued — read at the agent's next turn";

/**
 * The terminal `chat` draws on. Production passes nothing and gets the process's own; a test passes
 * streams it can read the frames from, and a `stop` that does not SIGTSTP the test process — the one
 * thing Ctrl-Z does that a stream cannot stand in for.
 */
export interface Terminal {
  stdout?: RenderOptions["stdout"];
  stdin?: RenderOptions["stdin"];
  /** ink's own: without it, whether the stream is a TTY - and never the CI environment (see `chat`). */
  interactive?: boolean;
  /** What Ctrl-Z ends in, once the terminal has been handed back. Default: SIGTSTP to this process. */
  stop?: () => void;
}

/**
 * The conversation on screen until it is left. `first` is `loom "message"`'s message: submitted once the
 * input is live, exactly as if it had been typed and Enter pressed (`submit`), so a slash command is a
 * command and a turn is a turn.
 */
export function chat(session: Session, first = "", term: Terminal = {}): Promise<ChatOutcome> {
  const outcome: ChatOutcome = {};
  // Start the root before rendering. `send` would start it lazily, so this only ever showed up
  // when you opened loom and quit WITHOUT typing: no root, and `end()` had nothing to report.
  session.start();
  // A box for ink's own `clear`, because the tree needs it and it does not exist until `render`
  // returns. Only the overlay uses it — see `overlay` in `App`.
  const ctl: Ctl = { stop: term.stop ?? (() => Deno.kill(Deno.pid, "SIGTSTP")) };
  const app = render(<App session={session} outcome={outcome} ctl={ctl} first={first} />, {
    // We manage input ourselves; ink's own Ctrl-C handling would exit mid-message.
    exitOnCtrlC: false,
    // Only what was given: a key present as `undefined` would replace ink's default stream with nothing.
    ...(term.stdout ? { stdout: term.stdout } : {}),
    ...(term.stdin ? { stdin: term.stdin } : {}),
    // INTERACTIVE IS DECIDED BY THE TERMINAL, NOT BY `CI`. Left to itself ink asks `is-in-ci` first, and
    // with `CI` set it runs NON-interactive even on a TTY: no erase, no cursor moves, frames only at
    // unmount. That is a TUI that does not repaint - after `fg` no prompt and no overlay, and an answer
    // held for the primary screen left in the live region. Measured: the pty tests fail exactly so with
    // CI=true on macOS and on Linux, and pass on both without it. So the stream ink draws on decides.
    interactive: term.interactive ??
      (term.stdout ? Boolean(term.stdout.isTTY) : Deno.stdout.isTerminal()),
  });
  ctl.clear = app.clear;
  // A SIGNAL IS loom's TO HANDLE (`flush_on_signal.ts`), NOT ink's. ink installs `signal-exit`, which counts only
  // `node:process` listeners - not loom's `Deno.addSignalListener` ones - so, believing itself alone, it unmounts and
  // RE-SENDS the signal to this process while loom is still flushing. A `node:process` listener of our own makes it
  // stand down; it does what ink's would have (unmount, so the terminal is handed back) and nothing else.
  const onSignal = () => app.unmount();
  for (const s of FLUSH_SIGNALS) process.on(s, onSignal);
  return app.waitUntilExit().finally(() => {
    for (const s of FLUSH_SIGNALS) process.off(s, onSignal);
  }).then(() => outcome);
}

/** What `App` needs from outside the tree: ink's `clear` (set once `render` returns) and the stop. */
type Ctl = { clear?: () => void; stop: () => void };

function App(
  { session, outcome, ctl, first }: {
    session: Session;
    outcome: ChatOutcome;
    ctl: Ctl;
    first: string;
  },
) {
  const store = useSyncExternalStore(subscribe, snapshot);
  const { exit, suspendTerminal } = useApp();
  const { stdin, setRawMode, isRawModeSupported } = useStdin();
  const { stdout, write: writeOut } = useStdout();
  // Seeded from the conversation, not just from this run: on `--resume last` — or after a `/resume`
  // switch, which builds a fresh App — the screen is full of your messages and ↑ used to find none of
  // them. The store is synced before the first render (`main.ts` ticks `onProgress` on resume), so the
  // initialiser can read it. See `requests`.
  const [edit, setEdit] = useState<Edit>(() =>
    emptyEdit(requests(store.entries.map((e) => e.item)))
  );
  const [mode, setMode] = useState<Mode>({ kind: "input" });
  // Not a Mode: completion happens WHILE you type, so the input box keeps the cursor and only
  // five keys change meaning. See menu.ts.
  const [menu, setMenu] = useState<MenuState>(emptyMenu);
  // Read at use time, never captured: the key handler is installed once, so a height captured
  // there would go stale the moment the window is resized.
  //
  // `rows - 3` because an overlay has the ALTERNATE SCREEN to itself: two rows go to the pager's own
  // header and footer, and the third is slack, because at exactly `rows` ink stops using `log-update`
  // and writes `clearTerminal + fullStaticOutput + output` instead — the whole conversation, per
  // keystroke. It was `rows - 8` when the pager drew in the live region and had to leave space for
  // the status row and the prompt below it.
  const viewport = () => Math.max(5, (stdout?.rows ?? 24) - 3);
  // The width the live region is LAID OUT to — `columns - 1`, and one short on purpose.
  //
  // This is not the hand-fitting that was just removed: nothing is sliced, ink wraps the text itself
  // and Yoga counts the rows, so a wrapped line still reflows. The bound is there because a row of
  // exactly `columns` characters costs the terminal TWO physical rows (the last column leaves it in
  // pending-wrap, and the newline that follows completes it) while ink counts one — so `log-update`
  // erases one row too few on every repaint and the leftover accumulates. One column of slack is the
  // whole difference between wrapping that reflows and wrapping that stacks.
  //
  // A function for the same reason `viewport` is one — the key handler is installed once, so a width
  // captured in it would be the width at startup forever. `cols` is the render-time value.
  const columns = () => Math.max(20, (stdout?.columns ?? 80) - 1);
  const cols = columns();
  // Mutable mirrors: the stdin handler is installed once, so it must not close over stale
  // state. (A handler re-registered on every keystroke drops keys typed during the re-render.)
  const editRef = useRef(edit);
  editRef.current = edit;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const pasting = useRef({ pasting: false });
  /** A Ctrl-D was declined and the next one quits regardless — see the `eof` branch below. */
  const eofArmed = useRef(false);

  /**
   * Switch the terminal to the alternate screen for an overlay, and back when it closes.
   *
   * The pager used to draw in the LIVE REGION — the same frame as the status row and the prompt — and
   * that is a worse bug than it sounds. A frame `rows - 6` tall scrolls the log up by that much when
   * it is written, and `q` then erases those rows and writes a short frame in their place: the prompt
   * ends up near the TOP of the screen with dead space under it, and the conversation that scrolled
   * off cannot be pulled back, because nothing can un-scroll a terminal. Measured with pyte at 30
   * rows: opening pushed a line into scrollback (`history.top` 0 → 1) and the frame went 0..28, then
   * `q` left it 0..8. Any repaint afterwards also snaps the view back to the frame, which is what made
   * scrolling down and pressing a key jump up again.
   *
   * `?1049h` saves the primary buffer AND the cursor, so `?1049l` restores the conversation exactly as
   * it was. The overlay gets a whole screen to itself and disturbs nothing — which is what `less`
   * does, and why `q` should feel like leaving `less`.
   *
   * THE TWO SIDES ARE NOT SYMMETRIC, and that is the fix, not an accident. What decides it is a fact
   * about ink: **`clear()` erases the frame and then tells `log-update` it is still there.** ink 7
   * follows `log.clear()` with `log.sync(lastOutputToRender)` (so unmount's final frame is skipped as
   * a duplicate), which puts `previousLineCount` back to the frame's height — and every later frame
   * begins with `eraseLines(previousLineCount)` walking UP from the cursor. So "erase" does not mean
   * "forget", and a `clear()` followed by a BUFFER SWITCH aims the next erase at the wrong screen.
   * Under ink 5, `clear()` zeroed the count and this whole dance was one line. Measured on the byte
   * stream at 30 rows with the bump in (`3bf7063`, ink 5.2.1 → 7.1.1): `?1049l` was followed by
   * `eraseLines(31)` — the pager's height, spent on the restored conversation, which deleted the log
   * and left the prompt at row 3. That is the symptom the first paragraph says was fixed.
   *
   * So, going IN (`takeAlt`, before the render, or the overlay is drawn on the primary screen first):
   * `ctl.clear()` erases the live region BEFORE `?1049h` saves the screen, so the saved screen ends at
   * the log and the saved cursor sits where the prompt was. The count it leaves behind is the live
   * region's five rows, and the first pager frame spends that erase on the blank alternate screen.
   *
   * Coming OUT, the switch happens in a LAYOUT EFFECT rather than in the key handler, because the
   * bytes we need ink to write can only be written once it has drawn the input frame again — and a
   * layout effect is the first moment after that commit. Then `writeOut(ALT_OFF)` is ink's own
   * "something else is writing to the terminal" path (`writeToStdout`): it clears its frame from the
   * alternate buffer WITHOUT re-syncing, writes our escape, and re-emits the frame — so the count is
   * zero across the switch and the prompt is drawn fresh under the restored log, where the going-in
   * clear left room for it. `stdout.write(ALT_OFF)` here instead would leave ink believing a
   * screenful of its own frame was on the restored screen.
   */
  const alt = useRef(false);
  // A render whose only purpose is to be the first one back on the primary buffer — see `held`.
  const [, flushHeld] = useReducer((n: number) => n + 1, 0);
  const takeAlt = () => {
    if (alt.current) return;
    alt.current = true;
    ctl.clear?.();
    stdout?.write(ALT_ON);
  };
  useLayoutEffect(() => {
    if (mode.kind !== "input" || !alt.current) return;
    alt.current = false;
    writeOut(ALT_OFF);
    // The commit that just ran still held the durable items (`alt.current` was true while it
    // rendered), so ask for one more — this one writes them to the buffer that keeps them.
    flushHeld();
  }, [mode.kind]);

  /** Every mode change goes through here, so no path can switch buffers and forget to switch back. */
  const enter = (m: Mode) => {
    if (m.kind !== "input") takeAlt();
    // Assigned here as well as at render because a chunk can carry several keys and React will not
    // have re-rendered between them: without it the second key of "gj" would act on the mode the
    // first one replaced.
    modeRef.current = m;
    setMode(m);
  };

  /**
   * Ctrl-Z, then `fg` — job control, which a raw-mode TUI has to implement rather than inherit.
   *
   * Raw mode clears ISIG, so the tty driver no longer turns `\x1a` into SIGTSTP: it arrives as a
   * byte (`decode` names it `suspend`) and nothing suspends unless we do it. That is the whole
   * reason this is code and not a shell feature — pressing Ctrl-Z in loom did nothing at all.
   *
   * **The screen half is ink 7's own `suspendTerminal()`**, and that is the fix, not a convenience. What
   * the frame needs is to be erased AND FORGOTTEN before the stop, so that nothing on resume erases rows
   * relative to a cursor the shell has since moved. `ctl.clear()` cannot do the second half under ink 7:
   * it follows `log.clear()` with `log.sync(<the frame>)`, so log-update still counts the frame as on
   * screen (the fact the overlay comment above is built on). The old code cleared here and repainted with
   * `writeOut("")` on SIGCONT — ink's `writeToStdout`, whose first act is `eraseLines(<frame height>)`
   * from below the shell's "Stopped", `$ fg` and echo. With a live region taller than those lines (a
   * multi-line draft, a menu, a long status) that erase walked into the CONVERSATION: measured on a pty
   * under bash, one Ctrl-Z/`fg` with a four-line draft took the last question and its answer off the
   * screen for good (`<Static>` writes each row once). tests/tui_suspend_pty_test.ts pins it.
   * `suspendTerminal()` erases with `log.clear()` + `log.done()` (count zero, cursor shown), hands raw
   * mode back without touching the ref count, and on `resume()` resets log-update and redraws from
   * nothing — at the cursor, under whatever the shell printed.
   *
   * What stays ours, because ink does not know about it: the alternate screen (an overlay is OUR
   * `?1049h`, not ink's `alternateScreen` option), bracketed paste (we write `?2004h` ourselves), and the
   * cursor-hide we re-arm after the redraw. Going down: ink erases the frame on whichever buffer is
   * current, THEN we leave the alternate screen, so the saved primary screen comes back untouched. Coming
   * up: back onto the alternate screen FIRST, so ink's redraw lands on the overlay.
   *
   * SIGTSTP rather than SIGSTOP, and to our own pid: TSTP is the *stop* a job-control shell
   * understands, so bash marks loom "Stopped" and `fg` resumes it. SIGSTOP cannot be caught or
   * blocked, so a shell cannot tell it apart from a wedge — and nothing else can clean up first.
   *
   * The agent keeps working while we are stopped: the root is in-process, so a turn in flight is
   * frozen with us and resumes where it left off. That is a property of being a process, not a
   * decision, but it is the one that makes this safe — no turn is abandoned by suspending.
   */
  const suspension = useRef<Promise<{ resume: () => Promise<void> } | undefined> | undefined>(
    undefined,
  );
  const suspend = () => {
    if (suspension.current) return; // already handed over; a second Ctrl-Z byte is not a second stop
    // `beginSuspend` runs SYNCHRONOUSLY inside this call — erase, forget, raw mode off — so the
    // terminal is already the shell's by the `kill` below; only the handle arrives later.
    suspension.current = suspendTerminal();
    if (alt.current) stdout?.write(ALT_OFF);
    if (isRawModeSupported) stdout?.write(PASTE_OFF);
    stdout?.write(CURSOR_ON);
    ctl.stop();
  };

  useEffect(() => {
    // `fg` sends SIGCONT, which is the only notice we get that the terminal is ours again — and it
    // is delivered whether we stopped via Ctrl-Z or someone ran `kill -STOP` from elsewhere.
    const onCont = () => {
      const pending = suspension.current;
      suspension.current = undefined;
      if (alt.current) stdout?.write(ALT_ON);
      if (isRawModeSupported) stdout?.write(PASTE_ON);
      if (pending) {
        // Raw mode back, log-update reset, a full redraw — then ours again, so hide the cursor ink showed.
        void pending.then((h) => h?.resume()).then(() => stdout?.write(CURSOR_OFF));
      } else {
        // A stop we did not ask for (`kill -STOP`): nothing was handed over, so repaint what we have.
        // `writeOut("")` is ink's writeToStdout: erase the frame, write nothing, draw it again.
        stdout?.write(CURSOR_OFF);
        writeOut("");
      }
    };
    Deno.addSignalListener("SIGCONT", onCont);
    return () => Deno.removeSignalListener("SIGCONT", onCont);
  }, [isRawModeSupported]);

  useEffect(() => {
    // Raw mode and bracketed paste are terminal features. With stdin piped they are not
    // merely useless — `setRawMode` THROWS, which took the whole effect down and left the
    // input handler uninstalled, so a piped conversation received nothing at all.
    if (isRawModeSupported) {
      setRawMode?.(true);
      stdout?.write(PASTE_ON);
    }
    const onData = (chunk: Buffer | string) => {
      for (const key of decode(String(chunk), pasting.current, !!isRawModeSupported)) {
        // Ctrl-Z is the TERMINAL's key, so it is claimed before any mode can: the pager and the
        // picker `continue` on every key they are handed, so a handler below them would never see
        // it with an overlay open — and "Ctrl-Z works unless a report is up" is not job control.
        // `suspend` restores the alternate screen on the way down and puts it back on the way up,
        // so suspending from inside an overlay returns to the overlay.
        if (key.name === "suspend") {
          suspend();
          continue;
        }
        const m = modeRef.current;
        if (m.kind === "pager") {
          enter(pagerKey(m, key, viewport(), columns()));
          continue;
        }
        if (m.kind === "picker") {
          const [next, chosen] = pickerKey(m, key, viewport());
          enter(next);
          if (chosen !== undefined) {
            outcome.switchTo = m.sessions[chosen].path;
            exit();
          }
          continue;
        }
        // The menu gets first refusal on ↑/↓/Enter/Tab/Esc, and only while it is open — so
        // history browsing, submit and interrupt are untouched the rest of the time.
        const items = menuItems(editRef.current.text, menuRef.current);
        if (items.length) {
          const r = menuKey(menuRef.current, items, key, editRef.current.text);
          if (r.handled) {
            menuRef.current = r.menu;
            setMenu(r.menu);
            if (r.text !== undefined) {
              const next = { ...editRef.current, text: r.text, cur: r.text.length };
              editRef.current = next;
              setEdit(next);
            }
            if (r.submit !== undefined) {
              const cleared = { ...editRef.current, text: "", cur: 0 };
              editRef.current = cleared;
              setEdit(cleared);
              void submit(r.submit);
            }
            continue;
          }
        }
        // Ctrl-C interrupts the turn in flight, and it is the ONLY key that does.
        //
        // One key, one meaning, which took two moves to get to. Ctrl-C used to clear the input line,
        // on the grounds that ending the session on it loses a long message to a fat finger — still
        // true, and it still does not exit — but that left the one key that means "stop" everywhere
        // else in computing doing something else, with Esc as the only way to halt a turn. Clearing is
        // `Ctrl-U`, where readline has always kept it. Then Esc lost the interrupt as well, because a
        // key cannot be both "stop the agent" and "dismiss what is on screen": Esc is the second, and
        // its mode-local jobs (dismiss the menu, close a report, abandon a search, cancel the picker)
        // are all that, so interrupting was the odd one out.
        //
        // It also removes a hazard. An unbound sequence — a function key, an unrecognised CSI — decodes
        // as a bare `escape` followed by literal text, so Esc-as-interrupt meant a keypress nobody
        // aimed at anything could abort a turn. With nothing open, Esc is now a no-op: `applyKey` has
        // no case for it.
        if (key.name === "cancel") {
          const { aborted, execRunning } = session.interrupt();
          if (aborted) notice("  interrupted — say what to do instead");
          else if (execRunning) {
            // NAMES THE LEVER. There is no finer cancel, because a repl is a subprocess and ending its
            // exec means ending it. In the incident this comes from, the user pressed the key, read a
            // sentence offering nothing, and killed the session
            // (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable).
            //
            // The only thing that ends an exec is the AGENT — and saying so is itself the move: a person speaking is a reason to promote a running exec, so the turn comes back
            // within ~5s (`repl/repl.ts`) and `repl_stop` ends it. What that does not cover is a
            // provider call in flight; see the tracking doc's State block.
            notice(
              "  interrupted: the turn stops when the exec running in a repl returns — to end it now, ask the " +
                "agent to stop that repl (that ends the repl, and its variables with it)",
            );
          } else notice("  nothing in flight");
          continue;
        }
        const applied = applyKey(editRef.current, key);
        const retyped = applied.next.text !== editRef.current.text;
        editRef.current = applied.next;
        setEdit(applied.next);
        // Any edit resets the menu: the highlight, because a narrower list must not keep one from a
        // wider list — and the DISMISSAL, because `dismissedFor` holds the line Esc was pressed on and
        // comparing it to the current line is not the same as "dismissed until you edit". Delete the
        // `/` and type it again and the line is character-for-character the one that was dismissed, so
        // the menu stayed suppressed for the rest of the session. Reported. It is cleared here rather
        // than in `menuItems`, which is pure and sees only one line at a time — it cannot tell a line
        // that was retyped from the line still on screen.
        if (retyped && (menuRef.current.at !== 0 || menuRef.current.dismissedFor !== null)) {
          menuRef.current = emptyMenu();
          setMenu(menuRef.current);
        }
        // Ctrl-D means "no more input", which is only true when loom is not mid-thought.
        //
        // It used to exit unconditionally, and `end()` then WAITED for the turn — so the UI tore
        // down, the notice went to stderr under the vanished prompt, and the answer you were still
        // waiting for was printed by nobody. Quitting was already decided; the turn just had to
        // finish first. Declining instead keeps the one property that matters: the conversation you
        // are still in stays on screen, and Ctrl-D again once it lands does exit.
        if (applied.eof) {
          // ...but "again when it lands" has to be true, and it was not: `busy` is
          // `root.status !== "idle"`, and a root parked on a stuck sub-agent never lands. Reported
          // as "loom has a sub-agent stuck and I cannot quit" — Ctrl-C said "interrupted" and
          // Ctrl-D declined, forever, with nothing else to press. So the SECOND consecutive Ctrl-D
          // quits regardless, and abandons the turn on the way out. Any other key resets the count
          // (`eofArmed` below), so it takes a deliberate double press rather than one now and one
          // ten minutes later.
          if (session.busy && !eofArmed.current) {
            eofArmed.current = true;
            notice(
              dim("  finishing this turn — Ctrl-D again to quit now, or Ctrl-C to interrupt it"),
            );
            continue;
          }
          outcome.abandoned = session.busy;
          exit();
          return;
        }
        eofArmed.current = false;
        if (applied.submit !== undefined) void submit(applied.submit);
      }
    };
    stdin?.on("data", onData);
    // EOF on a pipe is the same statement Ctrl-D makes from a keyboard: no more input.
    const onEnd = () => exit();
    stdin?.on("end", onEnd);
    return () => {
      stdin?.off("data", onData);
      stdin?.off("end", onEnd);
      // A backstop, not the normal path: `enter` leaves the alternate screen when an overlay closes.
      // This is for the ways out that do not go through it — an exit while the pager is open, or a
      // throw — because a process that dies on the alternate buffer leaves the shell on it.
      if (alt.current) stdout?.write(ALT_OFF);
      if (isRawModeSupported) {
        stdout?.write(PASTE_OFF);
        setRawMode?.(false);
      }
    };
    // Installed once for the life of the conversation, on purpose — see the refs above.
  }, []);

  // `loom "message"`: submitted ONCE, after the input above is live — Enter on a line nobody had to type.
  useEffect(() => {
    if (first) void submit(first);
  }, []);

  async function submit(text: string) {
    // Your turn is not echoed into the LOG here. It reaches scrollback the same way everything else
    // does — the send queues it, the agent folds it into the transcript, the next tick projects it.
    // One path, so the screen cannot show something the model never got, or miss something it did.
    //
    // What IS shown immediately is the root's own queue (`refresh` reads `queuedInputs`), because that
    // fold happens at the agent's next safe point — after any provider call already in flight. Mid-
    // turn, that is seconds in which the text had left the input box and appeared nowhere. It is not
    // a second account of history: it is what the agent holds, and the drain moves it to the
    // transcript in the same step, so every message you sent is drawn once — queued, then read.
    const result = await runCommand(text, session);
    if (result === null) {
      // Busy goes up immediately, not when the first event arrives: the gap between pressing Enter
      // and the model's first token is exactly when you are wondering whether it heard you.
      setBusy(true);
      try {
        session.send(forModel(text));
        // A push onto the queue fires no event, so look now rather than at the next one.
        refresh();
      } catch (e) {
        // The send failed, so nothing was queued and nothing will be drawn as queued.
        notice(`[loom] ${e instanceof Error ? e.message : String(e)}`);
        exit();
      }
      return;
    }
    // A slash command is not a turn — it never reaches the model — so it does not touch `busy`
    // EITHER WAY, and that is a fix, not tidiness. `parked` in the status row is literally
    // `!waiting && !busy` (`status.ts`), so setting busy false on the way out of a command told you
    // the agent was waiting for YOU while it was still mid-turn. Reported as "I checked /prompt and
    // then it said parked". Setting it true first was just as wrong: a command run while the agent is
    // idle would have claimed it was working.
    if (result.text) notice(result.text);
    if (result.page) {
      enter({ kind: "pager", title: result.title ?? "", lines: result.page.split("\n"), top: 0 });
    }
    if (result.resume) {
      enter({
        kind: "picker",
        title: "j/k or ↑/↓, d/u half, space/b page, g/G, Enter to switch, q to cancel",
        items: result.resume.map(label),
        sessions: result.resume,
        at: 0,
      });
    }
    if (result.exit) {
      // Same path as the second Ctrl-D: `abandoned` is what tells `main.ts` not to wait for a turn
      // that may never land.
      outcome.abandoned = session.busy;
      exit();
      return;
    }
    if (result.switchTo) {
      // `/new` or a pick in the session list: both are a switch, and `main.ts` reopens the path it is
      // handed.
      outcome.switchTo = result.switchTo;
      exit();
    }
  }

  // Recomputed every frame rather than stored, so the list cannot disagree with the line on screen
  // after a paste or a history recall. It decides the shape of the live region, not just the menu:
  // see the air and the status row below.
  const items = menuItems(edit.text, menu);
  // Frozen items go to scrollback; a trailing run of machinery is still growing, so it stays live.
  const { frozen, open } = split(store.entries.map((e) => e.item));
  // Painted ONCE and used twice — as rows to draw, and as rows to charge against the budget below. Two
  // calls would let the two disagree, which is the one way this arithmetic can be wrong for a reason
  // other than a known ceiling.
  const machinery = open ? paint(open).split("\n") : [];
  // Your queued turns — every one the agent holds unread, in order — each drawn with the SAME `paint`
  // as a real one plus a dim note under it, so the words do not change appearance when the transcript
  // catches up and the note is the only thing that goes. Charged against the box's budget below like
  // any other live row, or a long paste would push the input box off the bottom of the screen.
  const queuedRows = store.queued.flatMap((it) => [...paint(it).split("\n"), dim(QUEUED_NOTE)]);
  // What is left of the terminal for the input box, once the rest of the live region has its rows: the
  // collapsed machinery, then either the menu or the air-and-status row it displaces. The box is the
  // only part that can grow without bound, so it is the one that gets a budget — see `InputBox` for
  // what happens to the region, and to the whole conversation, when it does not.
  //
  // ponytail: the machinery run is counted in LOGICAL lines and given one row of slack, not measured
  // wrapped, because it arrives already coloured and counting it properly would mean stripping the
  // escapes back out. A tail line long enough to wrap eats the slack; being wrong costs the branch
  // this exists to avoid, which is where every frame already was.
  // Three rows for the air-and-status trio, and the SAME three whether the menu is open or not: that is
  // what `MENU_ROWS === 3` buys (the menu takes their place exactly), and it is why this is a constant
  // rather than a branch. Two more for slack — one because the region has to be shorter than the
  // terminal, not equal to it, and one for the ceiling above.
  const boxRows = Math.max(
    3,
    (stdout?.rows ?? 24) - machinery.length - queuedRows.length - 3 - 2,
  );
  const durable: Entry[] = store.entries.slice(0, frozen.length);
  // Held while an overlay is up, because `<Static>` writes each new item to stdout exactly ONCE and
  // stdout is the alternate screen until the overlay closes — an item appended there would be thrown
  // away with the buffer and never reach the log. The agent can be working while you read `/prompt`.
  // Whatever arrived is still in the store, so it flushes in order on the way back.
  const held = useRef(durable);
  // `alt.current`, not just the mode: the commit that closes an overlay still draws on the alternate
  // buffer — see `overlay`, where leaving it is a layout effect one render later.
  if (mode.kind === "input" && !alt.current) held.current = durable;

  return (
    <>
      {
        /* Static: emitted once and left in the terminal's own scrollback, so a long session scrolls
          like ordinary output instead of being re-rendered every keystroke.

          It stays MOUNTED in every mode, and that is a crash fix, not tidiness. ink records the
          `<Static>` node once (`finalizeInitialChildren` → `rootNode.staticNode`) and NEVER clears
          that reference. Unmounting it — which returning `<Pager>` in place of this whole tree did —
          runs `cleanupYogaNode` → `freeRecursive()`, leaving `rootNode.staticNode.yogaNode` pointing
          at freed WASM memory that every later render still reads:

            renderer() → new Output({ width: node.staticNode.yogaNode.getComputedWidth(), … })

          A freed yoga node does not throw. Measured directly: it returns 0, and once the heap has
          churned enough it returns garbage — 8589934592 in one run — which ink hands to `Output` as a
          width and the WASM heap faults with "memory access out of bounds". That is why the report
          came from `getComputedWidth` in `renderer`, and why it struck at row 66 of 579 rather than
          on open: the read is only fatal once the freed region has been reused, so it takes a few
          keystrokes of node churn to land. The pager and picker are therefore SIBLINGS of this node,
          never replacements for it. */
      }
      <Static items={held.current}>
        {(e, i) => (
          <Durable
            key={e.id}
            text={(spaced(held.current[i - 1]?.item, e.item) ? "\n" : "") + paint(e.item)}
          />
        )}
      </Static>
      {mode.kind === "pager" ? <Pager mode={mode} rows={viewport()} cols={cols} /> : null}
      {mode.kind === "picker" ? <Picker mode={mode} rows={viewport()} cols={cols} /> : null}
      {
        /* This turn's machinery, collapsed: a count and the last couple of lines, replaced in place
          until something follows it. Grey, because none of it is the conversation.

          NOT truncated. ink lays this out itself, so when IT wraps a row it knows how many rows it
          wrote and its erase is right. Sizing rows to the width by hand was the bug: a row of
          `cols - 1` exceeds the width the moment the window narrows, the TERMINAL re-wraps it into
          two behind ink's back, ink erases one, and the leftover survives — which on widening
          unwraps into the row of half-drawn copies this used to produce. */
      }
      {
        /* One column bound for EVERY live row, so none of them can be full width. See `cols`.

          Hidden — not unmounted — while an overlay is up. `display: none` keeps the yoga nodes alive
          and laid out at zero height, so opening the pager mutates no part of this subtree; the input
          buffer, the menu and the status row are all exactly as they were on the way back. */
      }
      <Box flexDirection="column" width={cols} display={mode.kind === "input" ? "flex" : "none"}>
        {
          /* Your queued turns, ABOVE the machinery. Not dimmed — they are the conversation, not
            machinery, and each is about to become a permanent row. One leaves as its real item arrives
            in scrollback, in the same commit (`sync` in store.ts), so the two are never on screen
            together. */
        }
        {queuedRows.map((line, i) => <Text key={`q${i}`}>{line}</Text>)}
        {machinery.map((line, i) => <Text key={i} dimColor>{line}</Text>)}
        {
          /* Air, not a rule. A drawn divider was tried and read as heavier than the thing it was
            separating — three sections in a terminal are far enough apart with one blank row. An
            empty row is also the safest thing the live region can contain: it has no width, so it
            cannot be the full-width row that miscounts (see `cols`).

            It holds a SPACE, and as `{" "}` rather than a literal: an empty `<Text>` has no children,
            so Yoga measures it at height zero and ink draws no row at all — that is absence, not a
            blank line. Written as a bare space, `deno fmt` deletes it again (JSX whitespace-only
            children are insignificant), which is exactly how this row disappeared twice. */
        }
        {
          /* The air and the status row, which the MENU TAKES THE PLACE OF while it is open rather than
            being pushed down by it — the three rows it costs, paid out of the three above it, so the
            region's height does not change at all (`overlay` has why that matters).

            The status row is the right thing to give up. It is state, not an event: nothing is missed
            while it is away, it returns on the next keystroke, and nobody reads a repl count while
            choosing a command. The air has no section to separate while the menu is the section.

            What loom is HOLDING, when it is shown: repls, live children, the process budget, context,
            and whether the agent is running or parked. Read from the worker tree every frame rather
            than stored, because it is state and not an event — there is no moment a repl count
            "happens", and a snapshot that is never kept cannot go stale. */
        }
        {items.length ? null : (
          <>
            <Text>{" "}</Text>
            <SystemLine session={session} />
            <Text>{" "}</Text>
          </>
        )}
        {
          /* Above the box, not below it: the box must stay the last row ink draws. The menu is the
            LAST thing before the box, nearest the line it is completing. */
        }
        <Menu items={items} at={menu.at} />
        <InputBox
          edit={edit}
          cols={cols}
          maxRows={boxRows}
          keys={items.length ? MENU_KEYS : undefined}
        />
      </Box>
    </>
  );
}

/**
 * One durable row, handed to the terminal UNBROKEN.
 *
 * The oversized container is the whole trick, and it is load-bearing. ink wraps text to its box and
 * writes real `\r\n` at whatever width it had at the time, closing the colour at the end of the first
 * row — measured at width 40, which is why a highlighted message was highlighted for one row and bare
 * after it, and why nothing re-wrapped on resize (`<Static>` is emitted once and never re-rendered,
 * so those breaks are permanent). Given a box wider than any terminal, ink has no reason to break
 * anything and passes the string through; the terminal then does the wrapping, carries the background
 * across its own wrap, and re-wraps it all when the window changes.
 *
 * Verified in a PTY at width 40: one line out, no interior `\r\n`, no padding spaces.
 *
 * `wrap="end"` rather than the default so that if this ever DID overflow, ink would truncate instead
 * of silently reintroducing the line breaks this exists to prevent.
 */
const UNBOUNDED = 4000;

function Durable({ text }: { text: string }) {
  return (
    <Box width={UNBOUNDED}>
      <Text wrap="truncate-end">{text}</Text>
    </Box>
  );
}

/**
 * The one live region: a rule and the prompt line. **Deliberately not a bordered box.**
 *
 * A bordered `Box` fills the width, so each of its rows is exactly `columns` wide — and a line
 * exactly as wide as the terminal wraps to TWO rows the instant the window narrows by one column.
 * ink then erases the number of rows it believes it wrote, which is now too few, and every resize
 * step strands another frame. That is the stacked-box wreckage, and no amount of erasing harder
 * fixes it: the frame ink is trying to erase is not the shape the terminal is holding.
 *
 * So the fix is to stop producing full-width rows. The rule is `columns - 1`, which cannot wrap,
 * and the prompt line is as long as what you typed. An empty prompt is one short row, which is the
 * common case and now reflows into nothing at all.
 *
 * `width` is passed in rather than read here so the component stays pure and the caller does the
 * measuring — ink re-renders on resize, so it is read fresh every frame either way.
 *
 * **A long line WRAPS.** It used to scroll horizontally, on the theory that wrapping corrupts ink's
 * erase count. That was the wrong lesson: ink's count is only wrong for rows *we* size to the width,
 * which the terminal then re-wraps unseen. Text ink wraps itself is measured by Yoga and counted
 * correctly — so letting it wrap is both what a text box should do and the safer of the two.
 *
 * **`»` is always the marker, working or not.** It was briefly replaced by `···` while busy, which
 * removed the "this is where you type" affordance at the exact moment reassurance is wanted — and
 * you *can* still type then, so the prompt was lying. Busy is reported by the status word instead.
 */
/**
 * The prompt line — and the one part of the live region with no bound of its own, which is why it
 * wraps its own text instead of handing whole lines to ink.
 *
 * The region must stay SHORTER than the terminal. At `rows` or taller ink stops using `log-update`
 * and writes `clearTerminal + fullStaticOutput + output` instead: the entire conversation, re-dumped
 * on every keystroke. Measured before this cap, on a 30-row terminal, a 40-line paste produced five
 * of those in one turn — and pasting a long message is completely ordinary. Everything else in the
 * region is bounded by construction (the machinery run is collapsed, the menu is `MENU_ROWS`), so the
 * box is what has to yield: it draws a window of display rows that always holds the cursor, and says
 * `cur/total` where the newline hint goes when there is more text than fits.
 *
 * Only the DRAWING is windowed. `edit.text` is untouched, so Enter still sends the whole buffer.
 *
 * The rows still say `wrap="wrap"`, and that is not a leftover: a row is already `w` characters and the
 * box is `cols`, so for anything ASCII there is nothing left for ink to break. `truncate` would make
 * the height exact even for wide glyphs — ink measures in columns, so it would cut a CJK row instead of
 * letting it wrap — but the thing it would cut is text you just typed, and hiding that is worse than
 * the cap being approximate. So a wide-glyph line can still wrap late and cost a row beyond the budget,
 * which is the same ceiling `display` already carries.
 */
export function InputBox(
  { edit, cols, maxRows, keys }: { edit: Edit; cols: number; maxRows: number; keys?: string },
) {
  const lines = edit.text.split("\n");
  // Which logical line the cursor is on, and where in it.
  let row = 0;
  let col = edit.cur;
  while (row < lines.length - 1 && col > lines[row].length) {
    col -= lines[row].length + 1;
    row++;
  }
  col = Math.min(Math.max(0, col), lines[row].length);
  // `cols - 3` leaves the two-column marker and one for the block cursor, which sits one PAST the last
  // character at the end of a full row: a row reaching `cols` would be the full-width row that
  // miscounts (see `cols`).
  const w = Math.max(8, cols - 3);
  const { rows: all, startOf } = display(lines, w);
  // The cursor's display row, clamped to the rows this logical line actually produced — at the end of
  // an exactly-full row the arithmetic points one row further than `display` made.
  const end = (startOf[row + 1] ?? all.length) - 1;
  const cur = Math.min(startOf[row] + Math.floor(col / w), end);
  const at = col - (cur - startOf[row]) * w;
  // The window always contains the cursor, and only scrolls when the text does not fit.
  //
  // ponytail: no remembered top, so the cursor is pinned to the last row whenever it scrolls — which
  // is where typing happens, but it means moving UP through a long message scrolls a row at a time
  // instead of travelling within the window. One ref would buy a stable window if that starts to
  // matter for editing long pastes.
  const top = windowTop(all.length, cur, maxRows);
  // The trailing hint, which is one slot and three uses in priority order. `keys` is the open menu's,
  // and it goes HERE rather than on a row of its own because a row would double what the menu costs the
  // live region — and while a menu is open the line is a bare `/word`, so the slot is free anyway.
  const hint = keys ??
    (all.length > maxRows
      ? `  (${cur + 1}/${all.length} · Enter send)`
      : lines.length > 1
      ? "  (Ctrl-J newline · Enter send)"
      : "");
  return (
    <Box flexDirection="column">
      {all.slice(top, top + maxRows).map((line, i) => {
        const abs = top + i;
        // A block cursor drawn with inverse video, since ink owns the real cursor's position. Split by
        // code point, not index: slicing mid-surrogate emits half an emoji, of unpredictable width.
        const chars = [...line];
        return (
          <Text key={i} wrap="wrap">
            {abs === 0 ? <Text color="green" bold>{PROMPT}</Text> : "  "}
            {abs === cur
              ? (
                <>
                  {chars.slice(0, at).join("")}
                  <Text inverse>{chars[at] ?? " "}</Text>
                  {chars.slice(at + 1).join("")}
                  {
                    /* Only when it FITS. Every row but the last is exactly `w` characters, so appending
                    the hint to a full one wrapped it and the box drew `maxRows + 1` — spending the one
                    slack row the budget keeps for a wrapping machinery line. Measured: 9 rows against a
                    budget of 8, at most widths, whenever the cursor sat on a filled row. */
                  }
                  {chars.length + hint.length <= w ? <Text dimColor>{hint}</Text> : null}
                </>
              )
              : line}
          </Text>
        );
      })}
    </Box>
  );
}

/**
 * The system-status row: one dim line for what loom is holding.
 *
 * Re-read from the tree on every frame, with no timer of its own: `App` already re-renders on
 * every store commit — an exec starting, an exec finishing, a spawn, a turn ending — and those are the same
 * moments these counts change at. A polling interval would instead repaint the live region while
 * you are typing, and for nothing most of the time.
 *
 * Nothing is drawn before `start()`, and nothing while the session holds nothing: a conversation
 * you have not spoken in owns no processes (a repl is made by the exec that names it), and a row of
 * zeroes is the first thing you would want gone.
 */
function SystemLine({ session }: { session: Session }) {
  const s = systemStatus(session);
  if (!s) return null;
  const line = formatStatus(s);
  return line ? <Text dimColor>{line}</Text> : null;
}

/**
 * The completion menu: the matching commands, with the highlight on one.
 *
 * Rendered from `edit.text` on every frame rather than stored, so it cannot disagree with the
 * line you can see. Nothing is drawn when nothing matches — a stray `/` should not flash a box.
 *
 * Exactly `MENU_ROWS` tall while it is open — never the length of the list — and bottom-aligned so the
 * rows sit against the prompt. A completion menu cannot go to the alternate screen the way a report
 * does, since it has to sit beside the line it is completing, so instead it is made not to change the
 * region's height at all: see `MENU_ROWS` for the count and the displaced rows below for what pays for
 * it. Its keys go on the PROMPT row (`InputBox`), because a row of their own would put the cost back.
 *
 * The blank rows carry a SPACE for the same reason the separator above the status row does: an empty
 * `<Text>` has no children, so Yoga measures it at height zero and no row is drawn at all — which
 * would give back exactly the variable height this is here to remove. Keyed by SLOT, so scrolling and
 * narrowing change each row's text rather than unmounting a node and mounting another (see `Pager`).
 */
export function Menu({ items, at }: { items: { name: string; help: string }[]; at: number }) {
  if (!items.length) return null;
  const w = Math.max(...items.map((i) => i.name.length));
  const { top, shown } = menuWindow(items, at);
  const cur = Math.min(at, items.length - 1) - top;
  const pad = MENU_ROWS - shown.length;
  return (
    <Box flexDirection="column" paddingX={1}>
      {Array.from({ length: MENU_ROWS }, (_, i) => {
        const it = shown[i - pad];
        return (
          // `truncate`, because the promise is a CONSTANT height and a help string decides whether a
          // row fits. Measured before this: 5 rows at 40 columns and 4 at 65, against a promised 3 —
          // so the menu grew the live region on any window under about 72 columns, which is the
          // disturbance it exists to avoid.
          <Text
            key={i}
            inverse={!!it && i - pad === cur}
            dimColor={i - pad !== cur}
            wrap="truncate"
          >
            {it ? `/${it.name.padEnd(w)}  ${it.help}` : " "}
          </Text>
        );
      })}
    </Box>
  );
}

export function Pager(
  { mode, rows, cols }: { mode: Extract<Mode, { kind: "pager" }>; rows: number; cols: number },
) {
  const { rows: view } = display(mode.lines, cols, "word");
  const shown = view.slice(mode.top, mode.top + rows);
  const at = Math.min(mode.top + rows, view.length);
  const find = mode.find;
  // Keys are indexed WITHIN the viewport, never by absolute row. Scrolling then changes each slot's
  // text instead of unmounting one node and mounting another, so a yoga node is not freed per
  // keystroke — see the `<Static>` note in App for why a freed yoga node is not a harmless leak here.
  // The viewport is also padded to a constant height, so the node count never changes either.
  const slots = Array.from({ length: rows }, (_, i) => shown[i] ?? "");
  return (
    <Box flexDirection="column" width={cols}>
      {
        /* `truncate` on all three kinds of row, or the height is a guess. Measured: this header is
        63–65 characters, so below 66 columns it wrapped and the frame was `rows + 3` — and past the
        terminal height ink re-dumps the whole conversation per keystroke. The slots are already wrapped
        to `cols` by `display`, so truncate only bites a row of WIDE glyphs, where `display` counted
        characters and the terminal counts columns; losing the tail of one beats losing the budget. */
      }
      <Text dimColor wrap="truncate">
        {mode.title} — j/k, d/u half, space/b page, g/G, / search, n/N, q close
      </Text>
      {slots.map((l, i) => <Text key={i} wrap="truncate">{mark(l || " ", find?.q)}</Text>)}
      <Text dimColor wrap="truncate">
        {find?.typing ? `/${find.q}` : `${at}/${view.length}${find?.q ? `  /${find.q}` : ""}`}
      </Text>
    </Box>
  );
}

/**
 * A row with every occurrence of `q` in reverse video — how `less` marks a search, and for its reason:
 * jumping to a hit tells you which LINE matched, not which word, and on a 200-column line of JSON that
 * is most of the work left over.
 *
 * All the matches on screen, not just the current one, which is also `less`'s default (`-G` turns it
 * off there). Case-insensitively, because the search is.
 *
 * Reverse video rather than a colour: it survives a monochrome terminal and cannot collide with the
 * markdown palette. It adds no columns, so the row's width and the frame's height are unchanged —
 * `height_test.tsx` covers that.
 *
 * ponytail: matches are found in the DISPLAY row, so a match split by a wrap is not highlighted (both
 * halves are shorter than the query). Finding them in the logical line and mapping offsets through
 * `startOf` would fix it; queries are short and the boundary is one column wide, so it has not been
 * worth the arithmetic. The jump itself is unaffected — that searches logical lines.
 */
export function segments(line: string, q?: string): { text: string; hit: boolean }[] {
  if (!q) return [{ text: line, hit: false }];
  const hay = line.toLowerCase();
  const needle = q.toLowerCase();
  const out: { text: string; hit: boolean }[] = [];
  let i = 0;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, i)) {
    if (at > i) out.push({ text: line.slice(i, at), hit: false });
    out.push({ text: line.slice(at, at + q.length), hit: true });
    i = at + q.length;
  }
  if (i < line.length) out.push({ text: line.slice(i), hit: false });
  return out;
}

/** `segments` as rows of `<Text>`. Split in two so the arithmetic is testable without a renderer. */
function mark(line: string, q?: string): React.ReactNode {
  const parts = segments(line, q);
  if (parts.length === 1 && !parts[0].hit) return line;
  return parts.map((p, i) => p.hit ? <Text key={i} inverse>{p.text}</Text> : p.text);
}

/**
 * The session picker, windowed for the reason `InputBox` is: it drew EVERY saved session, and sessions
 * accumulate on their own — 58 in this workspace, so a 59-row overlay on a 30-row terminal, which is
 * ink's re-dump-everything branch. Measured with 40 sessions before the window: three `clearTerminal`s
 * in one `/resume`, the first written immediately after the switch to the alternate screen.
 */
export function Picker(
  { mode, rows, cols }: { mode: Extract<Mode, { kind: "picker" }>; rows: number; cols: number },
) {
  const top = windowTop(mode.items.length, mode.at, rows);
  return (
    // Bounded and truncated, which windowing the item COUNT did not achieve on its own: a session row
    // is ~87 characters, so under about 88 columns every one of them wrapped and 12 windowed items drew
    // 26 rows. Measured across widths before this: 39 rows at 40 columns, 26 at 80, 14 only at 140.
    <Box flexDirection="column" width={cols}>
      <Text dimColor wrap="truncate">{mode.title}</Text>
      {mode.items.slice(top, top + rows).map((item, i) => {
        const at = top + i === mode.at;
        return <Text key={i} inverse={at} wrap="truncate">{at ? ` ${item} ` : `  ${item}`}</Text>;
      })}
      <Text dimColor wrap="truncate">{`  ${mode.at + 1}/${mode.items.length}`}</Text>
    </Box>
  );
}

/**
 * Logical lines → the DISPLAY rows they occupy at `width`, plus where each logical line starts.
 *
 * The pager scrolls display rows, not logical lines, and that is not cosmetic. A transcript line is
 * routinely hundreds of columns (a tool result is one JSON line, capped at `maxInlineBytes` = 8 KiB;
 * the system prompt has an 843-column bullet), so a viewport of N logical lines laid out N*k rows tall.
 * Once that exceeds the terminal, ink takes its `outputHeight >= stdout.rows` branch and writes
 * `clearTerminal + fullStaticOutput + output` — the ENTIRE conversation re-dumped, on every keystroke.
 * Wrapping here keeps the laid-out height equal to the viewport, so that branch is never reached.
 *
 * `startOf` exists for search: a match is found in the LOGICAL line (a query must not be missed because
 * a wrap fell through the middle of it) and then scrolled to by display row.
 *
 * ponytail: counts characters, not display columns, so a CJK or emoji line wraps late by the number of
 * wide glyphs on it. The transcript is overwhelmingly ASCII; swap in a width function if that changes.
 *
 * **A WORD IS NEVER CUT IN HALF in the pager** (`breakAt: "word"`). A `/prompt` line is one paragraph and
 * runs to 1,260 characters (`help(search)`'s description), and a row chopped by column does not read as a
 * wrap: it reads as text with something missing. Xiaohu read `search(pat` / `tern` in a saved `/prompt`
 * and went looking for the line-continuation backslash that had "eaten" the newline — the text was clean,
 * and this function was the chopper (a 204-column terminal is `cols` 203, so every row was exactly 203
 * code points, mid-word, 2026-10-21). The input box keeps `breakAt: "column"`, and not by inertia: its
 * cursor is `col / width` and `col - row * width` (see `InputBox`), which a ragged row would falsify.
 */
export function display(
  lines: string[],
  width: number,
  /** Where a row may end: `"column"` anywhere, `"word"` after a space when the window holds one. */
  breakAt: "column" | "word" = "column",
): { rows: string[]; startOf: number[] } {
  const w = Math.max(1, width);
  const rows: string[] = [];
  const startOf: number[] = [];
  for (const line of lines) {
    startOf.push(rows.length);
    if (line.length <= w) {
      rows.push(line);
      continue;
    }
    // By CODE POINT past the fast path, not by index: `slice` at a fixed offset can cut a surrogate
    // pair in half, and half an emoji is a glyph of unpredictable width — which matters most in the
    // input box, where a row's width is what keeps the region's height honest.
    const chars = [...line];
    let i = 0;
    while (i < chars.length) {
      // The rest of a logical line is its last row, as it always was.
      if (chars.length - i <= w) {
        rows.push(chars.slice(i).join(""));
        break;
      }
      let end = i + w;
      if (breakAt === "word") {
        // The LAST space that fits, and the space stays on the row it ends, so a logical line's rows
        // still concatenate back to it exactly. The search stops at `i + 2` because a row holding
        // nothing but the leading space is not a break at a word boundary; a word longer than the
        // window has to be cut somewhere, and `end` — the column — is where.
        for (let k = end; k > i + 1; k--) {
          if (chars[k - 1] === " ") {
            end = k;
            break;
          }
        }
      }
      rows.push(chars.slice(i, end).join(""));
      i = end;
    }
  }
  return { rows, startOf };
}

/** Pager keys. Pure, so scrolling and search are testable without a terminal. */
export function pagerKey(
  m: Extract<Mode, { kind: "pager" }>,
  key: { text?: string; name?: string },
  rows: number,
  cols: number,
): Mode {
  // A chunk can carry SEVERAL keys. `decode` batches a printable run on purpose — a paste must be one
  // insert, not N re-renders — so the terminal hands "gg" over as a single `{text:"gg"}`, and holding
  // `j` arrives as "jjj". Comparing against one character meant every one of those did nothing, which
  // is why `gg` never reached the top. Fold, so each character acts in turn.
  //
  // Not while typing a query: there a batched run IS the paste it looks like, and appends whole.
  if (key.text && [...key.text].length > 1 && !m.find?.typing) {
    let cur: Mode = m;
    for (const ch of key.text) {
      if (cur.kind !== "pager") return cur; // `q` mid-run closes it; the rest is not ours
      cur = pagerKey(cur, { text: ch }, rows, cols);
    }
    return cur;
  }

  const { rows: view, startOf } = display(m.lines, cols, "word");
  const last = Math.max(0, view.length - rows);
  const to = (top: number) => ({ ...m, top: Math.max(0, Math.min(last, top)) });

  // The `/` prompt owns every key while it is open, or typing "j" would scroll instead of searching.
  if (m.find?.typing) {
    const q = m.find.q;
    if (key.name === "escape" || key.name === "cancel") return { ...m, find: undefined };
    if (key.name === "backspace") {
      return q ? { ...m, find: { q: q.slice(0, -1), typing: true } } : { ...m, find: undefined };
    }
    if (key.name === "return") {
      // From -1, not 0: `match` starts at `from + step`, so searching from 0 skipped LINE 0 entirely.
      // `/help`'s first line is blank so it hid there, but `/jobs`'s is the root agent and `/prompt`'s
      // is real content — searching for the root's name in `/jobs` reported nothing, and a query that
      // also matched later jumped past the first hit.
      const hit = match(m.lines, q, -1, 1);
      return hit === undefined
        ? { ...m, find: { q, typing: false } }
        : { ...to(startOf[hit]), find: { q, typing: false, at: hit } };
    }
    if (key.text) return { ...m, find: { q: q + key.text, typing: true } };
    return m;
  }

  if (key.name === "down" || key.text === "j") return to(m.top + 1);
  if (key.name === "up" || key.text === "k") return to(m.top - 1);
  // A whole window. `right`/`left` are in here because that is how Ctrl-F and Ctrl-B arrive (see
  // `CONTROL`), and they are `less`'s page keys — they were dead in this mode while `f` and `b` worked,
  // which is the sort of gap a keymap accumulates. The arrows come along for free: `less` uses them to
  // scroll sideways and this pager wraps instead, so they had no other job.
  if (key.text === " " || key.text === "f" || key.name === "pageDown" || key.name === "right") {
    return to(m.top + rows);
  }
  if (key.text === "b" || key.name === "pageUp" || key.name === "left") return to(m.top - rows);
  // Half a window, `less` and vim's split: `d`/`u` (and Ctrl-D/Ctrl-U) move half, space/`b` and the
  // Page keys move whole. The named keys are the EDITOR's meaning for those bytes — Ctrl-D is `eof`
  // and Ctrl-U is `killToStart` there — because `decode` maps bytes to keys without knowing the mode,
  // and the pager is the mode that reads them as motion. Ctrl-D cannot end the session from here: the
  // pager branch of the key loop runs before `applied.eof` is ever looked at.
  const half = Math.max(1, rows >> 1);
  if (key.text === "d" || key.name === "eof") return to(m.top + half);
  if (key.text === "u" || key.name === "killToStart") return to(m.top - half);
  if (key.text === "g" || key.name === "home") return to(0);
  if (key.text === "G" || key.name === "end") return to(last);
  if (key.text === "/") return { ...m, find: { q: "", typing: true } };
  // `n`/`N` step between matches, from the match we are ON rather than from the viewport.
  //
  // It used to ask `startOf.findIndex((s) => s >= m.top)`, which is two bugs: mid-wrap that returns the
  // line AFTER the one containing `top`, so `n` skipped a match (and `/prompt`'s lines are routinely
  // hundreds of columns, so mid-wrap is the normal state there); and near the end `to()` clamps `top`,
  // so several matches share one viewport and `n` could not get past the first.
  if ((key.text === "n" || key.text === "N") && m.find?.q) {
    const from = m.find.at ?? lineAt(startOf, m.top);
    const hit = match(m.lines, m.find.q, from, key.text === "n" ? 1 : -1);
    return hit === undefined ? m : { ...to(startOf[hit]), find: { ...m.find, at: hit } };
  }
  // `q`, Esc, Enter and Ctrl-C all leave. Ctrl-C was the one that did nothing here, which made it the
  // only mode you could not get out of with the key that means "stop" — and on the alternate screen,
  // with the conversation hidden, that is the worst place for it. Enter is a divergence from `less`
  // (where it scrolls a line) kept on purpose: an extra way out beats fidelity.
  if (
    key.text === "q" || key.name === "escape" || key.name === "return" || key.name === "cancel"
  ) return { kind: "input" };
  return m;
}

/** The logical line that display row `row` belongs to — the last one that starts at or before it. */
function lineAt(startOf: number[], row: number): number {
  let i = 0;
  while (i + 1 < startOf.length && startOf[i + 1] <= row) i++;
  return i;
}

/** First logical line at/after `from` in direction `step` containing `q`, case-insensitively. */
function match(lines: string[], q: string, from: number, step: 1 | -1): number | undefined {
  if (!q) return undefined;
  const needle = q.toLowerCase();
  for (let i = from + step; i >= 0 && i < lines.length; i += step) {
    if (lines[i].toLowerCase().includes(needle)) return i;
  }
  return undefined;
}

/**
 * Picker keys. Returns the next mode and, if one was chosen, its index.
 *
 * It takes the PAGER's motion keys, because the two are the same kind of thing — a windowed list on
 * the alternate screen — and it had only `j`/`k` and the arrows. That was fine when a workspace had
 * three sessions; this one has 58, and stepping one row at a time through them with `d`/`u` and
 * `g`/`G` sitting unbound is a keymap that fell behind its own screen. `rows` is the window, so a page
 * here means the same distance it means in the pager.
 *
 * Single steps WRAP and pages CLAMP, on purpose: wrapping is what makes the last entry one `k` away
 * from the first in a short list, while a page that wrapped would jump the far end of a long one
 * behind your back.
 */
export function pickerKey(
  m: Extract<Mode, { kind: "picker" }>,
  key: { text?: string; name?: string },
  rows = 10,
): [Mode, number?] {
  const n = m.items.length;
  const to = (at: number): [Mode] => [{ ...m, at: Math.max(0, Math.min(n - 1, at)) }];
  const half = Math.max(1, rows >> 1);
  if (key.name === "up" || key.text === "k") return [{ ...m, at: (m.at - 1 + n) % n }];
  if (key.name === "down" || key.text === "j") return [{ ...m, at: (m.at + 1) % n }];
  if (key.text === " " || key.text === "f" || key.name === "pageDown" || key.name === "right") {
    return to(m.at + rows);
  }
  if (key.text === "b" || key.name === "pageUp" || key.name === "left") return to(m.at - rows);
  // Ctrl-D and Ctrl-U arrive under the editor's names for those bytes, as they do in the pager.
  if (key.text === "d" || key.name === "eof") return to(m.at + half);
  if (key.text === "u" || key.name === "killToStart") return to(m.at - half);
  if (key.text === "g" || key.name === "home") return to(0);
  if (key.text === "G" || key.name === "end") return to(n - 1);
  if (key.name === "return") return [{ kind: "input" }, m.at];
  if (key.text === "q" || key.name === "escape" || key.name === "cancel") {
    return [{ kind: "input" }];
  }
  return [m];
}

const label = (s: SessionInfo) =>
  `${String(s.turns).padStart(4)} msg  started ${when(s.created)}  used ${when(s.at)}  ${
    s.last.slice(0, 44) || "(no user message)"
  }`;

/** Coarse age, which is all you need to tell two saved conversations apart. */
function when(at: number): string {
  const mins = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (mins < 60) return `${mins}m ago`.padStart(8);
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`.padStart(8);
  return `${Math.round(mins / 1440)}d ago`.padStart(8);
}

async function runCommand(line: string, session: Session): Promise<CommandResult | null> {
  // parseCommand, not a startsWith of its own: a separate guard disagrees with dispatch's about
  // " /promt", which then reaches the model instead of being rejected.
  if (!parseCommand(line)) return null;
  try {
    return await dispatch(line, { session, arg: "" });
  } catch (e) {
    return { text: `[loom] ${e instanceof Error ? e.message : String(e)}` };
  }
}
