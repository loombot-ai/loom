// The input editor as a **pure reducer**, so every binding is testable without a terminal.
//
// ink renders; it does not edit. We deliberately do not use ink's `useInput` either: it parses
// keys its own way, and the two things that were hardest to get right here — bracketed paste
// and telling Ctrl-J from Return — are decided by bytes that a parser normalises away. So the
// terminal's raw chunks come in through `useStdin`, `decode` turns them into keys, and this
// file applies them. ink's job is layout, which is the job it is good at.
//
// Multi-line is a plain `\n` inside `text`. That is the whole trick: one string, one cursor,
// and ink lays out the wrapping — which is what the old hand-rolled editor could not do,
// because it drew one row and moved the cursor with CUB.

/** Bracketed paste: the terminal wraps a paste in these once the mode is on. */
export const PASTE_ON = "\x1b[?2004h";
export const PASTE_OFF = "\x1b[?2004l";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * The alternate screen, which is where a full-screen overlay belongs. `1049` is the composite form:
 * it saves the cursor and switches buffers in one sequence, and `l` restores both — so leaving puts
 * the conversation back exactly as it was, scroll position included. `less` does this, and it is why
 * quitting `less` does not leave the file on your screen.
 */
export const ALT_ON = "\x1b[?1049h";
export const ALT_OFF = "\x1b[?1049l";

/**
 * The cursor, which ink HIDES and never shows again until it unmounts: `log-update` calls
 * `cliCursor.hide()` on its first frame and only `cliCursor.show()` from `done()`, which runs on
 * unmount. Suspending is not unmounting, so a stopped loom left the terminal with an invisible
 * cursor — you could type `fg` blind, but the shell prompt had no caret.
 *
 * So suspending shows it and resuming hides it again, in the same place the other modes are handed
 * back and re-armed. ink's own hidden-flag is untouched: it hid the cursor once and still believes
 * it is hidden, which is exactly right, because on resume we hide it again ourselves.
 */
export const CURSOR_ON = "\x1b[?25h";
export const CURSOR_OFF = "\x1b[?25l";

/**
 * The escape sequences we bind: arrows (CSI and SS3 forms, plus the modified `\x1b[1;3D` that
 * Option-arrow sends), Home/End, Delete, and Alt-b/f for word motion.
 *
 * Composed from a named `ESC` rather than written as a literal: ESC *is* the control character
 * being matched, and both a regex literal and a `RegExp("\x1b…")` trip `no-control-regex`. A
 * named constant says what the byte is, which a lint ignore would not.
 */
const ESC = String.fromCharCode(27);
const ESCAPES = new RegExp(
  `^${ESC}(\\[1;[0-9]([A-D])|\\[([A-D])|O([A-D])|\\[H|\\[F|\\[1~|\\[4~|\\[3~|\\[5~|\\[6~|b|f)`,
);

/** Single control bytes, by what they mean. A constant, not rebuilt per character. */
const CONTROL: Record<string, Key["name"]> = {
  "\r": "return",
  "\n": "newline", // Ctrl-J
  "\x7f": "backspace",
  "\x08": "backspace",
  "\x01": "home", // Ctrl-A
  "\x05": "end", // Ctrl-E
  "\x0b": "killToEnd", // Ctrl-K
  "\x15": "killToStart", // Ctrl-U
  "\x17": "killWord", // Ctrl-W
  "\x04": "eof", // Ctrl-D
  // Ctrl-C and Ctrl-Z are decoded but NOT handled here: interrupting a turn and suspending the
  // process are both the driver's, because only it owns the terminal and the signal. Clearing the line is Ctrl-U (`killToStart`), which is where readline
  // keeps it — this key used to do that, and it left the universal "stop" key doing something else.
  "\x03": "cancel", // Ctrl-C
  // Ctrl-Z. In raw mode the tty driver's job control is OFF (ISIG cleared), so this arrives as a
  // BYTE rather than becoming SIGTSTP on its own — which is exactly why suspending has to be
  // implemented rather than inherited, and why the driver must restore the terminal first.
  "\x1a": "suspend",
  // Ctrl+- / Ctrl+_ / Ctrl+/ all send 0x1f on a US layout, and 0x1f is readline's `C-_` — undo.
  // Measured on a real pty before binding it: the tty echoes it as `^_`, one byte, no escape
  // sequence, and nothing else in this map claimed it.
  "\x1f": "undo",
  "\x02": "left", // Ctrl-B
  "\x06": "right", // Ctrl-F
  "\x10": "up", // Ctrl-P
  "\x0e": "down", // Ctrl-N
  [ESC]: "escape",
};

/** One keystroke, or a run of literal text (a paste arrives as one of these). */
interface Key {
  /** Literal text to insert, if any. */
  text?: string;
  /** A named control key. */
  name?:
    | "return"
    | "newline"
    | "backspace"
    | "delete"
    | "left"
    | "right"
    | "up"
    | "down"
    | "home"
    | "end"
    | "pageUp"
    | "pageDown"
    | "wordLeft"
    | "wordRight"
    | "killToEnd"
    | "killToStart"
    | "killWord"
    | "eof"
    | "undo"
    | "suspend"
    | "cancel"
    | "escape";
}

/**
 * Bytes → keys, with paste state carried across reads (a large paste arrives in several
 * chunks, and losing the flag between them would submit its tail).
 *
 * Inside a paste every byte is literal, including newlines — that is the entire point.
 * Outside it, `\r` is Return (submit) and `\n` is Ctrl-J (a newline in the buffer): the
 * terminal sends `\r` for a pressed Return *and* for pasted newlines, which is why the
 * distinction cannot be made from the byte alone and needs the markers.
 *
 * `tty: false` collapses that distinction, because a pipe has no keyboard: every newline is
 * the end of a line. Piped stdin is a supported input source (it is what
 * the flag is FOR), and it delivered nothing until this existed.
 */
export function decode(
  chunk: string,
  state: { pasting: boolean; pending?: string },
  tty = true,
): Key[] {
  const out: Key[] = [];
  // A paste MARKER split across two reads. A terminal delivers a big paste in pty-sized reads, so a
  // boundary can land inside the 6-byte `ESC[200~` / `ESC[201~`: split END left the editor in paste mode
  // for good (every Enter a newline), split START made the ESC a keypress and SUBMITTED each pasted line.
  // So a chunk ending in a strict prefix of the marker that could come next is held until the next read.
  // Outside a paste a lone ESC is not held — that is the Esc key, and nothing may wait on it.
  let s = (state.pending ?? "") + chunk;
  state.pending = "";
  const partial = (m: string) => s.length < m.length && m.startsWith(s);
  let literal = ""; // batched, so a paste is one insert rather than N re-renders
  const flush = () => {
    if (literal) out.push({ text: literal });
    literal = "";
  };

  while (s.length) {
    if (state.pasting ? partial(PASTE_END) : s.length >= 2 && partial(PASTE_START)) {
      state.pending = s;
      break;
    }
    if (!state.pasting && s.startsWith(PASTE_START)) {
      flush();
      state.pasting = true;
      s = s.slice(PASTE_START.length);
      continue;
    }
    if (state.pasting && s.startsWith(PASTE_END)) {
      flush();
      state.pasting = false;
      s = s.slice(PASTE_END.length);
      continue;
    }
    if (state.pasting) {
      literal += s[0] === "\r" ? "\n" : s[0];
      s = s.slice(1);
      continue;
    }

    // Escape sequences first: an arrow key is three bytes and must not be typed literally.
    const esc = s.match(ESCAPES);
    if (esc) {
      const seq = esc[0];
      s = s.slice(seq.length);
      flush();
      const dir = esc[2] ?? esc[3] ?? esc[4];
      const mod = seq.startsWith("\x1b[1;"); // Option/Alt + arrow
      if (dir === "A") out.push({ name: "up" });
      else if (dir === "B") out.push({ name: "down" });
      else if (dir === "C") out.push({ name: mod ? "wordRight" : "right" });
      else if (dir === "D") out.push({ name: mod ? "wordLeft" : "left" });
      else if (seq === "\x1b[H" || seq === "\x1b[1~") out.push({ name: "home" });
      else if (seq === "\x1b[F" || seq === "\x1b[4~") out.push({ name: "end" });
      else if (seq === "\x1b[3~") out.push({ name: "delete" });
      // Decoded even though the editor ignores them, because NOT decoding them was worse than a
      // no-op: `\x1b[6~` fell through to a bare Escape (which closes the pager) followed by the
      // literal text "[6~", so PageDown in the pager shut it and typed junk into the prompt.
      else if (seq === "\x1b[5~") out.push({ name: "pageUp" });
      else if (seq === "\x1b[6~") out.push({ name: "pageDown" });
      else if (seq === "\x1bb") out.push({ name: "wordLeft" }); // Alt-b
      else if (seq === "\x1bf") out.push({ name: "wordRight" }); // Alt-f
      continue;
    }

    const ch = s[0];
    s = s.slice(1);
    if (CONTROL[ch]) {
      flush();
      // With stdin piped there is no keyboard, so no Ctrl-J: a newline is the end of a line,
      // exactly as `\r` is from a terminal. Reading it as "insert a newline" is why a piped
      // message never submitted — it accumulated in the buffer and nothing was ever sent.
      out.push({ name: !tty && ch === "\n" ? "return" : CONTROL[ch] });
      continue;
    }
    // Anything else printable, including tabs. Other control bytes are dropped rather than
    // inserted as invisible junk that breaks cursor arithmetic later.
    if (ch >= " " || ch === "\t") literal += ch;
  }
  flush();
  return out;
}

export interface Edit {
  text: string;
  /** Cursor offset into `text`, 0..text.length. */
  cur: number;
  /** Shared history, newest last. */
  history: string[];
  /** Index while browsing history; `history.length` means "the live line". */
  at: number;
  /**
   * Unsent text per slot, keyed by `at` — including `history.length`, the live draft.
   *
   * One stashed string used to cover only the live draft, so recalling a message, editing it and
   * pressing ↑ threw the edit away: ↓ came back to the pristine history entry, and there was no
   * keystroke that could undo it. Browsing is navigation, and navigation must not destroy work.
   * Cleared on send, so a slot's edit lives exactly as long as the draft it belongs to.
   */
  drafts: Record<number, string>;
  /**
   * Undo stack: what the buffer looked like BEFORE each change to it.
   *
   * **One key that changed the text, one entry** — a kill, a paste, a typed character, a
   * backspace. Undo therefore takes back exactly one action, which is Xiaohu's rule and the
   * only one a person does not have to guess the boundaries of. Coalescing runs of like keys
   * (readline's behaviour, so undo after typing a word removes the word) was written first and
   * removed: it makes what one press takes back depend on how the text got there, so the
   * paste-vs-typing and type-move-type boundaries have to be reasoned about at the keyboard.
   *
   * Cursor motion pushes nothing — moving is not a change, and rewinding the cursor alone would
   * undo something the eye cannot see happening.
   */
  undos: Snapshot[];
}

/** Text and cursor together: restoring both is what makes undo feel like undo. */
interface Snapshot {
  text: string;
  cur: number;
}

/** How many undo steps to keep. Bounded because unbounded state in a long session is a leak. */
export const UNDO_DEPTH = 50;

/** Push `{text, cur}` onto the undo stack, dropping the oldest past `UNDO_DEPTH`. */
function remember(s: Edit): Pick<Edit, "undos"> {
  return { undos: [...s.undos, { text: s.text, cur: s.cur }].slice(-UNDO_DEPTH) };
}

export const emptyEdit = (history: string[] = []): Edit => ({
  text: "",
  cur: 0,
  history,
  at: history.length,
  drafts: {},
  undos: [],
});

const isWord = (c: string) => /[\p{L}\p{N}_]/u.test(c);

function wordLeft(t: string, i: number): number {
  while (i > 0 && !isWord(t[i - 1])) i--;
  while (i > 0 && isWord(t[i - 1])) i--;
  return i;
}

function wordRight(t: string, i: number): number {
  while (i < t.length && !isWord(t[i])) i++;
  while (i < t.length && isWord(t[i])) i++;
  return i;
}

/** What the caller must do about a key, beyond updating state. */
interface Applied {
  next: Edit;
  /** A finished message to send. */
  submit?: string;
  /** End the conversation (Ctrl-D on an empty line). */
  eof?: boolean;
}

/**
 * Apply one key.
 *
 * Up/Down move through **history**, not through the lines of a multi-line buffer. That is a
 * deliberate limit: vertical movement inside the text would need to map an offset to a laid-out
 * row, and the layout belongs to ink, not to us. Ctrl-A/E and word motion cover editing a long
 * message; anything more wants a real editor, and `$EDITOR` is a better answer than half of one.
 */
export function applyKey(s: Edit, key: Key): Applied {
  const { text, cur } = s;
  if (key.text !== undefined) {
    return {
      next: {
        ...s,
        ...remember(s),
        text: text.slice(0, cur) + key.text + text.slice(cur),
        cur: cur + key.text.length,
      },
    };
  }
  switch (key.name) {
    case "return":
      // A blank line is not a message; keep the buffer so Enter on an empty prompt is a no-op.
      return text.trim() ? { next: pushHistory(s), submit: text } : { next: s };
    case "newline":
      return {
        next: {
          ...s,
          ...remember(s),
          text: text.slice(0, cur) + "\n" + text.slice(cur),
          cur: cur + 1,
        },
      };
    case "backspace":
      return cur === 0 ? { next: s } : {
        next: {
          ...s,
          ...remember(s),
          text: text.slice(0, cur - 1) + text.slice(cur),
          cur: cur - 1,
        },
      };
    case "delete":
      return cur === text.length
        ? { next: s }
        : { next: { ...s, ...remember(s), text: text.slice(0, cur) + text.slice(cur + 1) } };
    case "left":
      return { next: { ...s, cur: Math.max(0, cur - 1) } };
    case "right":
      return { next: { ...s, cur: Math.min(text.length, cur + 1) } };
    case "wordLeft":
      return { next: { ...s, cur: wordLeft(text, cur) } };
    case "wordRight":
      return { next: { ...s, cur: wordRight(text, cur) } };
    case "home":
      return { next: { ...s, cur: 0 } };
    case "end":
      return { next: { ...s, cur: text.length } };
    case "killToEnd":
      return { next: { ...s, ...remember(s), text: text.slice(0, cur) } };
    case "killToStart":
      return { next: { ...s, ...remember(s), text: text.slice(cur), cur: 0 } };
    case "killWord": {
      const i = wordLeft(text, cur);
      return { next: { ...s, ...remember(s), text: text.slice(0, i) + text.slice(cur), cur: i } };
    }
    case "undo": {
      // Restoring text AND cursor is what makes it feel like undo rather than a text swap.
      const prev = s.undos[s.undos.length - 1];
      return prev ? { next: { ...s, ...prev, undos: s.undos.slice(0, -1) } } : { next: s };
    }
    case "up":
      return { next: browse(s, -1) };
    case "down":
      return { next: browse(s, +1) };
    case "eof":
      // Ctrl-D ends the conversation only on an empty line; otherwise it is forward-delete,
      // which is what it means in every readline-shaped editor.
      return text.length === 0
        ? { next: s, eof: true }
        : { next: { ...s, ...remember(s), text: text.slice(0, cur) + text.slice(cur + 1) } };
    default:
      return { next: s };
  }
}

// Spread `...s`, never a bare literal: a literal has to name every field of `Edit`, so adding one
// silently produced a state MISSING it — `undos` went undefined on send and the next keystroke
// crashed the whole TUI in `remember`. The stack is then reset deliberately, since undo must not
// reach back past a sent message.
function pushHistory(s: Edit): Edit {
  const history = s.history[s.history.length - 1] === s.text ? s.history : [...s.history, s.text];
  return { ...s, text: "", cur: 0, history, at: history.length, drafts: {}, undos: [] };
}

function browse(s: Edit, step: number): Edit {
  const at = s.at + step;
  if (at < 0 || at > s.history.length) return s;
  // Remember what is on the line before leaving, whichever slot it is — the live draft and an
  // edited history entry are both work in progress, and only one of them used to survive.
  const drafts = { ...s.drafts, [s.at]: s.text };
  // A slot's own edit wins over the pristine value; `history[at]` is undefined at the live
  // slot, which is the empty draft.
  const text = drafts[at] ?? s.history[at] ?? "";
  return { ...s, at, drafts, text, cur: text.length };
}
