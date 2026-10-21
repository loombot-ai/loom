// The input editor. ink renders it, but every binding is decided here — which is why this is
// a pure reducer: the whole keymap is testable without a terminal.
import { assert, assertEquals } from "@std/assert";
import { applyKey, decode, type Edit, emptyEdit, UNDO_DEPTH } from "../loom/cli/editor.ts";
import { display, pagerKey, type PagerMode, pickerKey, segments } from "../loom/cli/tui.tsx";
import { project, requests } from "../loom/cli/transcript.ts";
import type { ChatMessage } from "../loom/providers/types.ts";

/** Type a whole string of raw bytes through decode + applyKey, as the UI does. */
function type(start: Edit, bytes: string, state = { pasting: false }) {
  let s = start;
  let submit: string | undefined;
  let eof = false;
  for (const k of decode(bytes, state)) {
    const r = applyKey(s, k);
    s = r.next;
    if (r.submit !== undefined) submit = r.submit;
    if (r.eof) eof = true;
  }
  return { edit: s, submit, eof };
}

Deno.test("decode: a pasted newline is literal, a typed Return is not", () => {
  // The bug this pins: a terminal sends \r for pasted newlines, byte-identical to pressing
  // Return, so a multi-line paste submitted on its first line. Bracketed paste marks it.
  const st = { pasting: false };
  assertEquals(decode("\x1b[200~a\rb\rc\x1b[201~", st), [{ text: "a\nb\nc" }]);
  assertEquals(st.pasting, false, "the end marker closes the paste");
  // A paste is ONE insert, not one per character — otherwise a big paste is a render storm.
  assertEquals(decode("\x1b[200~xyz\x1b[201~", st).length, 1);
});

Deno.test("decode: paste state survives a chunk boundary", () => {
  // A large paste arrives in several reads; losing the flag between them submits its tail.
  const st = { pasting: false };
  assertEquals(decode("\x1b[200~one\r", st), [{ text: "one\n" }]);
  assertEquals(st.pasting, true);
  assertEquals(decode("two\x1b[201~", st), [{ text: "two" }]);
  assertEquals(st.pasting, false);
});

Deno.test("decode: control keys and escape sequences", () => {
  const st = { pasting: false };
  assertEquals(decode("\r", st), [{ name: "return" }]);
  assertEquals(decode("\n", st), [{ name: "newline" }]); // Ctrl-J
  assertEquals(decode("\x01\x05\x0b", st), [{ name: "home" }, { name: "end" }, {
    name: "killToEnd",
  }]);
  assertEquals(decode("\x1b[A\x1b[B", st), [{ name: "up" }, { name: "down" }]);
  assertEquals(decode("\x1bOA", st), [{ name: "up" }], "SS3: what Apple Terminal sends");
  // Option-arrow is word motion, and must not be read as a plain arrow.
  assertEquals(decode("\x1b[1;3D", st), [{ name: "wordLeft" }]);
  assertEquals(decode("\x1bf", st), [{ name: "wordRight" }]);
  // Unprintable bytes we do not bind are dropped, not inserted as invisible junk.
  assertEquals(decode("a\x07b", st), [{ text: "ab" }]);
  // Page keys, which the editor ignores — but an UNDECODED `\x1b[6~` was not a no-op: the bare
  // Escape closed the pager and "[6~" was typed into the prompt behind it.
  assertEquals(decode("\x1b[5~\x1b[6~", st), [{ name: "pageUp" }, { name: "pageDown" }]);
});

Deno.test("editor: typing, submitting, and history", () => {
  const a = type(emptyEdit(), "hello\r");
  assertEquals(a.submit, "hello");
  assertEquals(a.edit.text, "", "the buffer clears after a send");
  assertEquals(a.edit.history, ["hello"]);

  // Up recalls it; Down comes back to the live line, which is stashed rather than lost.
  let s = a.edit;
  s = type(s, "wip").edit;
  s = type(s, "\x1b[A").edit;
  assertEquals(s.text, "hello");
  s = type(s, "\x1b[B").edit;
  assertEquals(s.text, "wip", "the half-typed line survives a trip through history");
});

Deno.test("editor: an empty Return sends nothing", () => {
  // Otherwise pressing Enter at an idle prompt costs a turn.
  const r = type(emptyEdit(), "   \r");
  assertEquals(r.submit, undefined);
});

Deno.test("editor: Ctrl-J builds a multi-line message that Enter sends whole", () => {
  const r = type(emptyEdit(), "one\ntwo\nthree\r");
  assertEquals(r.submit, "one\ntwo\nthree");
});

Deno.test("editor: cursor motion and the kill keys", () => {
  // Ctrl-A then insert: the classic "I meant to prefix this" edit.
  assertEquals(type(emptyEdit(), "world\x01hello \r").submit, "hello world");
  // Ctrl-E back to the end.
  assertEquals(type(emptyEdit(), "ab\x01X\x05Y\r").submit, "XabY");
  // Ctrl-W deletes a word, Ctrl-U to the start, Ctrl-K to the end.
  assertEquals(type(emptyEdit(), "delete this\x17kept\r").submit, "delete kept");
  assertEquals(type(emptyEdit(), "junk\x15good\r").submit, "good");
  assertEquals(type(emptyEdit(), "keep drop\x01\x0bnew\r").submit, "new");
  // Word motion by Option-arrow.
  assertEquals(type(emptyEdit(), "alpha beta\x1b[1;3DX\r").submit, "alpha Xbeta");
});

Deno.test("editor: Ctrl-D ends only on an empty line", () => {
  assertEquals(type(emptyEdit(), "\x04").eof, true);
  const busy = type(emptyEdit(), "text\x04");
  assertEquals(busy.eof, false, "with a buffer it is forward-delete, not exit");
  assertEquals(busy.edit.text, "text");
});

Deno.test("editor: Ctrl-C is the driver's, and Ctrl-U is what clears the line", () => {
  // Ctrl-C does not end the session — losing a long message to a fat finger is what that rule is for —
  // but it does not clear the line either any more: it means "interrupt the turn", which only the
  // driver can know about, so the editor leaves the buffer alone and `tui.tsx` consumes the key.
  const r = type(emptyEdit(), "a long message\x03");
  assertEquals(r.edit.text, "a long message", "the buffer survives");
  assertEquals(r.eof, false, "and it never exits");
  // Clearing is Ctrl-U, where readline has always had it.
  assertEquals(type(emptyEdit(), "a long message\x15").edit.text, "");
});

Deno.test("editor: backspace at the start is a no-op, not a crash", () => {
  const r = type(emptyEdit(), "\x7f\x7fok\r");
  assertEquals(r.submit, "ok");
});

Deno.test("editor: a pasted block is editable like anything else", () => {
  // It lands as one string with real newlines, and the cursor ends after it.
  const st = { pasting: false };
  const r = type(emptyEdit(), "\x1b[200~line1\rline2\x1b[201~", st);
  assertEquals(r.edit.text, "line1\nline2");
  assertEquals(r.edit.cur, r.edit.text.length);
  assert(!r.submit, "a paste alone does not send");
  assertEquals(type(r.edit, "\r", st).submit, "line1\nline2");
});

// ── the pager and the picker ────────────────────────────────────────────────────────────
//
// Both are pure functions over a mode object, which is the concrete payoff of moving layout to
// ink: scrolling and selection used to be tangled with cursor escapes and could only be checked
// through a PTY.

const pager = (lines: number, top = 0): PagerMode => ({
  kind: "pager",
  title: "t",
  lines: Array.from({ length: lines }, (_, i) => `line ${i}`),
  top,
});

/** Wide enough that the fixture's short lines never wrap, so these cases stay about scrolling. */
const COLS = 80;

Deno.test("pager: scrolls, pages, and clamps at both ends", () => {
  const rows = 10;
  const at = (m: ReturnType<typeof pager>, key: { text?: string; name?: string }) => {
    const next = pagerKey(m, key, rows, COLS);
    return next.kind === "pager" ? next.top : -1;
  };
  assertEquals(at(pager(100), { name: "down" }), 1);
  assertEquals(at(pager(100), { text: "j" }), 1);
  assertEquals(at(pager(100), { text: " " }), rows, "space is a page");
  assertEquals(at(pager(100), { text: "G" }), 90, "G stops a screenful from the end");
  assertEquals(at(pager(100, 50), { text: "g" }), 0);
  // Clamping matters: scrolling past either end must not show blank screens.
  assertEquals(at(pager(100), { name: "up" }), 0, "cannot scroll above the top");
  assertEquals(at(pager(100, 90), { text: " " }), 90, "cannot scroll past the end");
  // A document shorter than the window has nothing to scroll.
  assertEquals(at(pager(3), { text: "G" }), 0);
});

Deno.test("pager: d/u are HALF a window, space/b and the Page keys are whole", () => {
  // `less` and vim both split it this way, and copying them is the whole reason for the choice.
  const rows = 10;
  const at = (key: { text?: string; name?: string }, top = 40) => {
    const n = pagerKey(pager(100, top), key, rows, COLS);
    return n.kind === "pager" ? n.top : -1;
  };
  assertEquals(at({ text: "d" }), 45, "d is half");
  assertEquals(at({ text: "u" }), 35, "u is half back");
  assertEquals(at({ text: "f" }), 50, "f is a whole window, like space");
  assertEquals(at({ name: "pageDown" }), 50);
  assertEquals(at({ name: "pageUp" }), 30);
  // The bytes arrive under the EDITOR's names for them, since `decode` does not know the mode.
  assertEquals(at({ name: "eof" }), 45, "Ctrl-D pages, and must not end the session");
  assertEquals(at({ name: "killToStart" }), 35, "Ctrl-U pages back");
  // An odd window still moves — a 1-row pager would otherwise have a half-page of zero and hang.
  const one = pagerKey(pager(100, 5), { text: "d" }, 1, COLS);
  assertEquals(one.kind === "pager" ? one.top : -1, 6);
  assertEquals(at({ text: "dddd" }), 60, "and a batched run folds like any other");
});

Deno.test("pager: q, Escape and Enter all close it", () => {
  for (const key of [{ text: "q" }, { name: "escape" }, { name: "return" }]) {
    assertEquals(pagerKey(pager(100), key, 10, COLS).kind, "input", JSON.stringify(key));
  }
});

Deno.test("pager: a BATCHED chunk acts once per character, which is why gg reaches the top", () => {
  // The reported bug. `decode` batches a printable run on purpose — a paste must be one insert, not N
  // re-renders — so the terminal hands "gg" over as a single `{text:"gg"}` and holding `j` arrives as
  // "jjj". Matching against one character meant every one of those was a silent no-op.
  const rows = 10;
  const top = (m: ReturnType<typeof pager>, text: string) => {
    const next = pagerKey(m, { text }, rows, COLS);
    return next.kind === "pager" ? next.top : -1;
  };
  assertEquals(top(pager(100, 50), "gg"), 0, "gg goes to the top, not nowhere");
  assertEquals(top(pager(100, 0), "jjj"), 3, "a held j scrolls three, not none");
  assertEquals(top(pager(100, 0), "jjkj"), 2);
  assertEquals(top(pager(100, 0), "GG"), 90, "and it still clamps");
  // A `q` part-way through a run closes the pager and the rest of the run is not the pager's business.
  assertEquals(pagerKey(pager(100), { text: "jqj" }, rows, COLS).kind, "input");
});

Deno.test("pager: / searches, Enter jumps to the match, n/N walk them", () => {
  const m: PagerMode = {
    kind: "pager",
    title: "t",
    top: 0,
    lines: ["alpha", "beta", "needle here", "gamma", "NEEDLE again", "delta"],
  };
  const rows = 2;
  const step = (cur: PagerMode, key: { text?: string; name?: string }) =>
    pagerKey(cur, key, rows, COLS) as PagerMode;

  // `/` opens the prompt, and while it is open the keys are TEXT — "n" must type, not jump.
  const typing = step(m, { text: "/" });
  assertEquals(typing.find, { q: "", typing: true });
  const q = step(step(typing, { text: "nee" }), { text: "d" });
  assertEquals(q.find, { q: "need", typing: true });
  assertEquals(q.top, 0, "typing does not scroll");

  // Enter commits and scrolls to the first match.
  const found = step(q, { name: "return" });
  assertEquals(found.top, 2, "jumped to the needle");
  // `at` is the logical line it landed on, which is what `n`/`N` then step from — `top` cannot serve,
  // being a display row and clamped to the last window.
  assertEquals(found.find, { q: "need", typing: false, at: 2 });

  // n walks forward case-insensitively; N comes back.
  const next = step(found, { text: "n" });
  assertEquals(next.top, 4, "NEEDLE matches need");
  assertEquals(next.find?.at, 4);
  assertEquals(step(next, { text: "N" }).find?.at, 2);
  // Past the last match nothing moves, and the position is unchanged — distinguishable from "found the
  // same one again" only because `at` is recorded, which is why it is.
  const end = step(next, { text: "n" });
  assertEquals([end.top, end.find?.at], [4, 4], "no further match leaves it where it is");

  // Backspace edits the query; Escape abandons the search entirely.
  assertEquals(step(step(typing, { text: "ab" }), { name: "backspace" }).find, {
    q: "a",
    typing: true,
  });
  assertEquals(step(q, { name: "escape" }).find, undefined);
  assertEquals(
    step(q, { name: "escape" }).kind,
    "pager",
    "Escape leaves the search, not the pager",
  );
});

Deno.test("pager: scrolls DISPLAY rows, so a long line cannot overflow the viewport", () => {
  // Not cosmetic. A transcript line is routinely hundreds of columns, so a viewport of N logical lines
  // used to lay out N*k rows tall; past the terminal height ink writes `clearTerminal +
  // fullStaticOutput + output` and re-dumps the whole conversation on every keystroke.
  const cols = 10;
  const m: PagerMode = { kind: "pager", title: "t", top: 0, lines: ["x".repeat(35), "short"] };
  const { rows, startOf } = display(m.lines, cols);
  assertEquals(rows.length, 5, "35 columns is four rows at width 10, plus the short line");
  assertEquals(rows[0], "xxxxxxxxxx");
  assertEquals(startOf, [0, 4], "the second logical line begins at display row 4");

  // With 5 display rows and a 3-row window, the last position is 2 — computed from rows, not lines.
  const at = (key: { text?: string; name?: string }, top = 0) => {
    const n = pagerKey({ ...m, top }, key, 3, cols);
    return n.kind === "pager" ? n.top : -1;
  };
  assertEquals(at({ text: "G" }), 2);
  assertEquals(at({ text: "j" }), 1, "one keypress is one display row");
  // Searching still works on LOGICAL lines, so a match is not missed because a wrap split it...
  const found = pagerKey({ ...m, find: { q: "short", typing: true } }, { name: "return" }, 3, cols);
  // ...and it scrolls to that line's first display row, clamped to the last window.
  assertEquals(found.kind === "pager" ? found.top : -1, 2);
});

Deno.test("pager: a long line wraps at SPACES — no word is cut in half", () => {
  // `/prompt`'s lines are one paragraph each and run to 1,260 characters (`help(search)`'s
  // description), and `display` is what puts them on screen. Chopped by column they do not read as a
  // wrap, they read as text with something missing: Xiaohu saw `search(pat` / `tern` in a saved
  // `/prompt` and went looking for the line-continuation backslash that had "eaten" the newline. The
  // text was clean — a 204-column terminal makes `cols` 203, and every row was exactly 203 code points.
  const cols = 10;
  const line = "alpha beta gamma delta epsilon zeta eta theta";
  const { rows } = display([line], cols, "word");
  assertEquals(rows.join(""), line, "wrapping moves the breaks and drops nothing");
  assert(rows.every((r) => [...r].length <= cols), "and every row still fits the box");
  for (const r of rows.slice(0, -1)) {
    assert(r.endsWith(" "), `a row ends at a space: ${JSON.stringify(r)}`);
  }
  assertEquals(
    rows[0],
    "alpha ",
    "the LAST space that fits, not the first: the row is filled, not left short",
  );

  // A word longer than the window still has to be cut somewhere, or the box overflows and ink re-wraps
  // it unseen — the height bug wrapping here exists to prevent.
  const cut = display(["x".repeat(35)], cols, "word").rows;
  assertEquals(cut, ["x".repeat(10), "x".repeat(10), "x".repeat(10), "x".repeat(5)]);

  // The key handler and the renderer must agree on the row count, or `top` clamps to a number of rows
  // nobody draws and `G` cannot reach the end.
  const m: PagerMode = { kind: "pager", title: "t", top: 0, lines: [line] };
  const g = pagerKey(m, { text: "G" }, 3, cols);
  assertEquals(g.kind === "pager" ? g.top : -1, Math.max(0, rows.length - 3));

  // The INPUT BOX keeps the column break, and not by inertia: its cursor is `col / width` and
  // `col - row * width` (see `InputBox`), which a ragged row would falsify.
  const typed = display(["aaa bbb ccc ddd"], 7).rows;
  assertEquals(typed, ["aaa bbb", " ccc dd", "d"], "default is still a fixed column");
});

const picker = (n: number, at = 0) => ({
  kind: "picker" as const,
  title: "t",
  items: Array.from({ length: n }, (_, i) => `item ${i}`),
  // deno-lint-ignore no-explicit-any -- only `path` is read when one is chosen.
  sessions: Array.from({ length: n }, (_, i) => ({ path: `/s/${i}` }) as any),
  at,
});

Deno.test("picker: selection wraps in both directions", () => {
  // Wrapping is why there is no clamping here: with three items, Up from the first should land
  // on the last rather than sticking.
  const move = (m: ReturnType<typeof picker>, key: { text?: string; name?: string }) => {
    const [next] = pickerKey(m, key);
    return next.kind === "picker" ? next.at : -1;
  };
  assertEquals(move(picker(3), { name: "down" }), 1);
  assertEquals(move(picker(3, 2), { name: "down" }), 0, "wraps past the end");
  assertEquals(move(picker(3), { name: "up" }), 2, "wraps before the start");
  assertEquals(move(picker(1), { name: "down" }), 0, "a single item goes nowhere");
});

Deno.test("picker: Enter chooses, q cancels without choosing", () => {
  const [mode, chosen] = pickerKey(picker(3, 1), { name: "return" });
  assertEquals(mode.kind, "input");
  assertEquals(chosen, 1);
  const [cancelled, none] = pickerKey(picker(3, 1), { text: "q" });
  assertEquals(cancelled.kind, "input");
  assertEquals(none, undefined, "cancelling must not switch conversations");
});

Deno.test("decode: with stdin piped, a newline SUBMITS", () => {
  // A pipe's \n must SUBMIT: read as Ctrl-J it would accumulate in the buffer and never send, and
  // there is no Ctrl-J without a keyboard.
  const st = { pasting: false };
  assertEquals(decode("hello\n", st, /*tty*/ false), [{ text: "hello" }, { name: "return" }]);
  // From a terminal it stays a newline in the buffer.
  assertEquals(decode("hello\n", st, /*tty*/ true), [{ text: "hello" }, { name: "newline" }]);
  // \r submits either way.
  assertEquals(decode("x\r", st, false), [{ text: "x" }, { name: "return" }]);
});

Deno.test("picker: it takes the pager's motion keys — steps wrap, pages clamp", () => {
  // The two are the same kind of thing, a windowed list on the alternate screen, and the picker had
  // only j/k and the arrows. Fine for three sessions; this workdir has 58.
  const rows = 10;
  const at = (m: ReturnType<typeof picker>, key: { text?: string; name?: string }) => {
    const [next] = pickerKey(m, key, rows);
    return next.kind === "picker" ? next.at : -1;
  };
  assertEquals(at(picker(50, 20), { text: "d" }), 25, "d is half a window");
  assertEquals(at(picker(50, 20), { text: "u" }), 15);
  assertEquals(at(picker(50, 20), { text: " " }), 30, "space is a whole one");
  assertEquals(at(picker(50, 20), { name: "pageUp" }), 10);
  assertEquals(at(picker(50, 20), { name: "eof" }), 25, "Ctrl-D, under the editor's name for it");
  assertEquals(at(picker(50, 20), { name: "killToStart" }), 15, "and Ctrl-U");
  assertEquals(at(picker(50, 20), { text: "G" }), 49);
  assertEquals(at(picker(50, 20), { text: "g" }), 0);
  // A page CLAMPS where a step wraps: wrapping is what puts the last entry one `k` from the first,
  // but a page that wrapped would throw you to the far end of a long list unasked.
  assertEquals(at(picker(50, 45), { text: " " }), 49, "a page stops at the end");
  assertEquals(at(picker(50, 2), { text: "b" }), 0, "and at the start");
  assertEquals(at(picker(50, 49), { text: "j" }), 0, "a step still wraps");
  assertEquals(at(picker(50, 0), { name: "up" }), 49);
});

Deno.test("keymap: Ctrl-C gets you out of every mode, and never eats the line", () => {
  // It used to clear the input line, do nothing at all in the pager or its search prompt, and cancel
  // the picker — while the one thing it means everywhere else in computing, "stop", was Esc's alone.
  // Now: it interrupts a turn (the driver's job, see tui.tsx), and closes whatever is open.
  const closed = pagerKey(pager(100), { name: "cancel" }, 10, COLS);
  assertEquals(closed.kind, "input", "Ctrl-C leaves the pager");
  const searching: PagerMode = { ...pager(100), find: { q: "ab", typing: true } };
  assertEquals(pagerKey(searching, { name: "cancel" }, 10, COLS).kind, "pager", "…and the search");
  assertEquals((pagerKey(searching, { name: "cancel" }, 10, COLS) as PagerMode).find, undefined);
  assertEquals(pickerKey(picker(3), { name: "cancel" })[0].kind, "input");
  // Ctrl-F and Ctrl-B arrive as right/left, which is how `less` pages — they were dead in the pager.
  const fwd = pagerKey(pager(100), { name: "right" }, 10, COLS);
  assertEquals(fwd.kind === "pager" ? fwd.top : -1, 10);
  const back = pagerKey(pager(100, 30), { name: "left" }, 10, COLS);
  assertEquals(back.kind === "pager" ? back.top : -1, 20);
});

Deno.test("history: ↑ walks back through your messages, ↓ returns to the draft", () => {
  // The whole loop, as it is used: send two messages, start typing a third, walk all the way back and
  // all the way forward again. `at === history.length` is the draft, which is why Down past the newest
  // message returns what you were typing rather than an empty line.
  let s = emptyEdit();
  s = type(s, "first\r").edit;
  s = type(s, "second\r").edit;
  assertEquals(s.history, ["first", "second"], "oldest first, newest last");
  s = type(s, "half-typed").edit;

  s = type(s, "\x1b[A").edit;
  assertEquals(s.text, "second", "↑ recalls the newest first");
  assertEquals(s.cur, 6, "and the cursor lands at the end, ready to edit");
  s = type(s, "\x1b[A").edit;
  assertEquals(s.text, "first");
  s = type(s, "\x1b[A").edit;
  assertEquals(s.text, "first", "↑ at the oldest stays put rather than blanking the line");

  s = type(s, "\x1b[B").edit;
  assertEquals(s.text, "second");
  s = type(s, "\x1b[B").edit;
  assertEquals(s.text, "half-typed", "↓ past the newest comes back to the draft");
  s = type(s, "\x1b[B").edit;
  assertEquals(s.text, "half-typed", "and stops there");
  // The draft survived a full round trip, so nothing you typed is lost by browsing.
  assertEquals(type(s, "\r").submit, "half-typed");
  // Ctrl-P/Ctrl-N are the same two keys, since that is what those bytes mean.
  assertEquals(type(s, "\x10").edit.text, "second");
});

Deno.test("history: it is seeded from the CONVERSATION, so ↑ works in a resumed session", () => {
  // It used to start empty on every launch: `--resume last` put the conversation back on screen and
  // into the model's context, and then ↑ found nothing — in the one place you look for a message you
  // just sent. `requests` is a projection of the same items the screen is built from, so what you can
  // see above the prompt is what ↑ can recall.
  const items = project([
    { role: "system", content: "the prompt" },
    { role: "user", from: "human", content: "how is loadSkills used?" },
    { role: "assistant", from: "agent", content: "one caller" },
    {
      role: "user",
      from: "loom",
      about: { kind: "repl", name: "default" },
      content: "[loom] repl:default finished",
    },
    { role: "user", from: "human", content: "the in-line code colour is too saturated" },
  ] as ChatMessage[]);
  assertEquals(requests(items), [
    "how is loadSkills used?",
    "the in-line code colour is too saturated",
  ], "your messages, oldest first, and never a [loom] one");

  // Seeded, ↑ reaches the older message and ↓ comes back to the empty draft.
  let s = emptyEdit(requests(items));
  s = type(s, "\x1b[A").edit;
  assertEquals(s.text, "the in-line code colour is too saturated");
  s = type(s, "\x1b[A").edit;
  assertEquals(s.text, "how is loadSkills used?");
  s = type(s, "\x1b[B\x1b[B").edit;
  assertEquals(s.text, "", "back to an empty draft, not stuck on the newest");
});

Deno.test("history: an edit to a recalled message survives browsing away and back", () => {
  // The reported bug, keystroke for keystroke: recall a message, edit it, hit ↑ by ACCIDENT, then
  // press ↓ to undo the mistake. The edit used to be gone — a single stash held only the live
  // draft, so ↓ restored the pristine history entry and no keystroke could bring the edit back.
  // An accidental keypress must be undoable by its opposite.
  let s = emptyEdit();
  s = type(s, "first\r").edit;
  s = type(s, "second\r").edit;

  s = type(s, "\x1b[A").edit;
  assertEquals(s.text, "second");
  s = type(s, " edited").edit;
  assertEquals(s.text, "second edited");

  s = type(s, "\x1b[A").edit; // the accident
  assertEquals(s.text, "first");
  s = type(s, "\x1b[B").edit; // undo it
  assertEquals(s.text, "second edited", "the edit is still there, not reverted to history");
  assertEquals(s.cur, "second edited".length, "cursor at the end, ready to keep typing");
  assertEquals(type(s, "\r").submit, "second edited", "and that is what gets sent");
});

Deno.test("history: every slot keeps its own edit, and the live draft still keeps its", () => {
  // Edits to different entries do not overwrite each other, so a wrong turn anywhere in history
  // costs nothing. The draft is just the slot at `history.length` under the same rule.
  let s = emptyEdit();
  s = type(s, "one\r").edit;
  s = type(s, "two\r").edit;
  s = type(s, "draft").edit;

  s = type(s, "\x1b[A").edit;
  s = type(s, "-B").edit; // "two-B"
  s = type(s, "\x1b[A").edit;
  s = type(s, "-A").edit; // "one-A"
  assertEquals(s.text, "one-A");
  s = type(s, "\x1b[B").edit;
  assertEquals(s.text, "two-B", "the newer slot kept its own edit");
  s = type(s, "\x1b[B").edit;
  assertEquals(s.text, "draft", "and the live draft is still the live draft");
  s = type(s, "\x1b[A\x1b[A").edit;
  assertEquals(s.text, "one-A", "walking back finds the edits again, not the originals");
});

Deno.test("history: sending clears the edits, so the next recall is pristine", () => {
  // Otherwise a stale edit would ambush you a week later: the slot's draft belongs to the draft
  // you abandoned, not to the message itself, which history still holds unchanged.
  let s = emptyEdit();
  s = type(s, "hello\r").edit;
  s = type(s, "\x1b[A").edit;
  s = type(s, " there").edit;
  const sent = type(s, "\r");
  assertEquals(sent.submit, "hello there");
  assertEquals(sent.edit.drafts, {}, "no edits carried past a send");
  const back = type(sent.edit, "\x1b[A").edit;
  assertEquals(back.text, "hello there", "\u2191 finds the message just sent");
  const older = type(back, "\x1b[A").edit;
  assertEquals(older.text, "hello", "and the original is unchanged underneath");
});

Deno.test("editor: Ctrl-Z decodes as suspend, and the reducer leaves it alone", () => {
  // The byte matters: raw mode clears ISIG, so the tty driver does NOT turn \x1a into SIGTSTP for
  // us. It arrives as data, which is the only reason job control has to be written at all.
  assertEquals(decode("\x1a", { pasting: false }), [{ name: "suspend" }]);
  // Suspending is the driver's, like Ctrl-C: `applyKey` must not consume it, and must not disturb
  // the line — the draft has to be there when you come back with `fg`.
  const s = { ...emptyEdit(), text: "half typed", cur: 4 };
  const r = applyKey(s, { name: "suspend" });
  assertEquals(r.next, s, "the buffer is untouched");
  assertEquals(r.submit, undefined, "and nothing is sent");
  assertEquals(r.eof, undefined, "and it is not an exit");
  // Inside a paste it does NOT suspend: the paste branch takes every byte literally, so a clipboard
  // containing \x1a puts a character in the buffer instead of backgrounding loom mid-paste. (That the
  // character is kept at all is the paste branch's pre-existing behaviour for every control byte —
  // what matters here is only that no `suspend` key is produced.)
  const st = { pasting: false };
  const keys = decode("\x1b[200~a\x1ab\x1b[201~", st);
  assert(
    !keys.some((k) => k.name === "suspend"),
    "a pasted \\x1a must never suspend: you did not press the key",
  );
});

Deno.test("pager: search finds line 0, and n/N walk from the MATCH, not from the viewport", () => {
  // Three bugs in one mechanism, all from deriving "where am I" from `top`.
  const rows = 3, cols = 10;
  const step = (m: PagerMode, key: { text?: string; name?: string }) =>
    pagerKey(m, key, rows, cols) as PagerMode;

  // 1. Line 0 was never examined: `match` starts at `from + step`, and the initial search passed 0.
  const first: PagerMode = {
    kind: "pager",
    title: "t",
    top: 0,
    lines: ["needle zero", ...Array.from({ length: 30 }, (_, i) => `filler ${i}`), "tail needle"],
  };
  const found = step({ ...first, find: { q: "needle", typing: true } }, { name: "return" });
  assertEquals(found.top, 0, "the first hit is on line 0, so nothing should scroll");
  assertEquals(found.find?.at, 0, "and the match is remembered as line 0");
  assertEquals(step(found, { text: "n" }).find?.at, 31, "n goes to the next one, not past it");

  // 2. From a top INSIDE a wrapped line, `startOf.findIndex(s => s >= top)` named the line after it,
  //    so `n` skipped a match. `/prompt`'s lines are routinely hundreds of columns, so this is normal.
  const wrapped: PagerMode = {
    kind: "pager",
    title: "t",
    top: 2, // line 0 occupies display rows 0..3
    lines: ["x".repeat(35), "needle A", "needle B"],
    find: { q: "needle", typing: false },
  };
  assertEquals(display(wrapped.lines, cols).startOf, [0, 4, 5], "the fixture really does wrap");
  assertEquals(step(wrapped, { text: "n" }).find?.at, 1, "n finds 'needle A', which was skipped");

  // 3. Near the end `to()` clamps `top`, so two matches shared one viewport and `n` stuck on the first.
  const tail: PagerMode = {
    kind: "pager",
    title: "t",
    top: 0,
    lines: ["a", "b", "hit one", "hit two", "hit three"],
    find: { q: "hit", typing: false, at: 2 },
  };
  const n1 = step(tail, { text: "n" });
  const n2 = step(n1, { text: "n" });
  assertEquals([n1.find?.at, n2.find?.at], [3, 4], "each n advances, even with top clamped");
  assertEquals(n1.top, n2.top, "…and it does, precisely when the viewport cannot move");
  assertEquals(step(n2, { text: "N" }).find?.at, 3, "N comes back");
});

Deno.test("pager: the search marks every occurrence, case-insensitively, and nothing else", () => {
  // `less` highlights all the matches on the page, not just the one it jumped to, and for its reason:
  // landing on a hit tells you which LINE matched, not which word, which on a 200-column line of JSON
  // is most of the work left over. This is the split; `Pager` renders the `hit` parts in reverse video.
  const text = (s: { text: string; hit: boolean }[]) => s.map((p) => p.text).join("");
  const line = "a repl runs code, REPL again and repl twice";

  const parts = segments(line, "repl");
  assertEquals(text(parts), line, "the row is never altered, only cut up");
  assertEquals(
    parts.filter((p) => p.hit).map((p) => p.text),
    ["repl", "REPL", "repl"],
    "all three",
  );
  assertEquals(parts.filter((p) => p.hit).length, 3, "including the one that differs in case");

  // No query, no query match, and an empty row: one plain segment, so the row renders as itself.
  assertEquals(segments(line, undefined), [{ text: line, hit: false }]);
  assertEquals(segments(line, ""), [{ text: line, hit: false }]);
  assertEquals(segments("nothing here", "repl"), [{ text: "nothing here", hit: false }]);
  assertEquals(segments("", "repl"), []);
  // A match at each edge, where an off-by-one would eat a character or emit an empty segment.
  assertEquals(segments("repl at the start", "repl")[0], { text: "repl", hit: true });
  assertEquals(segments("ends with repl", "repl").at(-1), { text: "repl", hit: true });
  assertEquals(segments("repl", "repl"), [{ text: "repl", hit: true }], "the whole row");
  // Adjacent and overlapping occurrences: `less` marks non-overlapping runs, left to right.
  assertEquals(text(segments("replrepl", "repl")), "replrepl");
  assertEquals(segments("replrepl", "repl").every((p) => p.hit), true);
  assertEquals(segments("aaa", "aa").filter((p) => p.hit).length, 1, "no overlapping second match");
});

Deno.test("undo: a send leaves a usable state, and Ctrl-_ takes back ONE action", () => {
  // The crash this pins: `pushHistory` built a bare `Edit` literal, so `undos` came back undefined
  // after Return and the very next keystroke threw `s.undos is not iterable` out of the ink read
  // handler — the whole TUI, not just the key.
  let s = type(emptyEdit(), "sent\r").edit;
  assertEquals(s.undos, [], "not undefined: the next key calls remember()");
  s = type(s, "a").edit;
  assertEquals(s.text, "a", "and typing after a send does not throw");

  // A kill is one action, so the killed line comes back whole in ONE press.
  s = type(emptyEdit(), "hello world").edit;
  s = type(s, "\x15").edit; // Ctrl-U
  assertEquals(s.text, "");
  s = type(s, "\x1f").edit; // Ctrl-_
  assertEquals(s.text, "hello world", "restored whole");
  assertEquals(s.cur, "hello world".length, "cursor restored with it");

  // A backspace is one action too: undo puts back the character it removed, no more.
  s = type(emptyEdit(), "abcdef").edit;
  s = type(s, "\x7f").edit;
  s = type(s, "\x7f").edit;
  assertEquals(s.text, "abcd");
  assertEquals(type(s, "\x1f").edit.text, "abcde", "one char back, not the whole run");

  // Typing is one action per key, with no boundary to guess. Typed one call at a time, because
  // `decode` batches a whole chunk into one insert — which is right for a paste and is exactly
  // how a real keystroke differs from one: the terminal delivers it in its own read.
  s = emptyEdit();
  for (const c of "abc") s = type(s, c).edit;
  assertEquals(type(s, "\x1f").edit.text, "ab");
  assertEquals(type(s, "\x1f\x1f").edit.text, "a");
  assertEquals(type(s, "\x1f\x1f\x1f").edit.text, "");
  assertEquals(type(s, "\x1f\x1f\x1f\x1f").edit.text, "", "an empty stack is a no-op, not a crash");

  // A paste arrives as ONE key, so it is one action however long it is.
  s = type(emptyEdit(), "keep\x1b[200~pasted text\x1b[201~").edit;
  assertEquals(type(s, "\x1f").edit.text, "keep");

  // Motion is not a change, so it pushes nothing to rewind past.
  s = type(emptyEdit(), "a").edit;
  s = type(s, "b").edit;
  s = type(s, "\x1b[D\x1b[D").edit;
  assertEquals(type(s, "\x1f").edit.text, "a", "the undo reaches the last real edit");

  // Bounded: a long session cannot grow the stack without limit.
  s = emptyEdit();
  for (let i = 0; i < UNDO_DEPTH + 10; i++) s = type(s, "x").edit;
  assertEquals(s.undos.length, UNDO_DEPTH);
});

Deno.test("decode: a paste marker split across two reads still opens and closes the paste", () => {
  // A terminal delivers a big paste in pty-sized reads, so a boundary can land inside a 6-byte marker.
  // Split END: the paste never closed, and every Enter after it was a newline instead of a submit.
  const st = { pasting: false };
  const a = decode("\x1b[200~one\rtwo\x1b[20", st);
  const b = decode("1~\r", st);
  assertEquals([...a, ...b], [{ text: "one\ntwo" }, { name: "return" }]);
  assertEquals(st.pasting, false);
  // Split START: the ESC was a keypress (Esc interrupts a turn), "[200~" became typed text, and each line
  // of the paste was SUBMITTED as its own message.
  const st2 = { pasting: false };
  const keys = [...decode("\x1b[2", st2), ...decode("00~a\rb\x1b[201~", st2)];
  assertEquals(keys, [{ text: "a\nb" }]);
  // Every split point of a whole paste, both markers included, decodes to the same keys.
  const whole = "x\x1b[200~p\rq\x1b[201~\r";
  const want = decode(whole, { pasting: false });
  for (let i = 1; i < whole.length; i++) {
    // The one split not recoverable: a lone ESC ending a read OUTSIDE a paste is the Esc key (below).
    if (i === 2) continue;
    const s = { pasting: false };
    const got = [...decode(whole.slice(0, i), s), ...decode(whole.slice(i), s)];
    const texts = got.filter((k) => k.text).map((k) => k.text).join("");
    assertEquals(texts, "xp\nq", "split at " + i);
    assertEquals(got.filter((k) => k.name), want.filter((k) => k.name), "split at " + i);
  }
  // A lone Esc is still Esc at once — nothing waits for a byte that may never come.
  assertEquals(decode("\x1b", { pasting: false }), [{ name: "escape" }]);
});
