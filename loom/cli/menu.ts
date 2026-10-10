// The slash-command menu as a **pure reducer**, for the same reason the editor is one: every
// binding here is testable without a terminal, and `tests/editor_test.ts` is the only place
// interactive behaviour gets checked at all.
//
// It is deliberately NOT a `Mode`. The pager and the picker take over the screen and swallow
// every key, but completion happens *while you are typing* — the input box keeps the cursor, the
// text keeps editing, and only five keys mean anything different. Modelling it as a mode meant
// either duplicating the editor inside it or routing keys back out, and both were worse than a
// small piece of state that rides alongside `Edit`.
import { COMMANDS, parseCommand } from "./commands.ts";

interface MenuItem {
  name: string;
  help: string;
}

export interface Menu {
  /** Highlighted row. */
  at: number;
  /**
   * The exact line Esc was pressed on, so that dismissal applies to a LINE rather than being a
   * sticky flag: any further edit brings the menu back.
   *
   * The comparison alone was not enough, and that was a reported bug. Press Esc, delete the `/`, type
   * it again, and the line is character-for-character the dismissed one — so the menu stayed
   * suppressed for the rest of the session. `tui.tsx` therefore resets this on any edit, which is the
   * one place that can see an edit happen; `menuItems` is pure and sees a single line at a time, so it
   * cannot tell a retyped line from the line still on screen. This field is still the right shape:
   * without it Esc would do nothing at all, since the list is recomputed from the text every frame.
   */
  dismissedFor: string | null;
}

export const emptyMenu = (): Menu => ({ at: 0, dismissedFor: null });

/**
 * What the menu shows for a line, or `[]` when it should not be open at all.
 *
 * Open only on a bare command word: `/` then no whitespace. Once you type an argument
 * (`/resume 3`) the completion has already happened and a menu over it is noise. `//` is the
 * documented escape for sending a literal slash to the model, so it must never open one.
 */
export function menuItems(text: string, menu: Menu = emptyMenu()): MenuItem[] {
  if (menu.dismissedFor === text) return [];
  // The same parse the dispatcher uses, so the menu opens on exactly the lines that will be
  // treated as commands — including ` /help`, which reads as a command and now is one.
  const parsed = parseCommand(text);
  if (!parsed) return [];
  // An argument means the command is already chosen; a menu over it is noise.
  if (parsed.arg) return [];
  if (/\s$/.test(text)) return [];
  return COMMANDS
    .filter((c) => c.name.startsWith(parsed.word))
    .map((c) => ({ name: c.name, help: c.help }));
}

/**
 * How many rows the open menu occupies — always, whatever it is showing.
 *
 * A CONSTANT for two reasons, both about a live region that changes height (`overlay` in `tui.tsx` has
 * why that is damaging). Following the narrowing list resized it on nearly every keystroke of a command;
 * following `COMMANDS.length` would mean every command added costs a row of live region forever, for a
 * list nobody reads past the first few of. A fixed window scrolled by ↑/↓ costs the same at any size.
 *
 * THREE, because three is what an open menu displaces — the two blank rows and the status row — so the
 * region is the same height open or closed. Any larger and it grows by the difference.
 */
export const MENU_ROWS = 3;

/** The menu's keys. On the PROMPT row, not a row of its own — see `MENU_ROWS`. */
export const MENU_KEYS = "  ↑/↓ choose · Enter run · Tab complete · Esc dismiss";

/**
 * Where a window of `rows` over `len` items begins, given that it must contain `at`.
 *
 * Derived from the highlight rather than remembered, which is the point: a stored scroll position is a
 * second account of where you are and can disagree with the one on screen. It also means the window
 * needs no state of its own — the highlight is already state that something else keeps.
 *
 * Lives here rather than in `tui.tsx` because three things need it and this is the module the other two
 * already import: the menu, the session picker, and the input box's own scrolled view. All three have
 * the same failure if they draw an unbounded list — a live region taller than the terminal, which is
 * the branch where ink re-dumps the whole conversation on every keystroke.
 *
 * It keeps `at` on the LAST row once it scrolls, so a list walked downwards moves one row at a time.
 */
export function windowTop(len: number, at: number, rows: number): number {
  const cur = Math.min(Math.max(0, at), Math.max(0, len - 1));
  return Math.max(0, Math.min(cur - rows + 1, len - rows));
}

/** The slice of the command list that is drawn, and where it starts. See `windowTop`. */
export function menuWindow(items: MenuItem[], at: number): { top: number; shown: MenuItem[] } {
  const top = windowTop(items.length, at, MENU_ROWS);
  return { top, shown: items.slice(top, top + MENU_ROWS) };
}

interface MenuApplied {
  menu: Menu;
  /** Replace the input line with this. */
  text?: string;
  /** Run this line now. */
  submit?: string;
  /**
   * Whether the menu consumed the key. `false` hands it to the editor unchanged — which is what
   * keeps ordinary typing, and ↑/↓ history when no menu is open, working exactly as before.
   */
  handled: boolean;
}

/**
 * Menu keys.
 *
 * Enter **runs** the highlight and Tab **completes** it, because those are two different
 * intentions: `/help` is complete the moment you have chosen it, while `/resume` usually wants
 * an argument typed after it. Collapsing both onto Enter would either run `/resume` with no
 * argument or refuse to run anything without a second keypress.
 */
export function menuKey(
  menu: Menu,
  items: MenuItem[],
  key: { text?: string; name?: string },
  text: string,
): MenuApplied {
  const n = items.length;
  if (!n) return { menu, handled: false };
  const at = Math.min(menu.at, n - 1);
  const pick = items[at].name;
  if (key.name === "up") return { menu: { ...menu, at: (at - 1 + n) % n }, handled: true };
  if (key.name === "down") return { menu: { ...menu, at: (at + 1) % n }, handled: true };
  if (key.name === "return") return { menu: emptyMenu(), submit: `/${pick}`, handled: true };
  if (key.text === "\t") return { menu: emptyMenu(), text: `/${pick} `, handled: true };
  // Esc keeps its meaning of "not that" and does NOT reach `session.interrupt()`: with a menu
  // open there is a visible thing to dismiss, and killing the turn instead would be a nasty
  // surprise for a keypress aimed at a popup.
  if (key.name === "escape") return { menu: { at: 0, dismissedFor: text }, handled: true };
  return { menu, handled: false };
}
