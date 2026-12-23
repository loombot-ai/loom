# `loom/cli/` — the terminal interface

One driver, and the only place that knows about a terminal. Everything it touches is
[`../session.ts`](../session.ts), so a different front end (web UI, notebook) is **another folder
like this one**, not a refactor of loom.

| File            | What it does                                                                                                                                                                                                                                                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mod.ts`        | The public face: `chat`, `observe` (both core callbacks become "re-read the transcript"), `paint`, `spaced`. `main.ts` loads **this** with `await import`, so a one-shot run never resolves the UI.                                                                                                                                       |
| `tui.tsx`       | The ink (React) tree: a `<Static>` log of frozen items, then one `columns - 1` wide live region holding the still-growing collapsed run of machinery, the system-status row and a borderless prompt line, separated by blank rows. Pager and picker are modes.                                                                            |
| `editor.ts`     | Input as a **pure reducer** — `decode` turns bytes into keys, `applyKey` applies one. Every binding is testable without a terminal.                                                                                                                                                                                                       |
| `commands.ts`   | The slash commands as a **table**, each returning data (`text`, `page`, `resume`, `switchTo`) rather than printing. `/help` is generated from the table, so it cannot drift.                                                                                                                                                              |
| `menu.ts`       | The slash-command completion menu, also a **pure reducer**: which commands match a line, and which five keys it takes. Not a mode — completion happens while you type. Also `windowTop`, the one clamp all three drawn lists share.                                                                                                       |
| `transcript.ts` | The **projection**: transcript -> display items (`project`), and where the frozen part of the screen ends (`split`). Pure, and the single source the display is built from.                                                                                                                                                               |
| `store.ts`      | The seam between loom and React, holding **no history of its own**: `sync` folds in what the transcript has gained, `notice` adds a driver line, `setBusy` tracks whose turn it is.                                                                                                                                                       |
| `status.ts`     | The system-status row as a **pure builder**: `systemStatus` reads the worker tree (repls, live sub-agents and workers, process budget, context, cache hit rate and bytes written, and whether the root is inside a `wait`), `formatStatus` renders one line — opening with `running` / `waiting` / `parked`. Testable without a terminal. |
| `markdown.ts`   | **`renderMarkdown`** — the markdown subset a model actually writes, as ANSI, with a shallow lexical **syntax highlighter** for fenced blocks (strings, comments, numbers, keywords per language; whole-line colours for `diff`) and **GFM tables** budgeted to the terminal width.                                                        |

## How to check a change here

Nothing in this folder is provable by a source grep, and several tests in the suite are exactly that
— useful as a record of a structural invariant, not evidence that a keypress does anything.
`assertStringIncludes(src, "session.busy")` passes whether or not the guard it names ever runs.

So there are two levels, and the pure ones are the cheap half: `pagerKey`, `applyKey`, `menuWindow`,
`display` and `windowTop` decide everything and are testable without a terminal. What only a
terminal can answer — a key, raw mode, a signal, the alternate screen, whether anything was redrawn
— has a harness now: **`.loom/library/terminal-ui/`**, which drives the real binary under a pty. Read
its `README.md` before changing anything here. It carries the five traps that have each cost a turn,
including the two that make a correct implementation look broken (`pty.fork` discards stop signals
to an orphaned process group; the welcome banner appears ~0.36s before raw mode, so an early `\r`
inserts a newline instead of sending).

It was written down because it kept being rebuilt: four near-identical pty harnesses in one task,
about fifteen turns, thrown away each time.

## Why ink

For **layout**, and only that. A terminal with a fixed input box, a scrolling log and an occasional
full-screen view is three things competing for one screen — and the hand-rolled version lost that
fight over and over: the pager wanted cooked mode, the picker wanted raw, the input wanted a pending
read, and a `midLine`/`ours` pair existed purely to remember whether the cursor was at column zero.
Those are all the same bug, and a layout engine is the answer to it.

It is bounded by three rules. `cli/` is the **only** folder allowed a third-party dependency;
nothing in `worker/` or `repl/` may import from here; and `main.ts` loads `mod.ts` lazily, so a
Harbor trial never resolves React. Verified: `deno run --cached-only` on the one-shot path does not
touch it, and both gym samples score 1.0 with ink installed.

## What ink does NOT do here: read keys

`useInput` normalises keystrokes, and the two things that were hardest to get right depend on exact
bytes:

- **Bracketed paste.** A terminal sends `\r` for a pasted newline — byte-identical to pressing
  Return — so a multi-line paste used to submit on its first line. `\x1b[?2004h` makes the terminal
  bracket a paste, and everything between the markers is literal. The paste flag survives a chunk
  boundary, because a large paste arrives in several reads.
- **Ctrl-J versus Return.** `\n` and `\r` both end a line as far as any normaliser is concerned.

So raw chunks come from `useStdin`, `editor.ts` decodes and applies them, and ink lays out the
result. Rendering is declarative; input stays explicit.

Multi-line is a plain `\n` inside one string with one cursor — ink handles the wrapping, which is
exactly what the old editor could not, since it drew a single row and moved the cursor with `CUB`.
Up/Down browse **history**, not the lines of the buffer: vertical movement inside the text would
mean mapping an offset to a laid-out row, and the layout is ink's, not ours. The walk ends at your
**unsent draft** — `at === history.length` is the live line, stashed on the way out — so browsing
back through ten messages and returning costs you nothing you had typed.

That history is seeded from the **conversation** (`requests` in `transcript.ts`), not just from this
run. It used to start empty on every launch: `--resume last` restored the transcript to the screen
and to the model, and then ↑ found nothing to recall, which is the one place a person looks for a
message they just sent. It is another projection of the items the screen is built from, so a line
you can see above the prompt is a line ↑ can reach — and a `[loom]` message is neither, because
`project` has already classified it as machinery.

## The input box sits at the bottom because it is drawn last

There is no cursor arithmetic here and no padding, and that is the whole design: the frame is
`<Static>` log, a blank row, the status line, a blank row, then the box — so the box is the last
thing ink writes and therefore the bottom of the output. `<Static>` scrolls the log above it in the
terminal's own buffer.

### The live region is laid out to `columns - 1`, and that one column is the whole fix

**No live row may be exactly as wide as the terminal.** A row of `columns` characters costs the
terminal _two_ physical rows — the last column leaves it in pending-wrap and the newline that
follows completes it — while ink's `log-update` erases `previousLineCount` **logical** rows. So the
erase comes up one short on every repaint and the leftover stays on screen: the status row stacked
four deep, the input line repeating as fragments.

Both directions were tried and both were wrong:

| approach                             | why it failed                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| cut every live row to `width - 1`    | the width goes stale — narrow the window and the row exceeds it, so the _terminal_ re-wraps it unseen |
| let ink wrap at the full width       | ink wraps to exactly `columns`, which is the full-width row that miscounts                            |
| **lay the region out at `cols - 1`** | ink wraps (so Yoga counts the rows and it reflows), and no row it produces can wrap a second time     |

One `<Box width={cols}>` around the whole live region does it, so the status row, the menu and the
input line all inherit the bound. Verified in a PTY with pyte (`.loom/reflow_probe.py`): typing past
the width with no resize at all, a 14-step drag-shrink 140→62, and a drag both ways — one status row
and one live prompt row in every case.

**Scrolling up moves the viewport off the live region, and that is correct.** loom is an _inline_
TUI — no alternate screen, no mouse tracking, purely relative cursor motion — so the scroll wheel is
the terminal's scrollback, and the app is not even told it happened (measured: zero bytes read from
the app when the user scrolls). Scroll back down and the box is exactly where it was. The only way
to keep the box fixed while old output scrolls under it is the alternate screen, which costs the
scrollback log — a bad trade for a tool whose transcript you want to keep, and the reason `<Static>`
exists.

### Why the padding that used to be here was removed

An earlier fix wrote a screenful of `\n` before the first render, and again on every resize, to push
the box down. It made both complaints worse, because **a newline is a real line in the scroll
buffer**: a screenful of them is a screenful of _blank scrollback_. Scroll up and the void you find
where the conversation should be is not the box coming loose — it is the empty history that was
written above it.

It also broke resize outright. ink already listens for `resize` (`Ink.resized` → `calculateLayout`

- `onRender`), so the second handler was redundant; worse, `onRender` **skips the write when the new
  frame is byte-identical to the last one**. The padding moved the cursor down a screen, the repaint
  was then suppressed as a duplicate, and the box was left off-screen entirely until some keystroke
  changed a byte. Measured in a PTY at 20x80, one turn of conversation:

|              | one drag-resize (30 steps) | scrollback          | box after resize       |
| ------------ | -------------------------- | ------------------- | ---------------------- |
| with padding | 783 newlines               | 705 rows, 87% blank | **absent**             |
| without      | 87 newlines                | 0 blank rows        | present, buffer intact |

Deleting it fixed the reported symptom and the resize behaviour at once, and ink's own handler
reflows the box correctly to every width. `tests/tui_layout_test.ts` pins the property that keeps it
fixed — `tui.tsx` writes nothing to stdout and installs no `resize` handler of its own — since the
temptation to "help" the box into place is exactly what broke it.

A **new** conversation opens with two lines of orientation: the model and any workers you have started, then
the workdir and the four keys worth knowing. A **resumed** one gets its own turns replayed
instead, which says where you are far better than a banner would.

## Ctrl-C interrupts, Esc dismisses, Ctrl-U clears the line

**Ctrl-C means stop.** It used to clear the input line, which left the one key that means "stop"
everywhere else in computing doing something else, and left Esc as the only way to halt a turn. The
rule that produced it is still right and still holds — Ctrl-C must not END the session, because
losing a long message to a fat finger is worse than any keystroke should be — but clearing the line
is `Ctrl-U`, where readline has always kept it, so nothing was lost by handing the key its
conventional meaning. It now also closes the pager, its search prompt and the picker, so "get me out
of this" is one key in every mode.

Esc keeps the same meaning, and keeps its mode-local ones ahead of it: dismiss the menu, close a
report, abandon a search, cancel the picker. Interrupting is what is left when nothing is open.

Either key calls `session.interrupt()`, which aborts the in-flight provider call — the only way to
stop a turn that is waiting on a model, since there is nothing to poll and no state to check — and,
when no call is open (the turn is inside an exec), latches: the turn ends at the exec's return, its
next call refused before it is sent. The
session **stays alive**: the abort happens before any assistant message is pushed, so the transcript
is clean and the turn can simply be redirected by whatever you say next.

It reports what it could stop rather than what you wanted stopped. Code already running inside a
repl is **not** abortable, and that is not a missing verb: a repl is a subprocess holding a live
namespace, so the only way to end an exec is to end the process — `AgentWorker.stopRepl`, and the
cost is always the repl's variables.

**There is no human lever onto it.** `/kill` was one until 2026-09-24 and was removed (Xiaohu: "you
can use a subagent to do it"), so the notice points at the agent instead, and pointing is enough in
the ordinary case: a person speaking is a reason to promote a running exec, so typing "stop that
repl" gets the turn back within ~5s (`repl/repl.ts`) and the agent's `repl_stop` ends it. The window
it does not cover is a provider call in flight — nothing typed ends an exec during one, and the only
bound on it is the ten-minute stall backstop
(loom-hq/docs/tracking/bugs/merged/an-exec-can-hang-for-hours-unseen-and-unkillable.md, defect 2's State).

```
interrupted — say what to do instead
interrupted: the turn stops when the exec running in a repl returns — to end it now, ask the agent to stop that repl (that ends the repl, and its variables with it)
```

### The one place a keymap can quietly diverge is between two views that do the same thing

The `/resume` picker and a report are both windowed lists on the alternate screen, and the picker
had only `j`/`k` and the arrows — fine for the three sessions a workdir starts with, silly for the
58 this one has. It takes the report's motion keys now: `d`/`u` for half a window,
`space`/`f`/PageDown and `b`/PageUp for a whole one, `g`/`G` for the ends. Single steps still
**wrap** and pages **clamp**: wrapping is what puts the last entry one `k` from the first, while a
page that wrapped would throw you to the far end of a long list unasked.

Two more gaps closed at the same time. **Ctrl-F and Ctrl-B page** in a report, which is what they do
in `less`; they arrive as `right`/`left` (see `CONTROL`) and were simply unbound there while `f` and
`b` worked. The arrows come along for free, because `less` uses them to scroll sideways and a report
wraps instead. And **Ctrl-D/Ctrl-U mean half a window** in both views, which collides with `eof` and
`killToStart` in the input box — deliberately: each is unambiguous in its own mode, and both
spellings are what the tool they imitate uses.

## Piped stdin is a supported case, and needs two things

Stdin may be a pipe rather than a terminal, so the UI has to work without one. Raw mode and bracketed paste are skipped (`setRawMode` **throws** on a pipe, which took
the whole input effect down and delivered nothing at all), and `decode` is told it is not a terminal
so a `\n` **submits** — there is no Ctrl-J without a keyboard, and reading it as one meant every
piped line accumulated in the buffer and none was ever sent. EOF ends the conversation, which is the
same statement Ctrl-D makes.

## Three classes of event, which is what keeps the log readable

**The record is the conversation, and nothing else.** Your messages and the agent's answers scroll
into the terminal's own scrollback; everything about _how_ an answer was reached is machinery, is
grey, and folds away when the answer arrives. A turn that runs thirty execs used to bury its own
answer under thirty rows nobody ever re-read.

| Class         | Examples                                                  | Behaviour                                                                                                                          |
| ------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **durable**   | your message, the agent's answer                          | scrolls, kept forever                                                                                                              |
| **machinery** | tool calls, their results, repl output, `[loom]` messages | collapsed to `[N worker messages…]` plus the last couple of lines; the trailing run is redrawn in place until something follows it |
| **status**    | a model call, an exec in flight                           | one line, replaced                                                                                                                 |

Machinery is collapsed to `[N worker messages…]` plus the last couple of lines, grey — see `paint`
in `mod.ts`.

```
… 4 earlier
[repl] $ const cwd = Deno.cwd(); return "cwd: " + cwd;
[repl] cwd: /app
[reviewer w-2] idle: found three issues
[repl] running…
```

Four rows, not one: a single line is a progress spinner, and what you want is the _sequence_. The
window is cleared by a handoff **and** by your next message — both mean that turn is over.

**Two exceptions stay durable**, because they outlive the turn: a **promoted** exec (its output
arrives after the answer, which is baffling with no line on screen saying so) and a **failed** one
(usually the thing you are about to ask about). A finished `llm` prints nothing at all — forty
`llm 2.9s` rows are forty rows of no content.

Nothing is lost by folding: it is all in the traces, the repl logs and `/jobs`. A preview is the
**first line plus a count** (`line one… (+81 lines)`), not every line flattened together — a value
carrying a whole file used to collapse into one unreadable row.

## Commands return data

Nothing here writes to stdout — under ink a stray `console.log` lands mid-frame. A command describes
what should happen (`text`, `page`, `resume`, `switchTo`) and `tui.tsx` renders it, which is also
what made `/jobs` and `/prompt` testable as plain string builders.

**A report pages; an event goes to the log.** `text` appends to the conversation and is for the one
line that belongs in the record — "switching to …", "not started", "no command /foo". `page` opens
the pager, and that is where every report goes: `/help`, `/prompt`, `/jobs`. `/help` and `/jobs`
used to append, and in the log a report is worse than untidy — it scrolls away with the
conversation, it cannot be searched, and it sits in the scrollback interleaved with the conversation
as though the agent had said it. The dividing line is report versus event and **not length**, so a
one-line report still pages and a multi-line error still lands in the log where you can scroll back
to it.

## The input box has a row budget, because it is the one part that can grow

Everything else in the live region is bounded by construction — the machinery run is collapsed to a
count and two tail lines, the menu is `MENU_ROWS` — but a message can be any length, and pasting a
long one is ordinary. Past the terminal's height ink stops using `log-update` and writes
`clearTerminal + fullStaticOutput + output`: the whole conversation, re-dumped on every keystroke.
Measured before the cap, on a 30-row terminal, a 40-line paste produced **five** of those in one
turn; after it, zero.

So the box gets what is left of the rows and draws a window of display rows that always contains the
cursor, saying `cur/total` where the newline hint goes. It wraps its own text with `display()` for
the same reason the pager does — the height has to be known here, not decided by ink after the fact.
Only the drawing is windowed: `edit.text` is untouched, so Enter still sends the whole buffer.

Two known ceilings, both `ponytail:`-marked. The machinery run is counted in logical lines plus a
row of slack rather than measured wrapped, because it arrives already coloured. And the rows keep
`wrap="wrap"` rather than `truncate`: truncate would make the height exact even for wide glyphs,
since ink measures in columns, but what it would cut is text you just typed — an approximate cap
beats hiding input.

## An overlay takes the ALTERNATE screen

The pager used to draw in the **live region** — the same frame as the status row and the prompt —
and that is the bug behind "I pressed `q` and my prompt is at the top of the screen". A frame
`rows - 6` tall scrolls the log up by that much when it is written, and `q` then erases those rows
and writes a short frame in their place, so the prompt is left high with dead space under it. The
conversation that scrolled off cannot be recovered: nothing un-scrolls a terminal. Any repaint
afterwards also snaps the view back to the frame, which is why scrolling down and then pressing a
key jumped back up. Measured with pyte at 30 rows: opening pushed a line into scrollback
(`history.top` 0 → 1) and the frame went 0..28; `q` left it 0..8.

`?1049h` saves the primary buffer **and** the cursor, so `?1049l` puts the conversation back exactly
as it was, scroll position included. The overlay gets a whole screen to itself and disturbs nothing
— which is what `less` does, and the reason `q` now feels like leaving `less`.

`overlay()` in `tui.tsx` is the one writer, and `ctl.clear()` — ink's own — is called on both sides,
where the order is the whole trick:

| step       | why                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| clear, in  | erases the live region **before** the buffer is saved, so the restored screen ends at the log and the prompt is written back fresh underneath instead of appearing twice              |
| `?1049h`   | must be written **before** React renders, or ink draws the overlay on the primary screen first — which is the original bug                                                            |
| clear, out | erases the overlay from the alternate buffer, leaving `log-update`'s line count at zero; without it ink's next repaint erases a screenful of the restored conversation it never wrote |
| `?1049l`   | the primary buffer and cursor come back                                                                                                                                               |

Verified on the byte stream at 30 rows: `eraseLines(5)`, `ALT_ON`, the pager frame; then
`eraseLines(30)`, `ALT_OFF`, the live region — and the first erase after the switch back is **5**
lines, not a screenful, which is what proves ink's count came back in step. No `clearTerminal`
anywhere, so the full-redump branch is never reached either.

Two things fall out of it. `viewport()` is `rows - 3` rather than `rows - 8`, because the overlay no
longer shares the screen with the status row and the prompt — two rows for its own header and
footer, and one of slack, since at exactly `rows` ink stops using `log-update` and writes
`clearTerminal + fullStaticOutput + output` instead. And `<Static>`'s item list is **held** while an
overlay is up: `<Static>` writes each new item to stdout exactly once, and stdout is the alternate
buffer, so an item appended there would be discarded with it and never reach the log — the agent can
be working while you read `/prompt`. Whatever arrived flushes in order on the way back.

The completion menu is the one thing that still changes the live region's height, and that part is
inherent: it has to sit next to the line you are typing, so it cannot go on another screen. What was
fixable is that the height used to follow the **narrowing list** — `/` matches every command, `/p`
two of them — so the frame was resized on nearly every keystroke of a command. Measured at 30 rows:
`/` grew it to rows 0..14, then `p` shrank it to 0..12. It is `MENU_ROWS` tall whenever it is open
now, bottom-aligned against the prompt, so opening and closing each cost one change and typing costs
none.

## The pager is a SIBLING of `<Static>`, never a replacement

Entering the pager used to `return <Pager …>` in place of the whole tree. That unmounts `<Static>`,
and ink's `finalizeInitialChildren` sets `rootNode.staticNode = node` and **never clears it** — so
unmounting frees the static box's yoga node while `renderer()` keeps calling
`node.staticNode.yogaNode.getComputedWidth()` on it. A freed yoga node does not throw: measured, it
returns `0` and then garbage (`8589934592`) once the WASM heap churns, and ink passes that in as a
width. The symptom is `RuntimeError: memory access out of bounds` from `yoga-wasm`, part-way through
a scroll rather than on open, because it needs the heap to have moved. So the pager and the picker
render **beside** `<Static>` and the live region is hidden with `display: none`, which keeps its
nodes alive.

The pager paginates **display rows**, not logical lines (`display()` in `tui.tsx`). A transcript
line is routinely hundreds of columns, so a window of N logical lines laid out N×k rows tall; past
the terminal height ink takes its `outputHeight >= stdout.rows` branch and writes
`clearTerminal + fullStaticOutput + output` — re-dumping the whole conversation on every keystroke.
Rows are padded to a constant count and keyed by **viewport slot**, so scrolling reuses yoga nodes
instead of freeing and allocating a screenful per keypress.

**Those rows break at WORD boundaries** (`display(lines, cols, "word")`), because they are drawn as
separate lines: a column-cut row arrives in the scrollback — and in anything a reader copies out —
as text with a word sliced in half, which does not read as a wrap. Measured on `/prompt` at 203
columns, the fixed-column break cut 27 words in half; at a word boundary, none, and no row is wider.
The INPUT BOX keeps the column break: its cursor is `col / width`, which a ragged row would falsify.

**A search marks every occurrence on screen in reverse video**, which is `less`'s default too (`-G`
turns it off there), and for its reason: landing on a hit tells you which LINE matched, not which
word, and on a 200-column line of JSON that is most of the work left over. The marking is a pure
split (`segments`), so it is testable without a renderer — `frame()` cannot see colour, because
chalk decides its level from the real `process.stdout` and a fake stream is not a TTY.

`n`/`N` step from the match, not from the viewport, and that took a `find.at` to fix. `top` is a
display row: near the end of a document it is clamped to the last window, so several matches shared
one value and `n` could not get past the first; and mid-way through a wrapped line it is ambiguous,
so `startOf.findIndex((s) => s >= top)` named the line AFTER the one containing it and `n` skipped a
match. The initial search also started at line 0 and `match` steps before it looks, so **line 0 was
never searched** — invisible in `/help`, whose first line is blank, and wrong in `/jobs`, whose
first line is the root agent.

Keys are `less`'s, because that is the pager everyone reaching for this already knows: `j`/`k` or
↑/↓ a row, `d`/`u` (or Ctrl-D/Ctrl-U) **half** a window, `space`/`f`/PageDown and `b`/PageUp a
**whole** one, `g`/`G` to the ends, `/` then Enter to search with `n`/`N` to walk the matches, `q`
to close. Ctrl-D cannot end the session from in here — the pager branch of the key loop runs before
`applied.eof` is looked at — and the half-page keys arrive under the **editor's** names for those
bytes (`eof`, `killToStart`), since `decode` maps bytes to keys without knowing the mode.

PageUp/PageDown are decoded in `editor.ts` even though the input box ignores them, because not
decoding them was worse than a no-op: `\x1b[6~` fell through as a bare Escape, which closes the
pager, followed by the literal text `[6~` typed into the prompt behind it.

`pagerKey` folds a **multi-character** `key.text` one character at a time, because `decode` batches
a printable run on purpose (a paste must be one insert) — so `gg` arrives as one `{text: "gg"}` and
a held `j` as `{text: "jjj"}`, and comparing against a single character made every one of those a
silent no-op. The exception is while the `/` prompt is open, where a chunk is query text. Search
runs over logical lines so a wrap cannot hide a match, then scrolls to that line's first display
row.

## The status row goes ABOVE the box

`tui.tsx` has one invariant — the input box is the **last** row ink draws — so a row below the
prompt is not a style choice, it is the stacked-frame bug back again (`tests/tui_layout_test.ts`
pins it). Everything that is not the conversation therefore renders in the column above: the
collapsed run of machinery, the status row, then the completion menu nearest the line it is
completing, with a blank row on either side of the status row.

Within that column, **events above, state below**: the activity window is what just happened, the
status row is what loom is holding right now, and the newest event should not be the thing pushed
furthest from your eye.

It is read from the tree on every frame rather than pushed into `store.ts`, because it is state and
not an event. There is no moment at which a repl count "happens", and a snapshot that is never
stored cannot go stale. Re-rendering is free: `App` already repaints on every store commit, which is
when these counts change. **No timer** — an interval would repaint the live region while you type
and for nothing most of the time.

A session holding nothing gets **no row**. A repl is created by the exec that first names one, so "0
repls · procs 0/32" is the honest state of every conversation before its first exec, and a row whose
only content is its own presence is the chrome this was not meant to become.

`/jobs` marks a worker's own lines `·` and its children `└─`, because indentation alone cannot say
which is which — at a plain indent step it read as `repl > worker`, implying a repl owned the
workers started from it. It does not: **a worker belongs to the AGENT, not to the repl whose code
started it**, so stopping a repl leaves its workers running and every repl of that agent sees all of
them. Loaded tools are the other way round — `tools.*` is JS objects in one repl's memory — which is
why `repl_stop` is what reclaims them.

`/resume` cannot switch in place: the transcript belongs to a live worker tree, and swapping it
underneath would strand that tree's repls and MCP mounts on a conversation that no longer exists. So
it only _asks_; `chat()` unwinds and `main.ts` closes the session and opens the chosen one — which
is why the resume banner and turn replay happen automatically on arrival.

## Typing `/` completes, and one function decides what a command is

The menu is **not a `Mode`**. The pager and the picker take the screen and swallow every key;
completion happens _while you are typing_, so the input box keeps the cursor and the text keeps
editing. Only five keys change meaning, and `menu.ts` is a pure reducer over them:

| Key           | Why that key                                                                          |
| ------------- | ------------------------------------------------------------------------------------- |
| ↑ / ↓         | Move the highlight. Only while a menu is open — otherwise they are history.           |
| Enter         | **Run** the highlight. `/help` is complete the moment you have chosen it.             |
| Tab           | **Complete** it and stop, with a trailing space. `/resume` usually wants an argument. |
| Esc           | Dismiss — remembered against the LINE, so any further edit brings the menu back.      |
| anything else | Falls through to `editor.ts` unchanged.                                               |

Enter and Tab are separate because they are separate intentions. Collapsing both onto Enter either
runs `/resume` with no argument or refuses to run `/help` without a second keypress.

The list is recomputed from `edit.text` every frame rather than stored, so it cannot disagree with
the line on screen after a paste or a history recall. It renders **above** the box, which stays the
last row ink draws.

### `parseCommand` is the only definition of "this line is a command"

That question used to be answered by three separate `startsWith("/")` tests — in `dispatch`, in
`tui.runCommand`, and on the send path — and they disagreed about leading whitespace. `/promt`
failed all three, so it was not dispatched, not rejected, and went **to the model as a question**:
the one outcome a mistyped command must never have. A leading space is invisible in the input box
and a paste produces one for free.

So `parseCommand` trims, splits word from argument, and returns `null` only for lines that really do
belong to the model — and everything else calls it instead of asking again. `//x` remains the escape
for sending a literal slash, and an unknown word is rejected with the nearest match ("no command
/promt. Did you mean /prompt?"), bounded so that a word close to nothing suggests nothing.

## What a front end has to supply, and nothing more

- **`onHandoff`** — where progress goes. The CLI logs it; a web UI would push it over a socket. It
  is the same handoff a parent worker receives.
- **A way in** — `session.send(line)` per user turn.
- **An ending** — `session.end()`. EOF is one-shot semantics: the root's next park ends the run
  rather than waiting for a user who has left.

In a conversation **stdout is a UI**, so the renderer writes freely. In one-shot mode stdout carries
the result and a gym parses it, which is why `main.ts` prints `finalText` only when not interactive
— and why the whole of this folder stays unloaded in that case.
