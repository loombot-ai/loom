// The real TUI, rendered into a FAKE terminal, so a test can type keys and read the screen.
//
// `chat(session, term)` takes ink's own streams. This file supplies them — a stdout that feeds every
// byte to `Vt`, a small terminal emulator, and a stdin a test pushes key bytes into — plus a real
// Session on a `scripted:` provider, wired to the store the way `main.ts` wires it (`observe`). What
// a test asserts on is then what a terminal would SHOW (`screen()`, `all()`), or the bytes ink wrote
// (`written`), never tui.tsx's source.
//
// `Vt` models what the claims in tui_layout_test need and no more: printable text with autowrap and
// xterm's pending-wrap at the last column, CR/LF (LF as CRLF, which is what a tty's ONLCR makes of
// ink's "\n"), cursor motion, erase-in-line/display, scrollback, and the alternate screen (?1049).
// SGR is recorded per cell as the attribute string in force, so "is this row dim" is answerable. It
// does NOT reflow on resize, which a real terminal does; nothing here asserts on reflow.
import { EventEmitter } from "node:events";
// ink colours through chalk, which decides its level from the REAL stdout and the environment — so under
// a test runner it draws no colour at all. The fake terminal is a colour terminal: say so to the one
// chalk instance ink uses (the lock's, which this specifier resolves to).
// deno-lint-ignore no-import-prefix -- a transitive dependency of ink, pinned to the lock's version; not one loom uses
import chalk from "npm:chalk@5.6.2";
import { join } from "@std/path";
import { chat, type ChatOutcome } from "../loom/cli/tui.tsx";
import { observe, resetStore } from "../loom/cli/mod.ts";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { scratchDir } from "./fixtures/scratch.ts";

chalk.level = 1;

const ESC = "\x1b";

/** The SGR attributes a cell was drawn with — only the ones a claim here reads. */
type Attrs = { dim: boolean; italic: boolean; inverse: boolean; fg: string; bg: string };
type Cell = { ch: string; at: Attrs };
const PLAIN: Attrs = { dim: false, italic: false, inverse: false, fg: "", bg: "" };
type Buffer = { grid: Cell[][]; r: number; c: number; pending: boolean };

export class Vt {
  /** Rows that scrolled off the top of the PRIMARY screen, oldest first. */
  scrollback: Cell[][] = [];
  #main: Buffer;
  #alt: Buffer | null = null;
  #at: Attrs = PLAIN;
  constructor(public cols: number, public rows: number) {
    this.#main = this.#blank();
  }
  get altScreen(): boolean {
    return this.#alt !== null;
  }
  #blank(): Buffer {
    return { grid: Array.from({ length: this.rows }, () => []), r: 0, c: 0, pending: false };
  }
  get #b(): Buffer {
    return this.#alt ?? this.#main;
  }
  write(s: string): void {
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === ESC) {
        const next = s[i + 1];
        if (next === "[") {
          let j = i + 2;
          while (j < s.length && !/[@-~]/.test(s[j])) j++;
          this.#csi(s.slice(i + 2, j), s[j]);
          i = j;
        } else if (next === "]") {
          let j = i + 2;
          while (j < s.length && s[j] !== "\x07" && !(s[j] === ESC && s[j + 1] === "\\")) j++;
          i = s[j] === ESC ? j + 1 : j;
        } else i++; // a two-byte escape (ESC 7, ESC 8, ...): nothing here depends on one
        continue;
      }
      const b = this.#b;
      if (ch === "\r") {
        b.c = 0;
        b.pending = false;
      } else if (ch === "\n") {
        b.c = 0;
        b.pending = false;
        this.#lf();
      } else if (ch === "\b") {
        b.c = Math.max(0, b.c - 1);
        b.pending = false;
      } else if (ch >= " ") {
        if (b.pending) {
          b.c = 0;
          b.pending = false;
          this.#lf();
        }
        const row = b.grid[b.r];
        while (row.length < b.c) row.push({ ch: " ", at: PLAIN });
        row[b.c] = { ch, at: this.#at };
        if (b.c === this.cols - 1) b.pending = true;
        else b.c++;
      }
    }
  }
  #lf(): void {
    const b = this.#b;
    if (b.r < this.rows - 1) {
      b.r++;
      return;
    }
    const gone = b.grid.shift()!;
    if (!this.#alt) this.scrollback.push(gone);
    b.grid.push([]);
  }
  #csi(params: string, final: string): void {
    const b = this.#b;
    const priv = params.startsWith("?");
    const nums = (priv ? params.slice(1) : params).split(";").map((n) => Number(n) || 0);
    const n = nums[0] || 1;
    if (final === "m") {
      this.#at = sgr(this.#at, params);
      return;
    }
    if (priv) {
      if (nums[0] === 1049 && final === "h" && !this.#alt) this.#alt = this.#blank();
      if (nums[0] === 1049 && final === "l") this.#alt = null;
      return;
    }
    b.pending = false;
    switch (final) {
      case "A":
        b.r = Math.max(0, b.r - n);
        break;
      case "B":
        b.r = Math.min(this.rows - 1, b.r + n);
        break;
      case "C":
        b.c = Math.min(this.cols - 1, b.c + n);
        break;
      case "D":
        b.c = Math.max(0, b.c - n);
        break;
      case "G":
        b.c = Math.min(this.cols - 1, n - 1);
        break;
      case "H":
      case "f":
        b.r = Math.min(this.rows - 1, (nums[0] || 1) - 1);
        b.c = Math.min(this.cols - 1, (nums[1] || 1) - 1);
        break;
      case "K": {
        const row = b.grid[b.r];
        if ((nums[0] ?? 0) === 0) row.length = Math.min(row.length, b.c);
        else if (nums[0] === 2) row.length = 0;
        else for (let k = 0; k <= b.c && k < row.length; k++) row[k] = { ch: " ", at: PLAIN };
        break;
      }
      case "J":
        if ((nums[0] ?? 0) === 0) {
          b.grid[b.r].length = Math.min(b.grid[b.r].length, b.c);
          for (let k = b.r + 1; k < this.rows; k++) b.grid[k] = [];
        } else if (nums[0] === 2) b.grid = Array.from({ length: this.rows }, () => []);
        else if (nums[0] === 3) this.scrollback = [];
        break;
    }
  }
  #text(row: Cell[]): string {
    return row.map((c) => c.ch).join("").trimEnd();
  }
  /** The visible screen, one string per row, trailing blanks trimmed. */
  screen(): string[] {
    return this.#b.grid.map((r) => this.#text(r));
  }
  /** Scrollback and the PRIMARY screen together, down to the last non-blank row. */
  all(): string[] {
    const rows = [...this.scrollback, ...this.#main.grid].map((r) => this.#text(r));
    while (rows.length && rows.at(-1) === "") rows.pop();
    return rows;
  }
  /** The attributes of the first non-blank cell of a visible row. */
  style(row: number): Attrs {
    return this.#b.grid[row].find((c) => c.ch !== " ")?.at ?? PLAIN;
  }
  /** The cursor's row on the visible screen. */
  get cursorRow(): number {
    return this.#b.r;
  }
}

/** One SGR sequence applied to the attributes in force. Colours are kept as their parameter text. */
function sgr(at: Attrs, params: string): Attrs {
  const p = params === "" ? [0] : params.split(";").map(Number);
  let a = { ...at };
  for (let i = 0; i < p.length; i++) {
    const n = p[i];
    if (n === 0) a = { ...PLAIN };
    else if (n === 2) a.dim = true;
    else if (n === 22) a.dim = false;
    else if (n === 3) a.italic = true;
    else if (n === 23) a.italic = false;
    else if (n === 7) a.inverse = true;
    else if (n === 27) a.inverse = false;
    else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) a.fg = String(n);
    else if (n === 39) a.fg = "";
    else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) a.bg = String(n);
    else if (n === 49) a.bg = "";
    else if (n === 38 || n === 48) {
      const len = p[i + 1] === 5 ? 2 : 4;
      const v = p.slice(i + 1, i + 1 + len).join(";");
      if (n === 38) a.fg = "38;" + v;
      else a.bg = "48;" + v;
      i += len;
    }
  }
  return a;
}

/** Key bytes, as a terminal sends them. */
export const KEY = {
  enter: "\r",
  esc: "\x1b",
  ctrlC: "\x03",
  ctrlD: "\x04",
  ctrlZ: "\x1a",
  up: "\x1b[A",
  down: "\x1b[B",
};

export interface Tui {
  vt: Vt;
  /** Every string ink (or anything else holding the stream) wrote, in order. */
  written: string[];
  /** Raw mode as the program last set it on the fake stdin. */
  raw(): boolean;
  session: Session;
  /** Push bytes at the program in ONE chunk — a paste, or a line typed faster than it is read. */
  type(bytes: string): void;
  /** Press each key as its own chunk, the way a person types them. */
  press(...keys: string[]): Promise<void>;
  /** Resolve once `pred` holds of the screen, or throw with the screen in the message. */
  until(what: string, pred: (t: Tui) => boolean, ms?: number): Promise<void>;
  /** Let pending renders land: ink throttles to 30fps outside debug mode. */
  settle(ms?: number): Promise<void>;
  resize(cols: number, rows: number): void;
  /** The promise `chat` returned: settles when the UI exits. */
  exited: Promise<ChatOutcome>;
  /** How many times Ctrl-Z reached the stop — the SIGTSTP a stream cannot receive. */
  stops: number;
  close(): Promise<void>;
}

/**
 * Open a Session on a scripted provider and draw its TUI into a `cols` x `rows` fake terminal.
 * `onStop` runs where the SIGTSTP would be sent, with the terminal as it was handed back.
 */
export async function openTui(
  script: unknown[],
  opts: {
    cols?: number;
    rows?: number;
    onStop?: (t: Tui) => void;
    /** Runs on the workdir before the Session opens — saved sessions for the picker, say. */
    setup?: (dir: string) => Promise<void>;
  } = {},
): Promise<Tui> {
  const cols = opts.cols ?? 80;
  const rows = opts.rows ?? 24;
  const dir = await scratchDir("loom-tui-");
  await Deno.writeTextFile(join(dir, "script.json"), JSON.stringify(script));
  await opts.setup?.(dir);
  resetStore();
  // Filled once the Session exists; `observe` needs its reader before `Session.open` is called.
  const live: { s?: Session } = {};
  const obs = observe(
    () => live.s?.rollout.root?.transcript ?? [],
    () => live.s?.rollout.root?.queuedInputs ?? [],
  );
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    // No task: a conversation, which is what the TUI is for. main.ts passes "" the same way.
    task: "",
    workdir: dir,
    provider: "scripted:" + join(dir, "script.json"),
    mode: "interactive",
    rolloutTtlSec: 120,
    onProgress: obs.onProgress,
    onHandoff: obs.onHandoff,
  });
  live.s = session;
  const vt = new Vt(cols, rows);
  const written: string[] = [];
  const stdout = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: cols,
    rows,
    write(s: string | Uint8Array, cb?: unknown) {
      const text = typeof s === "string" ? s : new TextDecoder().decode(s);
      written.push(text);
      vt.write(text);
      if (typeof cb === "function") cb();
      return true;
    },
  });
  let rawMode = false;
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true,
    setRawMode(on: boolean) {
      rawMode = on;
      return stdin;
    },
    setEncoding() {
      return stdin;
    },
    ref() {
      return stdin;
    },
    unref() {
      return stdin;
    },
    read: () => null,
    pause() {
      return stdin;
    },
    resume() {
      return stdin;
    },
  });
  const t: Tui = {
    vt,
    written,
    raw: () => rawMode,
    session,
    stops: 0,
    type: (bytes) => void stdin.emit("data", bytes),
    async press(...keys) {
      for (const k of keys) {
        stdin.emit("data", k);
        await new Promise((r) => setTimeout(r, 5));
      }
    },
    settle: (ms = 80) => new Promise((r) => setTimeout(r, ms)),
    async until(what, pred, ms = 5000) {
      const end = Date.now() + ms;
      while (!pred(t)) {
        if (Date.now() > end) {
          throw new Error(`timed out waiting for ${what}; screen:\n` + vt.screen().join("\n"));
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    resize(c, r) {
      vt.cols = stdout.columns = c;
      vt.rows = stdout.rows = r;
      stdout.emit("resize");
    },
    exited: undefined as unknown as Promise<ChatOutcome>,
    async close() {
      stdin.emit("end");
      await t.exited.catch(() => {});
      await session.close();
      resetStore();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    },
  };
  t.exited = chat(session, {
    // deno-lint-ignore no-explicit-any
    stdout: stdout as any,
    // deno-lint-ignore no-explicit-any
    stdin: stdin as any,
    // Explicit, so the frames do not depend on whether CI is set in the environment.
    interactive: true,
    stop: () => {
      t.stops++;
      opts.onStop?.(t);
    },
  });
  await t.until("the first frame", () => vt.screen().some((l) => l.startsWith("»")));
  return t;
}
