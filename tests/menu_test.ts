// The slash menu, as a reducer — the interactive path the suite CAN cover.
//
// `cli/README.md` is blunt that a change there needs a pty (`.loom/library/terminal-ui/`), so the menu was
// built as a pure function to keep as much of it as possible out of that category. What a
// terminal is still needed for: that the popup renders above the box and the highlight is
// visible. What is checked here: which keys it takes, which it leaves alone, and that it can
// never open on a line the model is supposed to receive.
import { assert, assertEquals } from "@std/assert";
import {
  emptyMenu,
  MENU_ROWS,
  menuItems,
  menuKey,
  menuWindow,
  windowTop,
} from "../loom/cli/menu.ts";
import { COMMANDS } from "../loom/cli/commands.ts";
import { applyKey, emptyEdit } from "../loom/cli/editor.ts";

Deno.test("menu: '/' offers every command, and typing narrows it", () => {
  assertEquals(menuItems("/").length, COMMANDS.length, "a bare slash lists all of them");
  const p = menuItems("/p").map((i) => i.name);
  assert(p.length && p.every((n) => n.startsWith("p")), `prefix filter: got ${p}`);
  assertEquals(menuItems("/help").map((i) => i.name), ["help"], "an exact word still shows");
  assertEquals(menuItems("/zzz"), [], "no matches, no popup");
});

Deno.test("menu: never opens where a slash is not a command", () => {
  // '//' is the documented way to send the model a leading slash. A menu over it would be
  // suggesting commands for a line that is deliberately NOT one.
  assertEquals(menuItems("//help"), [], "// is an escape, not a command");
  assertEquals(menuItems("hello"), [], "ordinary text");
  assertEquals(menuItems(""), [], "empty line");
  assertEquals(menuItems("what /help does"), [], "a slash mid-line is prose");
  // Once an argument is being typed the choice is already made.
  assertEquals(menuItems("/resume 3"), [], "an argument closes the menu");
});

Deno.test("menu: arrows move the highlight and wrap", () => {
  const items = menuItems("/");
  let m = emptyMenu();
  m = menuKey(m, items, { name: "down" }, "/").menu;
  assertEquals(m.at, 1);
  m = menuKey(m, items, { name: "up" }, "/").menu;
  assertEquals(m.at, 0);
  // Wrapping both ways, so the ends of the list are not dead keys.
  m = menuKey(m, items, { name: "up" }, "/").menu;
  assertEquals(m.at, items.length - 1, "up from the top wraps to the bottom");
  m = menuKey(m, items, { name: "down" }, "/").menu;
  assertEquals(m.at, 0, "and back again");
});

Deno.test("menu: Enter runs the highlight, Tab only completes it", () => {
  // Two intentions, two keys: /help is done once chosen, /resume usually wants an argument.
  const items = menuItems("/");
  const m = { at: 1, dismissedFor: null };
  const enter = menuKey(m, items, { name: "return" }, "/");
  assertEquals(enter.submit, `/${items[1].name}`, "Enter submits the highlighted command");
  assertEquals(enter.text, undefined, "and does not also rewrite the line");

  const tab = menuKey(m, items, { text: "\t" }, "/");
  assertEquals(tab.text, `/${items[1].name} `, "Tab completes, with a space for the argument");
  assertEquals(tab.submit, undefined, "and runs nothing");
  assertEquals(menuItems(tab.text!), [], "the completed line no longer shows a menu");
});

Deno.test("menu: Esc dismisses for that line only, and a further edit revives it", () => {
  // Remembered against the text rather than as a flag, so the editor never has to know the
  // menu exists in order to clear it.
  const after = menuKey(emptyMenu(), menuItems("/p"), { name: "escape" }, "/p").menu;
  assertEquals(menuItems("/p", after), [], "dismissed where it was dismissed");
  assert(menuItems("/pr", after).length > 0, "typing on brings it back");
});

Deno.test("menu: keys it does not own pass through to the editor", () => {
  // The regression this guards: swallowing every key would break history, and swallowing
  // none would make the arrows useless. Letters, Ctrl-J and Ctrl-A must reach the editor.
  const items = menuItems("/");
  for (const key of [{ text: "x" }, { name: "newline" }, { name: "home" }, { name: "backspace" }]) {
    assertEquals(
      menuKey(emptyMenu(), items, key, "/").handled,
      false,
      `${JSON.stringify(key)} belongs to the editor`,
    );
  }
  // And with no menu open, ↑ is history — untouched.
  assertEquals(menuKey(emptyMenu(), [], { name: "up" }, "hi").handled, false);
});

Deno.test("menu: history still works when no menu is open", () => {
  // End-to-end over the real reducer: the menu must not have stolen ↑ from a normal line.
  const e = { ...emptyEdit(["/help", "hello"]), at: 2 };
  assertEquals(menuItems(e.text), [], "an empty line has no menu");
  const up = applyKey(e, { name: "up" });
  assertEquals(up.next.text, "hello", "↑ recalls the previous line");
});

Deno.test("menu: the highlight is clamped when the list narrows", () => {
  // Highlight row 4 of the full list, then type a prefix matching fewer: selecting must not
  // fall off the end and return undefined.
  const wide = menuItems("/");
  const m = { at: wide.length - 1, dismissedFor: null };
  const narrow = menuItems("/h", m);
  assert(narrow.length < wide.length, "the list really did narrow");
  // Asserted through `menuKey`, which is where the clamp has to hold: a `selected()` helper used to sit
  // beside it doing the same arithmetic for nobody but this line, so it was deleted.
  const enter = menuKey(m, narrow, { name: "return" }, "/h");
  assertEquals(enter.submit, "/help", "Enter runs a command that is actually shown");
  assertEquals(menuWindow(narrow, m.at).shown[0].name, "help", "and it is the row on screen");
});

Deno.test("menu: every entry is a command that exists and dispatch accepts", () => {
  // The table is the single source of truth, as with /help — a menu listing a command that
  // dispatch would reject is the drift this prevents.
  const known = new Set(COMMANDS.map((c) => c.name));
  for (const it of menuItems("/")) {
    assert(known.has(it.name), `/${it.name} is not in COMMANDS`);
    assert(it.help.length > 0, `/${it.name} has no help text`);
  }
});

Deno.test("menu: the drawn window is MENU_ROWS at most, and always holds the highlight", () => {
  // The popup is a FIXED four rows whatever the table holds, scrolled by ↑/↓. Tying it to
  // `COMMANDS.length` meant every command added cost another row of live region forever — and growing
  // the live region scrolls the log up, which cannot be undone (see the pager and `overlay`). Four
  // rows taking the place of the three above them is what makes an open menu cost exactly one row.
  const items = Array.from({ length: 9 }, (_, i) => ({ name: `c${i}`, help: "h" }));
  // Three, because three rows is exactly what an open menu displaces — the two blank rows and the
  // status row — so the live region's height does not change at all when it opens.
  assertEquals(MENU_ROWS, 3, "a constant, not the size of the command table");
  assertEquals(menuWindow(items, 0), { top: 0, shown: items.slice(0, 3) });
  assertEquals(menuWindow(items, 2).top, 0, "no scrolling until the highlight leaves the window");
  assertEquals(menuWindow(items, 3).top, 1, "then it follows, one row at a time");
  assertEquals(menuWindow(items, 8).top, 6, "and stops with the last item on the last row");
  // Whatever the highlight, it is inside the window — otherwise you cannot see what Enter would run.
  for (let at = 0; at < items.length; at++) {
    const { top, shown } = menuWindow(items, at);
    assert(at >= top && at < top + shown.length, `highlight ${at} is drawn`);
    assert(shown.length <= MENU_ROWS, "never taller than the cap");
  }
  // A list shorter than the cap does not scroll, and an out-of-range highlight cannot make it.
  assertEquals(menuWindow(items.slice(0, 2), 5), { top: 0, shown: items.slice(0, 2) });
  assertEquals(menuWindow(items.slice(0, 3), 2).top, 0, "a list exactly the cap does not scroll");
  assertEquals(menuWindow([], 0), { top: 0, shown: [] });
});

Deno.test("menu: Esc dismisses the LINE, and retyping the same line opens it again", () => {
  // The reported bug. `dismissedFor` holds the line Esc was pressed on, and `menuItems` suppresses
  // while it equals the current line — so deleting the `/` and typing it again produced a line that was
  // character-for-character the dismissed one, and the menu never came back. The state is reset by
  // `tui.tsx` on any edit; what is pinned here is that the comparison alone does NOT reopen it, which
  // is why the reset has to exist.
  const dismissed = menuKey(emptyMenu(), menuItems("/"), { name: "escape" }, "/").menu;
  assertEquals(dismissed.dismissedFor, "/");
  assertEquals(menuItems("/", dismissed), [], "still dismissed for the line it was dismissed on");
  assert(menuItems("/h", dismissed).length > 0, "and open again for a different line");
  // Retyping reproduces the same text, so only resetting the state can reopen it — `emptyMenu()`.
  assert(menuItems("/", emptyMenu()).length > 0, "which is what an edit does");
});

Deno.test("windowTop: the window always holds `at`, and never runs off either end", () => {
  // Three callers depend on this — the menu, the session picker and the input box — and all three fail
  // the same way if it is wrong: a list drawn taller than the terminal, which is the branch where ink
  // re-dumps the entire conversation on every keystroke.
  assertEquals(windowTop(10, 0, 3), 0);
  assertEquals(windowTop(10, 2, 3), 0, "no scroll while `at` is inside the first window");
  assertEquals(windowTop(10, 9, 3), 7, "and it stops with the last item on the last row");
  // Shorter than the window, empty, and a one-row window: none of them may produce a negative top.
  assertEquals(windowTop(2, 1, 5), 0);
  assertEquals(windowTop(0, 0, 5), 0);
  assertEquals(windowTop(0, 3, 1), 0, "`at` past the end of an empty list");
  assertEquals(windowTop(10, 4, 1), 4, "a one-row window is just the highlight");
  // Out-of-range `at` is clamped rather than trusted: the menu's list narrows under its own highlight.
  assertEquals(windowTop(10, 99, 3), 7);
  assertEquals(windowTop(10, -5, 3), 0);
  for (let len = 0; len < 12; len++) {
    for (let at = 0; at < 12; at++) {
      for (const rows of [1, 3, 5]) {
        const top = windowTop(len, at, rows);
        assert(top >= 0, `top ${top} for len=${len} at=${at} rows=${rows}`);
        assert(top === 0 || top + rows <= len, "a scrolled window ends at or before the last item");
        if (len > 0) {
          const cur = Math.min(at, len - 1);
          assert(cur >= top && cur < top + rows, `highlight ${cur} is inside the window`);
        }
      }
    }
  }
});
