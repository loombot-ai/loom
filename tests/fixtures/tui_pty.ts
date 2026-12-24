/**
 * Drive the real loom TUI under a real pty and report what the SCREEN holds, as JSON.
 *
 * PORTED FROM PYTHON 2026-09-30 (it was `tui_pty_pyte.py`), because no test in this suite may need an
 * interpreter the machine might not have. Three pieces of it are replaced by what the machine has:
 *
 *  - THE PTY IS macOS `script(1)`. Deno 2.9.7 has no pty API (`Object.keys(Deno)` is spawn and
 *    friends), and `script` puts its child on a pty, feeds its own stdin to the pty, and hands the
 *    pty's output back on stdout. It cannot be told a size, so the launcher runs `stty rows/cols`
 *    INSIDE the pty before exec-ing loom: the size is then the pty's own, which is what loom reads
 *    through the ioctl (COLUMNS/LINES in the environment are not consulted for it).
 *  - THE LINE DISCIPLINE IS READ FROM OUTSIDE, with `stty -f /dev/ttysNNN -a` on the device the
 *    launcher reports with `tty > tty`. `script`'s pty is not ours to `tcgetattr`, and raw mode must
 *    be waited for: keys sent before it are line-disciplined and `\r` inserts a newline.
 *  - THE SCREEN IS `@xterm/headless` (xterm.js's core, pure JS). It implements the alternate screen
 *    NATIVELY — `?1049h`/`?1049l` — which is the whole reason the python file existed: plain pyte
 *    treats them as a no-op, so under it the conversation never leaves the buffer and a test cannot
 *    see whether `q` brought it back. The python version subclassed pyte to fake the mode; xterm
 *    says `buffer.active.type === "alternate"`, and the report carries that verdict beside the
 *    byte-level one.
 *
 * The assertions all live in the caller, as they did: this prints nothing, it returns the screen.
 */
import xtermModule from "@xterm/headless";
import { fromFileUrl, join } from "@std/path";
import { childEnv } from "../spawned.ts";
import { scratchDir } from "./scratch.ts";

/** The patch of xterm's API this file touches: writing in, and reading the screen back out. */
type Emulator = {
  write(data: string, cb?: () => void): void;
  buffer: {
    active: {
      type: string;
      getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
      /** Where the SCREEN starts in that buffer: `getLine(0)` is its OLDEST scrollback line. */
      viewportY: number;
    };
  };
};

/**
 * `@xterm/headless` is CommonJS, and Deno's analysis finds no named export in it: the module object
 * arrives as the default export, so `Terminal` is taken off it here rather than imported by name.
 */
const Terminal = (xtermModule as unknown as {
  Terminal: new (options: Record<string, unknown>) => Emulator;
}).Terminal;

export type Look = {
  rows: string[];
  text: string[];
  prompts: number[];
  last_prompt: number;
};

/** The input box draws a single guillemet. */
const PROMPT = "»";
const ESC = "\u001b";
const SCRIPT = "/usr/bin/script";
/** BSD `script` copies the whole session into this file too; it is the price of `-q`, and it is
 * written inside the workdir, which the caller removes. */
const TYPESCRIPT = "typescript";
const TTY_FILE = "tty";
/** The supervisor that reaps this pty when the TEST process dies - see `spawnWatch` and `pty_watch.ts`. */
const WATCHER = fromFileUrl(new URL("./pty_watch.ts", import.meta.url));

/**
 * How long `close()` waits for the pty's own session to exit, and how long a SIGKILLed survivor
 * gets before the wait gives up and fails. See `#waitForSession`: the wait is the fix for the
 * removal race, so the number only has to be larger than an honest shutdown on a loaded machine
 * (MEASURED 2026-10-17: 28 ms idle, 47 ms with eight busy loops, 809 ms with a padded workdir).
 */
const EXIT_GRACE_MS = 15_000;
const KILL_GRACE_MS = 2_000;

/** The repo this fixture lives in — loom runs from here, never from the caller's cwd. */
const root = fromFileUrl(new URL("../../", import.meta.url));

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const utf8 = (text: string) => new TextEncoder().encode(text);

/**
 * `script(1)` IN THIS PLATFORM'S DIALECT — the one portability fact this harness used to be macOS-only for.
 *
 *   BSD (macOS)  script -q <file> <command argv...>
 *   util-linux   script -q -c <command, one shell word> <file>
 *
 * Both put the command on a pty, feed it our stdin and hand us its output; only the spelling of the command
 * differs. util-linux's `-c` is run by a shell, so each word is quoted for it with `shq`.
 */
export function scriptArgs(file: string, argv: string[]): string[] {
  return Deno.build.os === "darwin"
    ? ["-q", file, ...argv]
    : ["-q", "-c", argv.map(shq).join(" "), file];
}

/** `stty`'s flag for naming a device: BSD `-f`, util-linux `-F` (`stty -F <tty> -a`). */
export function sttyDeviceFlag(): string {
  return Deno.build.os === "darwin" ? "-f" : "-F";
}

/** One word, quoted for the POSIX shell the pty runs before it execs the real command. */
export function shq(word: string) {
  return "'" + word.replaceAll("'", "'" + "\\" + "''") + "'";
}

/**
 * A private-mode SET or RESET, with the modes as its parameters: `?1049h`, and any list 1049 is in.
 *
 * Composed from the named `ESC` rather than written as a literal, the same way `editor.ts`
 * does it: ESC *is* the control character being matched, so a regex literal trips
 * `no-control-regex` and a named constant says what the byte is where a lint ignore would not.
 */
const ALT_MODE = new RegExp(ESC + "\\[\\?([0-9;]*)([hl])", "g");
const ALT_BACK = utf8(ESC + "[?1049l");
const UP_ONE = utf8(ESC + "[1A");

/** Where a needle sits in the stream, or -1. */
function find(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * How many times a needle appears in the stream.
 *
 * `from` accumulates, and that is the whole of it: `find` answers in the coordinate space of the
 * slice it was handed, so feeding `at + 1` of THAT slice back in loses the offset already walked and
 * finds the same match again — an infinite loop the moment the stream holds two of them. Measured on
 * the overlay's byte stream (which, with the bug it pins, holds 29 x `ESC[1A` after `?1049l`): the
 * first version of this never returned.
 */
function count(hay: Uint8Array, needle: Uint8Array): number {
  let n = 0;
  for (let from = 0;;) {
    const at = find(hay.subarray(from), needle);
    if (at < 0) return n;
    n++;
    from += at + 1;
  }
}

/**
 * Whether this machine can drive a pty the way this harness does — and if it cannot, WHY, so the
 * pty tests skip loudly rather than measuring nothing. The probe is the harness in miniature: let
 * `script` run a shell on a pty, size the pty with `stty` from inside, and read the line discipline
 * back from outside (`stty` in this platform's dialect, `sttyDeviceFlag`).
 *
 * IT WAITS FOR ITS OWN ANSWER. The shell prints a `SIZE:` line once `stty` has sized the pty, and that
 * line is what the probe waits for — not the `tty` file, which the shell writes BEFORE `stty` runs.
 * Measured 2026-12-23 on macOS: taking the pty down as soon as the file appeared read an EMPTY answer in
 * 53 of 80 probes run eight at a time, so a busy machine SKIPPED pty test files (7 of 8 full-suite runs
 * skipped at least one, the hangup test among them). `exec cat` then holds the pty open until `down()`,
 * so nothing here is timed: the probe ends on the answer, or on the shell ending without one.
 */
export async function ptySupport(): Promise<string | null> {
  const dir = await scratchDir("loom_pty_probe_");
  try {
    const ttyFile = join(dir, TTY_FILE);
    const child = new Deno.Command(SCRIPT, {
      args: scriptArgs(join(dir, TYPESCRIPT), [
        "/bin/sh",
        "-c",
        "tty > " + shq(ttyFile) +
        "; stty rows 5 cols 20; echo SIZE:$(stty size 2>&1); exec cat >/dev/null",
      ]),
      cwd: dir,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    let said = "";
    let answered: () => void = () => {};
    const answer = new Promise<void>((resolve) => answered = resolve);
    const decoder = new TextDecoder();
    const reading = (async () => {
      const reader = child.stdout.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        said += decoder.decode(value, { stream: true });
        if (/SIZE:[^\n]*\n/.test(said)) answered();
      }
    })().catch(() => {});
    const down = async () => {
      try {
        child.kill();
      } catch {
        // already gone
      }
      await child.status.catch(() => {});
      await reading;
      return said;
    };
    // The answer, or the pty's output ending without one (no `script`, a shell that failed). A hang HERE is
    // the in-pty `stty` never returning.
    await Promise.race([answer, reading]);
    let tty = "";
    try {
      tty = (await Deno.readTextFile(ttyFile)).trim();
    } catch {
      // the shell never got as far as writing it
    }
    if (!tty.startsWith("/dev/")) {
      return "this pty harness needs script(1) (BSD `script -q <file> <cmd>` / util-linux `script -q -c" +
        " <cmd> <file>`) to run a shell on a pty — it said " +
        JSON.stringify((await down()).slice(0, 160));
    }
    const st = await new Deno.Command("stty", {
      args: [sttyDeviceFlag(), tty, "-a"],
      stdout: "piped",
      stderr: "piped",
    }).output();
    const sized = await down();
    if (!st.success) {
      return "this pty harness reads the line discipline with `stty` -f (BSD) / -F (util-linux): " +
        tty +
        " refused — so raw mode cannot be waited for";
    }
    if (!sized.includes("SIZE:5 20")) {
      return "this pty harness sizes the pty with `stty rows/cols` run inside it, which did not take: " +
        JSON.stringify(sized.slice(0, 160));
    }
    return null;
  } catch (e) {
    return "no pty to drive: " + (e instanceof Error ? e.message : String(e));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

type PtyOptions = {
  /** What the pty's child runs in — loom keeps its session state under it. */
  cwd: string;
  cols: number;
  rows: number;
  /** argv of the command the pty runs, once `stty` has sized the terminal. */
  argv: string[];
  env?: Record<string, string>;
};

/** The supervisor process this pty was handed: the pipe it is waiting on, and the process itself. */
type Watch = {
  child: Deno.ChildProcess;
  stdin: WritableStreamDefaultWriter<Uint8Array>;
};

/**
 * START THE PROCESS THAT REAPS THIS PTY IF THE TEST PROCESS DIES WITHOUT SAYING GOODBYE.
 *
 * `Pty.close()` is called from every caller's `finally` and covers the three ordinary ends. It covers
 * NONE of the ends that matter most, because a `finally` is code in the process that no longer exists:
 * `deno test` timing out, a lane killed mid-run, a Ctrl-C, a `kill -9` on the runner. MEASURED
 * 2026-11-08 on this machine with this very fixture: SIGKILL the process that opened a pty on the real
 * TUI and `/usr/bin/script -q <dir>/typescript` is still there with `ppid 1` three seconds later,
 * holding the pty and the loom session behind it — five such entries, twelve processes, the oldest
 * fourteen days old, is what `loom --doctor` was reporting.
 *
 * TWO MECHANISMS WERE CONSIDERED, and this is the one that cannot miss the crash:
 *
 *   - A PROCESS GROUP, `kill(-pgid)`, is the neat fix and this repo's own notes wanted it
 *     (`loom/proctree.ts`). It IS available — `detached: true` gives the child a group of its own — but a
 *     group still needs somebody ALIVE to send the signal, so it answers the SIGKILL case only together
 *     with a process that outlives the runner.
 *   - A SEPARATE SUPERVISOR whose lifetime is tied to this process BY THE KERNEL, which is this. Its
 *     stdin is a pipe with exactly one writer — the process that opened the pty — and nothing is ever
 *     written to it. When that process ends, by whatever route, the kernel closes its descriptors and
 *     the supervisor's read returns end-of-file: no handler to install, no shutdown path to reach, and
 *     the supervisor is a different process, so it is still there to act on it.
 *
 * The marker is the pty's own `typescript` path, which is unique to the scratch directory this pty
 * runs in, so the supervisor never kills a pid that has merely been recycled — see `pty_watch.ts`.
 */
function spawnWatch(scriptPid: number, marker: string): Watch {
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--no-config", WATCHER, String(scriptPid), marker],
    // THE PIPE IS THE MECHANISM. `stdin: "piped"` makes this end the only writer, and this process
    // never writes a byte: the end of the pipe is the news.
    stdin: "piped",
    stdout: "null",
    stderr: "null",
    env: childEnv({}),
  }).spawn();
  return { child, stdin: child.stdin.getWriter() };
}

/**
 * A real terminal, driven from outside: `script` owns the pty, we own its stdin and stdout, and an
 * xterm parser holds the screen that the escapes add up to.
 */
export class Pty {
  readonly #child: Deno.ChildProcess;
  readonly #stdin: WritableStreamDefaultWriter<Uint8Array>;
  readonly #watch: Deno.ChildProcess;
  readonly #watchIn: WritableStreamDefaultWriter<Uint8Array>;
  readonly #term: Emulator;
  readonly #cols: number;
  readonly #rows: number;
  readonly #ttyFile: string;
  readonly #raw: Uint8Array[] = [];
  #pending: Promise<void>[] = [];
  #tty = "";
  #reading: Promise<void> = Promise.resolve();
  #closed = false;

  private constructor(
    child: Deno.ChildProcess,
    stdin: WritableStreamDefaultWriter<Uint8Array>,
    opts: PtyOptions,
    ttyFile: string,
    watch: Watch,
  ) {
    this.#child = child;
    this.#stdin = stdin;
    this.#watch = watch.child;
    this.#watchIn = watch.stdin;
    this.#cols = opts.cols;
    this.#rows = opts.rows;
    this.#ttyFile = ttyFile;
    this.#term = new Terminal({ cols: opts.cols, rows: opts.rows, allowProposedApi: true });
  }

  static async open(opts: PtyOptions): Promise<Pty> {
    const ttyFile = join(opts.cwd, TTY_FILE);
    // AN EARLIER PTY'S FILE NAMES ITS DEVICE, NOT THIS ONE'S: a caller that opens two ptys in one folder
    // (`atTerminal` four times in one workdir) would read the old file before this shell overwrote it, and
    // wait for raw mode on — and close the session of — a device that is not this pty's. Measured 2026-12-23:
    // `tests/sessions_test.ts` timed out "loom never entered raw mode" in 2 of 8 full-suite runs.
    await Deno.remove(ttyFile).catch((e) => {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    });
    // `tty` and `stty` run INSIDE the pty, and before the exec: the size is the pty's own by then.
    const line = "tty > " + shq(ttyFile) + "; stty rows " + opts.rows + " cols " + opts.cols +
      "; exec " + opts.argv.map(shq).join(" ");
    const child = new Deno.Command(SCRIPT, {
      args: scriptArgs(join(opts.cwd, TYPESCRIPT), ["/bin/sh", "-c", line]),
      cwd: opts.cwd,
      // The process environment, then THE PINNED SET (`spawned.ts` `childEnv`) so a sibling file's env
      // window cannot reach this child, then the caller's own keys last — the same order and the same
      // reason as every other spawned child. `toObject()` is what makes the first half dangerous: it
      // copies whichever window a neighbour has open, so a pty child could run on a shortened quit
      // bound (or another file's provider key) and draw a screen its own file never set up. MEASURED
      // 2026-10-17, before this line: with a neighbour holding `LOOM_PROD=1` and
      // `LOOM_QUIT_GRACE_MS=250`, a pty child started from here saw PROD=1.
      env: { ...Deno.env.toObject(), ...childEnv({}), ...opts.env },
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    // THE SUPERVISOR IS STARTED BEFORE THE PTY IS USED, so there is no window in which a test could die
    // with a `script` wrapper nobody holds. It is a separate process for the reason `pty_watch.ts` gives.
    const watch = spawnWatch(child.pid, ttyFile);
    const pty = new Pty(child, child.stdin.getWriter(), opts, ttyFile, watch);
    try {
      await pty.#findTty(3);
    } catch (e) {
      // A pty whose device never appeared is a pty nobody will read or close: take both down HERE rather
      // than leaving the caller to throw past them.
      await pty.#abandon();
      throw e;
    }
    pty.#read();
    return pty;
  }

  /** The device this pty's shell reported — the one `waitRaw` reads and `close` waits on. */
  get device(): string {
    return this.#tty;
  }

  /** The pid of the `script` wrapper — what a test asserts on when it asks who outlived the test. */
  get pid(): number {
    return this.#child.pid;
  }

  /** The device `tty` reported. Without it the line discipline cannot be read at all. */
  async #findTty(seconds: number) {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      try {
        const tty = (await Deno.readTextFile(this.#ttyFile)).trim();
        if (tty.startsWith("/dev/")) {
          this.#tty = tty;
          return;
        }
      } catch {
        // not written yet
      }
      await sleep(50);
    }
    throw new Error(
      "the pty never said which device it is (`tty` wrote nothing to " + this.#ttyFile + ")",
    );
  }

  /** Everything the pty says as it says it: bytes for the escape scans, text for the screen. */
  #read() {
    const reader = this.#child.stdout.getReader();
    const decoder = new TextDecoder();
    this.#reading = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        this.#raw.push(value);
        const text = decoder.decode(value, { stream: true });
        if (text) {
          this.#pending.push(new Promise<void>((resolve) => this.#term.write(text, resolve)));
        }
      }
    })().catch(() => {
      // the pty went away; the report is whatever arrived before it did
    });
  }

  /** xterm parses on its own schedule: the screen is true only once everything fed has been parsed. */
  async #settle() {
    while (this.#pending.length) {
      const queued = this.#pending;
      this.#pending = [];
      await Promise.all(queued);
    }
  }

  /** Every byte the pty has said, in one buffer. */
  #all(): Uint8Array {
    let total = 0;
    for (const chunk of this.#raw) total += chunk.length;
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of this.#raw) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  /**
   * The rows the SCREEN holds — trailing blanks off, exactly as pyte's `display` was read.
   *
   * `getLine` indexes the whole buffer from its OLDEST line, scrollback included: the screen is the
   * window that starts at `viewportY`, and pyte's `display`, which this replaces, WAS the visible
   * screen. Reading from 0 reports a window `viewportY` lines too OLD as soon as anything scrolls,
   * and a tall redraw at the bottom of the screen scrolls all by itself — which is what `fg` with a
   * multi-line draft does, so the rows the caller is looking for were pushed below the last row.
   */
  async rows(): Promise<string[]> {
    await this.#settle();
    const buffer = this.#term.buffer.active;
    // `baseY` is the same number here: a headless terminal's viewport sits at the bottom.
    const top = buffer.viewportY;
    const out: string[] = [];
    for (let y = 0; y < this.#rows; y++) {
      out.push(buffer.getLine(top + y)?.translateToString(true) ?? "");
    }
    return out;
  }

  /** Does any row say this? */
  async someRow(has: (row: string) => boolean): Promise<boolean> {
    return (await this.rows()).some(has);
  }

  /** What the screen holds: the rows, the non-blank ones, and where the input box is. */
  async look(): Promise<Look> {
    const rows = await this.rows();
    const prompts = rows.map((row, y) => (row.trimStart().startsWith(PROMPT) ? y : -1))
      .filter((y) => y >= 0);
    return {
      rows,
      text: rows.filter((row) => row !== ""),
      prompts,
      last_prompt: prompts.length ? prompts[prompts.length - 1] : -1,
    };
  }

  /** xterm's own verdict on the buffer — the mode pyte could not see, and the reason for xterm. */
  async alternate(): Promise<boolean> {
    await this.#settle();
    return this.#term.buffer.active.type === "alternate";
  }

  /**
   * Let the pty talk for a while. The python version `select`ed on the fd and fed the parser here;
   * the read loop does both on its own, so this only waits.
   */
  async pump(seconds: number) {
    await sleep(seconds * 1000);
  }

  /**
   * WAIT FOR THE SCREEN TO STOP CHANGING: the repaint after `fg` or after `q` is not instantaneous, and on a
   * loaded runner it outlasted the fixed pumps this driver used (measured 2026-12-19: the Linux runner came back
   * from `fg` with its log rows and no prompt drawn yet, and after `q` with the held answer still in the live
   * region). Quiet for `quiet` seconds means the frame has arrived; `max` is only a hang detector.
   */
  async settle(quiet = 0.8, max = 15) {
    const deadline = Date.now() + max * 1000;
    let last = (await this.rows()).join("\n");
    let stable = Date.now();
    while (Date.now() < deadline) {
      await sleep(100);
      const now = (await this.rows()).join("\n");
      if (now !== last) {
        last = now;
        stable = Date.now();
      } else if (Date.now() - stable >= quiet * 1000) return;
    }
  }

  /** A write to a session that has already gone is not an error here: the last keystroke of every
   * driver's teardown races the exit it causes (EPIPE), and the report was collected already. */
  async write(text: string) {
    if (this.#closed) return;
    try {
      await this.#stdin.write(utf8(text));
    } catch {
      // the pty is gone
    }
  }

  /** Wait for the SCREEN to say something, up to `seconds`; on the timeout, print the screen. */
  async waitFor(pred: () => boolean | Promise<boolean>, seconds: number, label: string) {
    const deadline = Date.now() + seconds * 1000;
    for (;;) {
      if (await pred()) return;
      if (Date.now() > deadline) {
        throw new Error("timed out waiting for " + label + "\n" + (await this.rows()).join("\n"));
      }
      await this.pump(0.1);
    }
  }

  /**
   * Raw mode is not instant: keys sent before it are line-disciplined and `\r` inserts a newline.
   * The pty belongs to `script`, so its line discipline is read from outside with `stty -f <device>
   * -a` — which is what the launcher's `tty` is for. ICANON is the flag, and `-icanon` in that
   * output is loom having gone raw.
   */
  async waitRaw(seconds = 10) {
    const deadline = Date.now() + seconds * 1000;
    for (;;) {
      const state = await this.#ttyState();
      if (state !== null && !/(^|\s)icanon(\s|$)/.test(state)) return;
      if (Date.now() > deadline) throw new Error("loom never entered raw mode");
      await this.pump(0.1);
    }
  }

  async #ttyState(): Promise<string | null> {
    try {
      const out = await new Deno.Command("stty", {
        args: [sttyDeviceFlag(), this.#tty, "-a"],
        stdout: "piped",
        stderr: "null",
      }).output();
      return out.success ? new TextDecoder().decode(out.stdout) : null;
    } catch {
      return null;
    }
  }

  /**
   * The buffer switches the stream asked for, in order. pyte answered this in `set_mode`/`reset_mode`;
   * they are ASCII escapes, so the same reading comes off the bytes — a private mode with 1049
   * anywhere in its list.
   */
  modesSeen(): string[] {
    const seen: string[] = [];
    const stream = new TextDecoder().decode(this.#all());
    for (const m of stream.matchAll(ALT_MODE)) {
      if (m[1].split(";").includes("1049")) seen.push("1049" + m[2]);
    }
    return seen;
  }

  /**
   * How many rows ink erases AFTER the buffer switch — the bug, measured on the byte stream.
   *
   * `eraseLines(n)` is n-1 x (erase-line + cursor-up) then one erase-line, every motion RELATIVE to
   * the cursor, so each `ESC[1A` is one row it walks up through the just-restored conversation. The
   * window is `?1049l` to the first newline after it, which is exactly the erase that opens the next
   * write: an erase run holds no newline, and the frame that follows starts one. Measured at 30 rows:
   * 29 with the bug (the pager's height, spent on the conversation), 0 with the fix, because ink has
   * erased its frame from the alternate buffer BEFORE the switch.
   */
  eraseRowsAfterRestore(): number | null {
    const raw = this.#all();
    const at = find(raw, ALT_BACK);
    if (at < 0) return null;
    const tail = raw.subarray(at);
    const cut = tail.indexOf(0x0a);
    return count(cut >= 0 ? tail.subarray(0, cut) : tail.subarray(0, 4096), UP_ONE);
  }

  /**
   * End the session: the caller has typed whatever its shell needs, and SIGKILLing `script` drops the
   * pty's master, which hangs up the session `script` led.
   *
   * AND IT WAITS FOR THAT SESSION BEFORE IT RETURNS — the half this was missing, and the whole of
   * the teardown race (2026-10-17). `script`'s exit is NOT the child's exit, and the caller's next
   * statement is `Deno.remove(dir, { recursive: true })`, so a child still winding down is a child
   * that writes into the tree while it is being removed — which `rm -r` reports as exactly one
   * thing: "Directory not empty (os error 66)". MEASURED with this file's own drive: the child
   * answered `ps` as `Rs+` AFTER `close()` had returned, for 28 ms on an idle machine, 47 ms with
   * eight busy loops and 809 ms with a padded workdir. And every write its shutdown makes is a
   * CREATE — a `.uuid.tmp` written and renamed (`writeSession` in `loom/sessions.ts`,
   * `TraceFile.save`, `atomicWrite` and `sharedPrompt` in `loom/traces.ts`) — so one of them landing
   * between a directory's `readdir` and its `rmdir` is the whole failure. That window is why it is
   * load-sensitive: it is the walk that has to be slow, and a machine in a test run is.
   */
  async close() {
    if (this.#closed) return;
    this.#closed = true;
    // BEFORE the kill, while the device is unmistakably this pty's — see `#sessionPids`.
    const session = await this.#sessionPids();
    try {
      await this.#stdin.close();
    } catch {
      // already gone
    }
    // The python driver closed the pty MASTER here, which hangs the session up; the master belongs to
    // `script`, so taking `script` down IS that hangup — its fds close, the pty's session leader's
    // process group gets SIGHUP, and loom goes with it. Nothing else does: in raw mode Ctrl-C and
    // Ctrl-D are just bytes, and ink does not treat them as a way out.
    //
    // SIGKILL, so `script` cannot do anything on its way out but drop the master — the event a closed
    // terminal window is. A SIGTERM is one util-linux `script` FORWARDS: measured 2026-12-23 on the
    // ubuntu runner, loom got SIGTERM twice 2-3 ms apart and no hangup at all, and the second one ended it
    // mid-teardown by design (`loom/flush_on_signal.ts`) — 5 of 309 hangup-test runs beside the suite.
    try {
      this.#child.kill("SIGKILL");
    } catch {
      // already gone
    }
    await this.#child.status.catch(() => {});
    await this.#reading;
    await this.#waitForSession(session);
    // LAST, and only after the pty's session is gone: a supervisor still holding its pipe would have to
    // be content with a `script` that is already dead, and stopping it first would turn this file's
    // careful SIGHUP teardown into a SIGKILL race.
    await this.#stopWatch();
  }

  /**
   * Stand the supervisor down: closing its pipe is the signal it understands, and the wait is what keeps
   * a pty test from failing Deno's own "a child process is still running" check on the way out.
   */
  async #stopWatch() {
    try {
      await this.#watchIn.close();
    } catch {
      // already gone
    }
    const exited = await Promise.race([
      this.#watch.status.then(() => true),
      sleep(2000).then(() => false),
    ]);
    if (!exited) {
      try {
        this.#watch.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
    await this.#watch.status.catch(() => {});
  }

  /** A pty that never got a device: nothing will read it, so both processes are taken down here. */
  async #abandon() {
    try {
      this.#child.kill("SIGKILL");
    } catch {
      // already gone
    }
    await this.#child.status.catch(() => {});
    await this.#reading.catch(() => {});
    await this.#stopWatch();
  }

  /**
   * THE PIDS THIS PTY LEADS, taken while the device is beyond doubt ours.
   *
   * Killing `script` is what hangs the session up, but the session is not `script`: in this file
   * loom is the session LEADER, and in `tui_suspend_pty.ts` bash is, with loom as one of its JOBS.
   * A pid the launcher recorded would name the wrong process in one of those two callers — and in
   * the suspend case it is the JOB that writes into the workdir. The DEVICE is the handle both
   * arrangements share: every process the pty leads keeps it as its controlling terminal (measured:
   * `ps -o tty` still says `ttys004` for a child whose master has already closed), so scanning it
   * names exactly the processes that can write into the tree — the child itself, and anything the
   * child started that inherited the terminal, a repl child included.
   *
   * TAKEN BEFORE THE KILL, because a pts number is recycled the moment it is free: once this pty is
   * gone a sibling test can be handed `ttys004`, and a scan then would wait for THAT test's loom. A
   * pid list cannot be, and the escalation below re-checks the device before it kills anything.
   */
  async #sessionPids(): Promise<number[]> {
    const device = this.#tty.replace("/dev/", "");
    const out = await new Deno.Command("ps", {
      args: ["-A", "-o", "pid=,tty="],
      stdout: "piped",
      stderr: "piped",
    }).output();
    if (!out.success) {
      throw new Error(
        "`ps -A` failed (" + new TextDecoder().decode(out.stderr).trim() +
          "), so the teardown cannot tell whether this pty's session has exited — and removing " +
          "the workdir without knowing is the race this waits for",
      );
    }
    const pids: number[] = [];
    for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
      const [pid, tty] = line.trim().split(/\s+/);
      const n = Number(pid);
      if (n > 0 && tty === device) pids.push(n);
    }
    return pids;
  }

  /**
   * The pids in `pids` that can still WRITE. A zombie cannot — it has exited and holds nothing —
   * and waiting for one is waiting for its parent to reap it, which stopped being this fixture's
   * business the moment `script` died (its child is reparented, and reaped promptly).
   */
  async #writers(pids: number[]): Promise<number[]> {
    if (pids.length === 0) return [];
    const out = await new Deno.Command("ps", {
      args: ["-p", pids.join(","), "-o", "pid=,stat="],
      stdout: "piped",
      stderr: "null",
    }).output();
    const alive: number[] = [];
    for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
      const [pid, stat] = line.trim().split(/\s+/);
      const n = Number(pid);
      if (n > 0 && stat && !stat.startsWith("Z")) alive.push(n);
    }
    return alive;
  }

  /**
   * WAIT FOR THE CHILD'S OWN EXIT, so the caller removes a tree nobody is writing to.
   *
   * A RETRY OF THE REMOVAL IS NOT THIS FIX. A retry makes the flake go away and keeps the defect:
   * it cannot tell "the child was dead and something else raced the walk" from "the child was
   * merely slow and the teardown never waited for it", and it is the second — so the wait is the
   * fix and a survivor is SAID rather than raced. Past the grace the survivors still on this pty are
   * SIGKILLed (only those, so a recycled pid is never shot), and one that is still there after that
   * is a real leak that fails the test loudly instead of quietly breaking the removal underneath it.
   *
   * SIGCONT AT HALF THE GRACE, for the one caller that stops its child on purpose: the suspend test
   * sends Ctrl-Z, and a process stopped by SIGTSTP does not act on the SIGHUP it has already been
   * sent — SIGCONT is what lets it finish exiting. It is not a retry of anything: the wait runs to
   * the same deadline either way.
   */
  async #waitForSession(pids: number[]) {
    const deadline = Date.now() + EXIT_GRACE_MS;
    let left = await this.#writers(pids);
    let nudged = false;
    while (left.length > 0 && Date.now() < deadline) {
      if (!nudged && Date.now() >= deadline - EXIT_GRACE_MS / 2) {
        nudged = true;
        for (const pid of left) {
          try {
            Deno.kill(pid, "SIGCONT");
          } catch { /* gone between the poll and the signal */ }
        }
      }
      await sleep(20);
      left = await this.#writers(left);
    }
    if (left.length === 0) return;
    const onPty = await this.#sessionPids();
    for (const pid of left) {
      if (!onPty.includes(pid)) continue; // not this pty's any more: never kill a recycled pid
      try {
        Deno.kill(pid, "SIGKILL");
      } catch { /* gone */ }
    }
    const killed = Date.now() + KILL_GRACE_MS;
    while (left.length > 0 && Date.now() < killed) {
      await sleep(20);
      left = await this.#writers(left);
    }
    if (left.length === 0) return;
    const out = await new Deno.Command("ps", {
      args: ["-p", left.join(","), "-o", "pid=,tty=,stat=,command="],
      stdout: "piped",
      stderr: "null",
    }).output();
    throw new Error(
      "the pty's session is still alive " + EXIT_GRACE_MS +
        "ms after `close()`, and not even SIGKILL ends it: " +
        new TextDecoder().decode(out.stdout).trim().replaceAll("\n", " | ") +
        " — it can still write into the workdir, so nothing may remove that workdir now",
    );
  }
}

export type OverlayReport = {
  before: Look;
  opened: Look;
  after_q: Look;
  after_key: Look;
  modes_seen: string[];
  erase_rows_after_restore: number | null;
  /** xterm's own buffer type at the two moments the switch matters, beside the byte-level verdict. */
  alternate: { opened: boolean; after_q: boolean };
};

type OverlayOptions = {
  open?: string;
  /**
   * Text the agent will answer while the overlay is up: `q` waits until it is in the conversation on disk,
   * which is the event, rather than for a fixed time a loaded machine can outlast.
   */
  heldUntil?: string;
  /** A message sent just before the overlay opens, so output has to be HELD while it is up. */
  second?: string;
  cols?: number;
  rows?: number;
};

/** Does any `.jsonl` file under `dir` hold `text`? A missing folder holds nothing yet. */
function onDisk(dir: string, text: string): boolean {
  try {
    for (const e of Deno.readDirSync(dir)) {
      const p = join(dir, e.name);
      if (
        e.isDirectory
          ? onDisk(p, text)
          : e.name.endsWith(".jsonl") && Deno.readTextFileSync(p).includes(text)
      ) {
        return true;
      }
    }
  } catch {
    // Not there yet, or a file that moved while it was being read: the next look decides.
  }
  return false;
}

/** One scripted conversation, driven under a pty: type, open an overlay, press `q`, then a key. */
export async function driveOverlay(
  script: unknown[],
  { open = "/jobs", heldUntil = "", second = "", cols = 100, rows = 30 }: OverlayOptions = {},
): Promise<OverlayReport> {
  const dir = await scratchDir("loom_tui_pty_");
  try {
    const scriptFile = join(dir, "script.json");
    await Deno.writeTextFile(scriptFile, JSON.stringify(script));
    const pty = await Pty.open({
      cwd: dir,
      cols,
      rows,
      argv: [
        "deno",
        "run",
        "-A",
        "--config",
        join(root, "deno.json"),
        join(root, "loom", "main.ts"),
        "--provider",
        "scripted:" + scriptFile,
      ],
      // CI SET, ON EVERY MACHINE: a runner exports it, and ink reads it (see `chat` in loom/cli/tui.tsx).
      // Pinned, so a laptop measures what the runner measures.
      env: { TERM: "xterm-256color", NO_COLOR: "1", CI: "true" },
    });
    try {
      await pty.waitFor(
        () => pty.someRow((row) => row.includes("Welcome to loom")),
        30,
        "the welcome banner",
      );
      await pty.waitRaw();
      await pty.write("hello\r");
      await pty.waitFor(
        () => pty.someRow((row) => row.includes("first answer")),
        30,
        "the scripted answer",
      );
      await pty.pump(0.4);
      const before = await pty.look();

      if (second) {
        await pty.write(second + "\r");
        await pty.pump(0.3);
      }
      await pty.write(open + "\r");
      await pty.waitFor(() => pty.modesSeen().includes("1049h"), 15, "the alternate screen");
      await pty.pump(0.5);
      const opened = await pty.look();
      const openedAlt = await pty.alternate();
      if (heldUntil) {
        await pty.waitFor(
          () => onDisk(join(dir, ".loom"), heldUntil),
          60,
          "the answer to be written while the overlay is up",
        );
      }

      await pty.write("q");
      await pty.waitFor(() => pty.modesSeen().includes("1049l"), 15, "the primary screen");
      // THE REPAINT, NOT A PUMP: on the Linux runner the held answer was still in the live region after 0.5 s.
      await pty.settle();
      const after_q = await pty.look();
      const afterQAlt = await pty.alternate();

      await pty.write("x");
      await pty.pump(1.0);
      const after_key = await pty.look();

      return {
        before,
        opened,
        after_q,
        after_key,
        modes_seen: pty.modesSeen(),
        erase_rows_after_restore: pty.eraseRowsAfterRestore(),
        alternate: { opened: openedAlt, after_q: afterQAlt },
      };
    } finally {
      await pty.write("\u0003");
      await pty.pump(0.5);
      await pty.write("\u0004");
      await pty.pump(1.0);
      await pty.close();
      await Deno.remove(dir, { recursive: true });
    }
  } catch (e) {
    throw e;
  }
}

/** What `atTerminal` saw: the exit code, the child's whole stderr, and the screen's rows at the end. */
export type TerminalRun = { code: number; err: string; screen: string[] };

/**
 * ONE `argv` AT A TERMINAL, for a test that needs loom's EXIT CODE and STDERR as well as a pty on stdin
 * (`loom` refuses to run without one). The child's stderr goes to a file and its exit status is echoed into
 * another, so neither has to be read off the screen. `type`: a message typed once the input prompt is drawn
 * (skipped if the child exits first). `converse`: screen text to wait for (the welcome, an answer) before
 * Ctrl-D ends the conversation; absent, the child is expected to exit on its own.
 */
export async function atTerminal(
  cwd: string,
  argv: string[],
  { env = {}, type, converse, cols = 120, rows = 30 }: {
    env?: Record<string, string>;
    type?: string;
    converse?: string;
    cols?: number;
    rows?: number;
  } = {},
): Promise<TerminalRun> {
  const tag = crypto.randomUUID();
  const errFile = join(cwd, `stderr-${tag}.txt`);
  const codeFile = join(cwd, `code-${tag}.txt`);
  const exists = (p: string) => Deno.stat(p).then(() => true, () => false);
  const pty = await Pty.open({
    cwd,
    cols,
    rows,
    argv: [
      "/bin/sh",
      "-c",
      argv.map(shq).join(" ") + " 2>" + shq(errFile) + "; echo $? >" + shq(codeFile),
    ],
    env: { TERM: "xterm-256color", NO_COLOR: "1", CI: "true", ...env },
  });
  try {
    if (type !== undefined) {
      const up = async () => (await pty.look()).prompts.length > 0;
      await pty.waitFor(async () => await up() || await exists(codeFile), 60, "the input prompt");
      if (await up()) {
        await pty.waitRaw(60);
        await pty.write(type + "\r");
      }
    }
    if (converse) {
      await pty.waitFor(() => pty.someRow((row) => row.includes(converse)), 60, converse);
      await pty.settle();
      await pty.write("\u0004");
    }
    await pty.waitFor(() => exists(codeFile), 60, "the child's exit");
    const screen = await pty.rows();
    const run = {
      code: Number((await Deno.readTextFile(codeFile)).trim()),
      err: await Deno.readTextFile(errFile),
      screen,
    };
    await Deno.remove(errFile).catch(() => {});
    await Deno.remove(codeFile).catch(() => {});
    return run;
  } finally {
    await pty.close();
  }
}
